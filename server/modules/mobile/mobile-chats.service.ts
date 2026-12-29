import type { ChatRunSnapshot } from '@/modules/websocket/index.js';
import type { FetchHistoryResult, LLMProvider, NormalizedMessage, ProviderPermissionDecision } from '@/shared/types.js';
import { AppError, normalizeProjectPath } from '@/shared/utils.js';

import {
  findLastReply,
  readInlineImage,
  toFullMobileMessage,
  toMobileMessage,
} from './mobile-transcript.js';

const DEFAULT_PROVIDER: LLMProvider = 'claude';
/** The same fallbacks as the web client's Chat (src/modules/chat-workspace/chatWorkspace.ts). */
const DEFAULT_MODEL = 'opus';
const DEFAULT_EFFORT = 'medium';
const MAX_PAGE_SIZE = 200;
const MAX_CONTENT_CHARS = 200_000;
/** A retry after a dropped connection comes within minutes, never hours. */
const SENT_TURN_MEMORY_MS = 60 * 60 * 1000;
const MAX_SEARCH_RESULTS = 40;

/** Where each provider's allow-list and "skip permissions" choice lives in the user's preferences. */
const PERMISSION_PREFERENCE_KEYS: Record<LLMProvider, string> = {
  claude: 'claudePermissions',
  codex: 'codexPermissions',
  cursor: 'cursorPermissions',
  opencode: 'opencodePermissions',
  antigravity: 'antigravityPermissions',
};

type SessionRecord = {
  session_id: string;
  provider: string;
  provider_session_id: string | null;
  project_path: string | null;
  custom_name: string | null;
  model: string | null;
  effort: string | null;
  forked_from_session_id: string | null;
  is_private: number;
  isArchived: number;
  created_at: string;
  updated_at: string;
};

type QueuedTurn = { content: string; options: Record<string, unknown>; attachments: unknown[] };
type TurnResult = { chatId: string; status: 'started' | 'queued' };
export type ChatFilter = 'active' | 'private' | 'archived';

/** A turn a phone started and the transcript may not show yet. */
type ActiveTurn = { clientId: string | null; content: string; attachments: unknown[]; startedAt: string };

export type SearchMatch = {
  chatId: string;
  snippet: string | null;
  highlights: Array<{ start: number; end: number }>;
  role: string | null;
  timestamp: string | null;
};

export type MobileChatsDependencies = {
  workspacesRoot: string;
  getPreferences(userId: number): Record<string, unknown>;
  savePreferences(userId: number, updates: Record<string, unknown>): void;
  /** Creates or brings back the Chat workspace and returns its project id. */
  ensureProject(projectPath: string): Promise<string>;
  sessions: {
    getById(id: string): SessionRecord | null;
    listPage(projectPath: string, filter: ChatFilter, limit: number, offset: number): { sessions: SessionRecord[]; total: number };
    create(provider: LLMProvider, projectPath: string, initialMessage: string, isPrivate: boolean): { sessionId: string };
    fetchHistory(id: string, page: { limit: number | null; offset: number }): Promise<FetchHistoryResult>;
    search(projectPath: string, query: string, limit: number): Promise<SearchMatch[]>;
  };
  runs: {
    listRunning(): Array<{ sessionId: string; startedAt: number }>;
    isProcessing(id: string): boolean;
    /** Resolves when the run ends, or at once when it could not start. */
    startTurn(turn: {
      sessionId: string;
      userId: number;
      content: string;
      options: Record<string, unknown>;
    }): Promise<{ started: boolean; error: string | null }>;
    abort(provider: LLMProvider, id: string): Promise<void>;
    dispatchQueued(): Promise<unknown>;
  };
  permissions: {
    listPending(id: string): unknown[];
    resolve(requestId: string, decision: ProviderPermissionDecision): void;
  };
  drafts: {
    get(userId: number, scope: string): { text: string; queuedMessage: unknown | null } | null;
    save(userId: number, scope: string, draft: { text: string; queuedMessage: unknown | null }): void;
  };
  now(): number;
};

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function readQueuedTurn(value: unknown): QueuedTurn | null {
  const record = readRecord(value);
  const content = typeof record.content === 'string' ? record.content : '';
  const attachments = Array.isArray(record.attachments) ? record.attachments : [];
  return content.trim() || attachments.length > 0
    ? { content, attachments, options: readRecord(record.options) }
    : null;
}

function readMessageInput(input: Record<string, unknown>): { content: string; attachments: unknown[]; clientId: string | null } {
  const content = typeof input.content === 'string' ? input.content : '';
  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  if (!content.trim() && attachments.length === 0) {
    throw new AppError('Write a message or attach a file.', { code: 'EMPTY_MESSAGE', statusCode: 400 });
  }
  if (content.length > MAX_CONTENT_CHARS) {
    throw new AppError('The message is too long.', { code: 'MESSAGE_TOO_LONG', statusCode: 413 });
  }
  return { content, attachments, clientId: readText(input.clientId) || null };
}

/**
 * The chats of the user's Chat workspace, as the native app needs them: one
 * call to list, one to send, and answers light enough for a phone connection.
 * Sessions of any other project are invisible here by design.
 */
export function createMobileChatsService(dependencies: MobileChatsDependencies) {
  /** Turns started from a phone and still running, by chat. */
  const activeTurns = new Map<string, ActiveTurn>();
  /** Chats whose queued message a phone wrote, so its turn starts as soon as the run ends. */
  const phoneQueues = new Set<string>();
  /** Chats whose queued message is being handed over: it is no longer waiting and does not run yet. */
  const handingOver = new Set<string>();
  /** Answers already given, by client id: a retried request must not send twice. */
  const sentTurns = new Map<string, { at: number; result: Promise<TurnResult> }>();

  const getWorkspacePath = (userId: number): string => {
    const stored = readText(dependencies.getPreferences(userId).chatWorkspacePath);
    return normalizeProjectPath(stored || `${dependencies.workspacesRoot}/chat`);
  };

  const requireChat = (userId: number, chatId: string): SessionRecord => {
    const session = dependencies.sessions.getById(chatId);
    if (!session || normalizeProjectPath(session.project_path ?? '') !== getWorkspacePath(userId)) {
      throw new AppError('That chat does not exist.', { code: 'CHAT_NOT_FOUND', statusCode: 404 });
    }
    return session;
  };

  const toSummary = (session: SessionRecord, running: Map<string, number>) => {
    const startedAt = running.get(session.session_id);
    return {
      id: session.session_id,
      title: session.custom_name?.trim() || '',
      provider: session.provider,
      model: session.model,
      effort: session.effort,
      createdAt: session.created_at,
      lastActivity: session.updated_at ?? session.created_at,
      isPrivate: Boolean(session.is_private),
      isArchived: Boolean(session.isArchived),
      isRunning: startedAt !== undefined,
      startedAt: startedAt === undefined ? null : new Date(startedAt).toISOString(),
      needsAttention: startedAt !== undefined && dependencies.permissions.listPending(session.session_id).length > 0,
      forkedFrom: session.forked_from_session_id,
    };
  };

  const listRunning = () => new Map(
    dependencies.runs.listRunning().map((run) => [run.sessionId, run.startedAt] as const),
  );

  /** The options the web composer sends with a turn, filled in from the same preferences. */
  const buildTurnOptions = (userId: number, session: SessionRecord, requested: unknown): Record<string, unknown> => {
    const provider = session.provider as LLMProvider;
    const options = readRecord(requested);
    const preferences = dependencies.getPreferences(userId);
    const toolsSettings = {
      allowedTools: [],
      disallowedTools: [],
      skipPermissions: false,
      ...readRecord(preferences[PERMISSION_PREFERENCE_KEYS[provider]]),
    };
    const isDefaultProvider = provider === DEFAULT_PROVIDER;
    const model = readText(options.model) || session.model
      || (isDefaultProvider ? readText(preferences.chatWorkspaceModel) || DEFAULT_MODEL : '');
    const effort = readText(options.effort) || session.effort
      || (isDefaultProvider ? readText(preferences.chatWorkspaceEffort) || DEFAULT_EFFORT : '');
    const adversaries = readStringList(options.adversaries);

    return {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      permissionMode: readText(options.permissionMode) || 'default',
      toolsSettings,
      skipPermissions: toolsSettings.skipPermissions === true,
      sessionSummary: session.custom_name ?? undefined,
      ...(adversaries.length > 0 ? { adversaries } : {}),
      ...(isDefaultProvider && options.directMode === true ? { directMode: true } : {}),
      ...(options.spoken === true ? { spoken: true } : {}),
    };
  };

  /** Drops a turn unless a later one already took its place. */
  const forgetTurn = (chatId: string, turn: ActiveTurn): void => {
    if (activeTurns.get(chatId) === turn) {
      activeTurns.delete(chatId);
    }
  };

  const startTurn = async (
    userId: number,
    chatId: string,
    turn: { content: string; attachments: unknown[]; clientId: string | null },
    options: Record<string, unknown>,
  ): Promise<void> => {
    const active: ActiveTurn = { ...turn, startedAt: new Date(dependencies.now()).toISOString() };
    activeTurns.set(chatId, active);
    const run = dependencies.runs.startTurn({
      sessionId: chatId,
      userId,
      content: turn.content,
      options: { ...options, attachments: turn.attachments },
    });
    // The run itself lasts minutes. Refusals come back before the first timer
    // tick, so waiting for one tells them apart without holding the request.
    const refused = await Promise.race([
      run.then((result) => (result.started ? null : result.error ?? 'The chat could not start.')),
      new Promise<null>((resolve) => { setImmediate(() => resolve(null)); }),
    ]);
    if (refused) {
      forgetTurn(chatId, active);
      throw new AppError(refused, { code: 'TURN_NOT_STARTED', statusCode: 409 });
    }
    void run
      .catch((error: unknown) => console.error('[Mobile] Turn failed', error))
      .finally(() => forgetTurn(chatId, active));
  };

  const queueTurn = (
    userId: number,
    chatId: string,
    turn: { content: string; attachments: unknown[] },
    options: Record<string, unknown>,
  ): void => {
    const draft = dependencies.drafts.get(userId, chatId);
    const waiting = readQueuedTurn(draft?.queuedMessage);
    dependencies.drafts.save(userId, chatId, {
      text: draft?.text ?? '',
      // One turn waits per chat: what is written meanwhile joins it.
      queuedMessage: {
        content: [waiting?.content, turn.content].filter((part) => part?.trim()).join('\n\n'),
        attachments: [...(waiting?.attachments ?? []), ...turn.attachments],
        options,
      },
    });
    phoneQueues.add(chatId);
  };

  const sendTurn = async (userId: number, session: SessionRecord, input: Record<string, unknown>): Promise<TurnResult> => {
    const chatId = session.session_id;
    const turn = readMessageInput(input);
    const options = buildTurnOptions(userId, session, input.options);
    // Between one run and the next the chat is idle, and what was queued first goes first.
    const isBehindAnother = handingOver.has(chatId)
      || (phoneQueues.has(chatId) && readQueuedTurn(dependencies.drafts.get(userId, chatId)?.queuedMessage) !== null);
    if (isBehindAnother || dependencies.runs.isProcessing(chatId)) {
      queueTurn(userId, chatId, turn, options);
      return { chatId, status: 'queued' };
    }
    await startTurn(userId, chatId, turn, options);
    return { chatId, status: 'started' };
  };

  /** Runs `send` once per client id and hands every retry the first answer. */
  const once = (userId: number, clientId: unknown, send: () => Promise<TurnResult>): Promise<TurnResult> => {
    const id = readText(clientId);
    if (!id) {
      return send();
    }
    const now = dependencies.now();
    for (const [key, sent] of sentTurns) {
      if (sent.at < now - SENT_TURN_MEMORY_MS) {
        sentTurns.delete(key);
      }
    }
    const key = `${userId}:${id}`;
    const known = sentTurns.get(key);
    if (known) {
      return known.result;
    }
    const result = send();
    sentTurns.set(key, { at: now, result });
    // A turn that did not go through may be sent again with the same id.
    result.catch(() => sentTurns.delete(key));
    return result;
  };

  const findMessage = async (userId: number, chatId: string, messageId: string): Promise<NormalizedMessage> => {
    requireChat(userId, chatId);
    const history = await dependencies.sessions.fetchHistory(chatId, { limit: null, offset: 0 });
    const message = history.messages.find((candidate) => candidate.id === messageId);
    if (!message) {
      throw new AppError('That message is no longer in the chat.', { code: 'MESSAGE_NOT_FOUND', statusCode: 404 });
    }
    return message;
  };

  return {
    /** What the app needs to know about the workspace before showing anything. */
    async getWorkspace(userId: number) {
      const path = getWorkspacePath(userId);
      const preferences = dependencies.getPreferences(userId);
      return {
        chat: { projectId: await dependencies.ensureProject(path), path },
        defaults: {
          provider: DEFAULT_PROVIDER,
          model: readText(preferences.chatWorkspaceModel) || DEFAULT_MODEL,
          effort: readText(preferences.chatWorkspaceEffort) || DEFAULT_EFFORT,
        },
      };
    },

    /** Refuses a chat that is not one of the user's. */
    assertChat(userId: number, chatId: string): void {
      requireChat(userId, chatId);
    },

    listChats(userId: number, filter: ChatFilter, limit: number, offset: number) {
      const page = dependencies.sessions.listPage(
        getWorkspacePath(userId),
        filter,
        Math.min(Math.max(limit, 1), MAX_PAGE_SIZE),
        Math.max(offset, 0),
      );
      const running = listRunning();
      return {
        chats: page.sessions.map((session) => toSummary(session, running)),
        total: page.total,
        hasMore: offset + page.sessions.length < page.total,
      };
    },

    async getChat(userId: number, chatId: string) {
      const session = requireChat(userId, chatId);
      const history = await dependencies.sessions.fetchHistory(chatId, { limit: 50, offset: 0 });
      const draft = dependencies.drafts.get(userId, chatId);
      const queued = readQueuedTurn(draft?.queuedMessage);
      return {
        ...toSummary(session, listRunning()),
        lastReply: findLastReply(history.messages),
        messageCount: history.total,
        tokenUsage: history.tokenUsage ?? null,
        pendingPermissions: dependencies.permissions.listPending(chatId),
        activeTurn: activeTurns.get(chatId) ?? null,
        queued: queued ? { content: queued.content, attachments: queued.attachments } : null,
        draft: draft?.text ?? '',
      };
    },

    async getMessages(userId: number, chatId: string, limit: number, offset: number) {
      requireChat(userId, chatId);
      const page = await dependencies.sessions.fetchHistory(chatId, {
        limit: Math.min(Math.max(limit, 1), MAX_PAGE_SIZE),
        offset: Math.max(offset, 0),
      });
      return {
        messages: page.messages.map(toMobileMessage),
        total: page.total,
        hasMore: page.hasMore,
        offset: page.offset,
        tokenUsage: page.tokenUsage ?? null,
      };
    },

    async getMessage(userId: number, chatId: string, messageId: string) {
      return toFullMobileMessage(await findMessage(userId, chatId, messageId));
    },

    async getMessageImage(userId: number, chatId: string, messageId: string, index: number) {
      const image = readInlineImage(await findMessage(userId, chatId, messageId), index);
      if (!image) {
        throw new AppError('That picture is no longer in the chat.', { code: 'IMAGE_NOT_FOUND', statusCode: 404 });
      }
      return image;
    },

    /** Creates a chat with its first message already on its way. */
    createChat(userId: number, input: Record<string, unknown>): Promise<TurnResult> {
      return once(userId, input.clientId, async () => {
        const { content, attachments } = readMessageInput(input);
        const provider = (readText(input.provider) || DEFAULT_PROVIDER) as LLMProvider;
        if (!(provider in PERMISSION_PREFERENCE_KEYS)) {
          throw new AppError(`Unknown provider "${provider}".`, { code: 'UNSUPPORTED_PROVIDER', statusCode: 400 });
        }
        const path = getWorkspacePath(userId);
        await dependencies.ensureProject(path);
        const firstAttachment = readRecord(attachments[0]);
        const { sessionId } = dependencies.sessions.create(
          provider,
          path,
          content.trim() || readText(firstAttachment.name),
          input.isPrivate === true,
        );
        return sendTurn(userId, dependencies.sessions.getById(sessionId)!, input);
      });
    },

    /** Starts the next turn, or queues it behind the one in flight. */
    sendMessage(userId: number, chatId: string, input: Record<string, unknown>): Promise<TurnResult> {
      const session = requireChat(userId, chatId);
      return once(userId, input.clientId, () => sendTurn(userId, session, input));
    },

    /** The options for `chat.edit-send`, which goes over the socket because it rewrites history. */
    getTurnOptions(userId: number, chatId: string, requested: unknown): Record<string, unknown> {
      return buildTurnOptions(userId, requireChat(userId, chatId), requested);
    },

    async stop(userId: number, chatId: string): Promise<void> {
      const session = requireChat(userId, chatId);
      if (dependencies.runs.isProcessing(chatId)) {
        await dependencies.runs.abort(session.provider as LLMProvider, chatId);
      }
    },

    /** Takes back the message waiting for its turn, so the user can edit it. */
    takeQueued(userId: number, chatId: string): { content: string; attachments: unknown[] } | null {
      requireChat(userId, chatId);
      const draft = dependencies.drafts.get(userId, chatId);
      const queued = readQueuedTurn(draft?.queuedMessage);
      if (!queued) {
        return null;
      }
      dependencies.drafts.save(userId, chatId, { text: draft?.text ?? '', queuedMessage: null });
      phoneQueues.delete(chatId);
      return { content: queued.content, attachments: queued.attachments };
    },

    /** Saves the unsent text without touching a message that is waiting. */
    saveDraft(userId: number, chatId: string, text: unknown): void {
      requireChat(userId, chatId);
      dependencies.drafts.save(userId, chatId, {
        text: typeof text === 'string' ? text.slice(0, MAX_CONTENT_CHARS) : '',
        queuedMessage: dependencies.drafts.get(userId, chatId)?.queuedMessage ?? null,
      });
    },

    /** Answers a permission request or a question the assistant is waiting on. */
    resolvePermission(userId: number, chatId: string, requestId: string, input: Record<string, unknown>): void {
      requireChat(userId, chatId);
      const pending = dependencies.permissions.listPending(chatId)
        .some((request) => readRecord(request).requestId === requestId);
      if (!pending) {
        throw new AppError('This request was already answered.', { code: 'PERMISSION_NOT_PENDING', statusCode: 410 });
      }

      const rememberEntry = input.allow === true ? readText(input.rememberEntry) : '';
      if (rememberEntry) {
        const permissions = readRecord(dependencies.getPreferences(userId).claudePermissions);
        dependencies.savePreferences(userId, {
          claudePermissions: {
            ...permissions,
            allowedTools: [...new Set([...readStringList(permissions.allowedTools), rememberEntry])],
            disallowedTools: readStringList(permissions.disallowedTools).filter((tool) => tool !== rememberEntry),
          },
        });
      }
      dependencies.permissions.resolve(requestId, {
        allow: input.allow === true,
        ...(input.updatedInput === undefined ? {} : { updatedInput: input.updatedInput }),
        ...(readText(input.message) ? { message: readText(input.message) } : {}),
        ...(rememberEntry ? { rememberEntry } : {}),
      });
    },

    async search(userId: number, query: string) {
      const text = query.trim();
      if (text.length < 2) {
        return { results: [] };
      }
      const matches = await dependencies.sessions.search(getWorkspacePath(userId), text, MAX_SEARCH_RESULTS);
      const running = listRunning();
      const results = new Map<string, { chat: ReturnType<typeof toSummary>; matches: Array<Omit<SearchMatch, 'chatId'>> }>();
      for (const { chatId, ...match } of matches) {
        const session = dependencies.sessions.getById(chatId);
        if (!session || session.provider_session_id === session.session_id) {
          continue;
        }
        const result = results.get(chatId) ?? { chat: toSummary(session, running), matches: [] };
        // A title match has no snippet: the chat being listed is the match.
        if (match.snippet) {
          result.matches.push(match);
        }
        results.set(chatId, result);
      }
      return { results: [...results.values()] };
    },

    /** The chat a run belongs to, when it is one of its owner's chats. */
    getRunChat(run: ChatRunSnapshot): { userId: number; chat: ReturnType<typeof toSummary> } | null {
      const userId = Number(run.userId);
      if (!Number.isInteger(userId) || run.userId === null) {
        return null;
      }
      const session = dependencies.sessions.getById(run.appSessionId);
      if (!session || normalizeProjectPath(session.project_path ?? '') !== getWorkspacePath(userId)) {
        return null;
      }
      return { userId, chat: toSummary(session, new Map([[run.appSessionId, run.startedAt]])) };
    },

    /** Whether a phone, rather than a browser, started the turn that is running. */
    isPhoneTurn(chatId: string): boolean {
      return activeTurns.has(chatId);
    },

    /**
     * Closes a finished turn and starts the one a phone queued behind it. The
     * dispatcher's own poll would get there too, up to half a minute later.
     */
    async finishTurn(userId: number, chatId: string): Promise<void> {
      if (dependencies.runs.isProcessing(chatId)) {
        // Another turn took its place, and closes the queue when it ends.
        return;
      }
      activeTurns.delete(chatId);
      // `dispatchQueued` below lasts as long as every run it starts, in any chat.
      handingOver.delete(chatId);
      if (!phoneQueues.delete(chatId)) {
        return;
      }
      const queued = readQueuedTurn(dependencies.drafts.get(userId, chatId)?.queuedMessage);
      if (!queued) {
        return;
      }
      const active: ActiveTurn = {
        clientId: null,
        content: queued.content,
        attachments: queued.attachments,
        startedAt: new Date(dependencies.now()).toISOString(),
      };
      activeTurns.set(chatId, active);
      handingOver.add(chatId);
      try {
        await dependencies.runs.dispatchQueued();
      } finally {
        handingOver.delete(chatId);
        forgetTurn(chatId, active);
      }
    },
  };
}

export type MobileChatsService = ReturnType<typeof createMobileChatsService>;
