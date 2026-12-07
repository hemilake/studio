import { randomUUID } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import crossSpawn from 'cross-spawn';

import {
  createNotificationEvent,
  notifyRunFailed,
  notifyRunStopped,
  notifyUserIfEnabled,
} from '@/modules/notifications/index.js';
import {
  antigravityAccountsService,
  type AntigravityAccountsService,
  isAntigravityUsageLimit,
} from '@/modules/providers/list/antigravity/accounts/antigravity-accounts.service.js';
import type { IProviderRuntime } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  ProviderPermissionDecision,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import {
  buildProviderCliEnv,
  createCompleteMessage,
  createNormalizedMessage,
  resolveConfiguredCliExecutable,
} from '@/shared/utils.js';

/*
 * AGY runs as an Agent Client Protocol server: `agy acp`, JSON-RPC 2.0, one
 * message per line on stdin and stdout. Studio is the ACP client:
 *
 *   initialize → session/new (or session/load to resume) → session/prompt
 *
 * per turn. While a prompt runs, AGY sends `session/update` notifications
 * (text chunks, tool calls and their results, context usage) and asks before
 * a tool runs with a `session/request_permission` request, which Studio shows
 * as its permission prompt. `session/cancel` stops a turn without killing the
 * process; `session/set_model` and `session/set_mode` change the model and the
 * mode between turns, so one process serves a whole chat until it is idle.
 *
 * `session/load` replays the conversation as updates before it answers; the
 * runtime drops them, since the chat already shows its history.
 *
 * ACP carries no reasoning text. AGY writes it to the conversation's
 * transcript_full.jsonl, which the runtime tails while the turn runs.
 */

type AntigravityProcess = ReturnType<typeof crossSpawn>;

type AntigravitySpawn = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    stdio: ['pipe', 'pipe', 'pipe'];
    env: NodeJS.ProcessEnv;
  },
) => AntigravityProcess;

type AntigravityRuntimeDependencies = {
  spawnProcess: AntigravitySpawn;
  /** How long an idle process is kept for the chat's next turn. */
  idleMs: number;
  /** How long an aborted turn may take to stop before the process is killed. */
  cancelGraceMs: number;
  /** How long a permission prompt waits for an answer; 0 waits forever. */
  permissionTimeoutMs: number;
  /** Which account a turn runs on; null runs every turn with the server's own environment. */
  accounts: Pick<AntigravityAccountsService, 'resolveForTurn' | 'markExhausted'> | null;
};

type TurnOutcome = { code: number; error?: string; aborted?: boolean };

type RpcError = { code?: number; message?: string; data?: unknown };

type PendingPermission = {
  resolve: (decision: ProviderPermissionDecision | null) => void;
  appSessionId: string | null;
  toolName: string;
  input: unknown;
  receivedAt: Date;
};

/** One AGY process, its ACP session and the turn it is running, if any. */
type LiveProcess = {
  child: AntigravityProcess;
  /** Spawn-time options; a turn that needs different ones gets a new process. */
  signature: string;
  /** The ACP session id, which is also AGY's conversation id. */
  conversationId: string | null;
  appSessionId: string | null;
  writer: ProviderRuntimeWriter;
  context: ProviderRuntimeContext;
  sessionSummary: string | null;
  fallbackSessionId: string;
  ready: Promise<void> | null;
  /** True while session/load replays history: those updates are dropped. */
  loading: boolean;
  model: string | null;
  mode: string;
  /** bypassPermissions: every permission request is answered "allow". */
  autoApprove: boolean;
  turn: { id: number; settle: (outcome: TurnOutcome) => void } | null;
  turnCount: number;
  aborted: boolean;
  cancelTimer: NodeJS.Timeout | null;
  exited: boolean;
  stderr: string;
  idleTimer: NodeJS.Timeout | null;
  nextRequestId: number;
  requests: Map<number, { resolve: (value: AnyRecord) => void; reject: (error: RpcError) => void }>;
  permissions: Set<string>;
  /** The text bubble being streamed, closed before a tool call renders. */
  streaming: boolean;
  /** Whether the running turn showed anything: a turn that did can no longer move to another account. */
  producedWork: boolean;
  thought: string;
  toolCalls: Set<string>;
  toolResults: Set<string>;
  /** Read position in transcript_full.jsonl and the partial line after it. */
  transcriptOffset: number;
  transcriptRemainder: string;
};

const NOT_INSTALLED_MESSAGE = 'Antigravity CLI is not installed. Install it from https://antigravity.google/cli/install.sh';
const DEFAULT_IDLE_MS = 10 * 60 * 1000;
const DEFAULT_CANCEL_GRACE_MS = 10 * 1000;
const DEFAULT_PERMISSION_TIMEOUT_MS = 30 * 60 * 1000;
const ACP_PROTOCOL_VERSION = 1;

/** The arguments of an AGY ACP server. Exported for runtime tests. */
export const ANTIGRAVITY_ACP_ARGS = ['acp'];

/** Reads a trimmed runtime option without accepting blank values. */
function readStringOption(options: AnyRecord, key: string): string | null {
  const value = options[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Maps a Studio permission mode to an AGY ACP session mode. bypassPermissions
 * has no AGY mode: it runs in `default` and Studio answers every permission
 * request itself. Exported for runtime tests.
 */
export function resolveAntigravityMode(permissionMode: unknown): string {
  switch (permissionMode) {
    case 'plan':
      return 'plan';
    case 'acceptEdits':
      return 'accept-edits';
    default:
      return 'default';
  }
}

/** Context-window usage in the shape the composer's budget indicator reads. */
function buildTokenBudget(input: { used: number; size?: number; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }) {
  const inputTokens = input.inputTokens ?? input.used;
  const outputTokens = input.outputTokens ?? 0;
  const cacheReadTokens = input.cacheReadTokens ?? 0;
  return {
    used: input.used,
    total: input.size || parseInt(process.env.ANTIGRAVITY_CONTEXT_WINDOW ?? '', 10) || 1_000_000,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens: 0,
    cacheTokens: cacheReadTokens,
    breakdown: { input: inputTokens, output: outputTokens },
  };
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** The text of an ACP content block, or of a list of tool-call content items. */
function contentText(content: unknown): string {
  if (Array.isArray(content)) {
    return content.map((item) => contentText((item as AnyRecord)?.content ?? item)).filter(Boolean).join('\n');
  }
  const record = content as AnyRecord | null;
  if (record && record.type === 'text' && typeof record.text === 'string') {
    return record.text;
  }
  return '';
}

/** Where AGY keeps a conversation's full transcript (with reasoning). */
function resolveFullTranscriptPath(conversationId: string): string | null {
  if (!/^[\w-]+$/.test(conversationId)) {
    return null;
  }
  const brainDir = process.env.ANTIGRAVITY_BRAIN_DIR
    || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  return path.join(brainDir, conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
}

/** Bytes appended to a file since `offset`, or null when it does not exist yet. */
async function readAppended(filePath: string, offset: number): Promise<{ text: string; size: number } | null> {
  let handle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const { size } = await handle.stat();
    if (size <= offset) {
      return { text: '', size };
    }
    const buffer = Buffer.alloc(size - offset);
    await handle.read(buffer, 0, buffer.length, offset);
    return { text: buffer.toString('utf8'), size };
  } finally {
    await handle.close();
  }
}

/** Forwards the reasoning AGY has written to the transcript since the last read. */
async function forwardNewThinking(live: LiveProcess): Promise<void> {
  const transcriptPath = live.conversationId ? resolveFullTranscriptPath(live.conversationId) : null;
  if (!transcriptPath) {
    return;
  }
  const appended = await readAppended(transcriptPath, live.transcriptOffset);
  if (!appended?.text) {
    return;
  }
  live.transcriptOffset = appended.size;
  const lines = `${live.transcriptRemainder}${appended.text}`.split('\n');
  live.transcriptRemainder = lines.pop() ?? '';
  for (const line of lines) {
    let step: AnyRecord;
    try {
      step = JSON.parse(line) as AnyRecord;
    } catch {
      continue;
    }
    const thinking = typeof step.thinking === 'string' ? step.thinking.trim() : '';
    if (step.source !== 'MODEL' || step.type !== 'PLANNER_RESPONSE' || !thinking) {
      continue;
    }
    live.writer.send(createNormalizedMessage({
      id: `${live.conversationId}-${String(step.step_index)}-thinking`,
      sessionId: live.conversationId,
      provider: 'antigravity',
      kind: 'thinking',
      role: 'assistant',
      content: thinking,
    }));
  }
}

/** Starts the transcript tail at its current end, so earlier turns are not replayed. */
async function startTranscriptTail(live: LiveProcess): Promise<void> {
  live.transcriptOffset = 0;
  live.transcriptRemainder = '';
  const transcriptPath = live.conversationId ? resolveFullTranscriptPath(live.conversationId) : null;
  if (!transcriptPath) {
    return;
  }
  try {
    live.transcriptOffset = (await stat(transcriptPath)).size;
  } catch {
    // Not written yet.
  }
}

function writeLine(live: LiveProcess, message: AnyRecord): void {
  if (!live.exited) {
    live.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }
}

/** Sends a JSON-RPC request to AGY and resolves with its result. */
function request(live: LiveProcess, method: string, params: AnyRecord): Promise<AnyRecord> {
  return new Promise((resolve, reject) => {
    if (live.exited) {
      reject({ message: 'Antigravity CLI is not running' });
      return;
    }
    live.nextRequestId += 1;
    const id = live.nextRequestId;
    live.requests.set(id, { resolve, reject });
    writeLine(live, { id, method, params });
  });
}

function rpcErrorMessage(error: unknown): string {
  const rpc = error as RpcError | undefined;
  const message = readString(rpc?.message) ?? (error instanceof Error ? error.message : 'Antigravity request failed');
  const detail = readString((rpc?.data as AnyRecord | undefined)?.details) ?? readString(rpc?.data);
  return detail && !message.includes(detail) ? `${message}: ${detail}` : message;
}

/** Closes the streamed text bubble, so what follows renders after it. */
function closeStream(live: LiveProcess, sessionId: string): void {
  if (live.thought.trim()) {
    live.writer.send(createNormalizedMessage({
      sessionId,
      provider: 'antigravity',
      kind: 'thinking',
      role: 'assistant',
      content: live.thought.trim(),
    }));
  }
  live.thought = '';
  if (live.streaming) {
    live.writer.send(createNormalizedMessage({ sessionId, provider: 'antigravity', kind: 'stream_end' }));
    live.streaming = false;
  }
}

function emitToolUse(live: LiveProcess, sessionId: string, update: AnyRecord, toolCallId: string): void {
  if (live.toolCalls.has(toolCallId)) {
    return;
  }
  live.toolCalls.add(toolCallId);
  live.writer.send(createNormalizedMessage({
    id: `${toolCallId}-call`,
    sessionId,
    provider: 'antigravity',
    kind: 'tool_use',
    toolName: readString(update.name) ?? readString(update.title) ?? 'Antigravity Tool',
    toolInput: update.rawInput ?? update.args ?? {},
    toolId: toolCallId,
  }));
}

function emitToolResult(live: LiveProcess, sessionId: string, update: AnyRecord, toolCallId: string): void {
  if (live.toolResults.has(toolCallId)) {
    return;
  }
  live.toolResults.add(toolCallId);
  const rawOutput = update.rawOutput as AnyRecord | undefined;
  const text = contentText(update.content)
    || readString(rawOutput?.output)
    || (rawOutput === undefined ? '' : JSON.stringify(rawOutput));
  live.writer.send(createNormalizedMessage({
    id: `${toolCallId}-result`,
    sessionId,
    provider: 'antigravity',
    kind: 'tool_result',
    toolId: toolCallId,
    content: text,
    isError: update.status === 'failed',
  }));
}

/** Turns one `session/update` into Studio messages. */
async function handleSessionUpdate(live: LiveProcess, update: AnyRecord): Promise<void> {
  if (live.loading || !live.turn) {
    return;
  }
  const sessionId = live.conversationId ?? live.fallbackSessionId;
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = contentText(update.content);
      if (text) {
        live.streaming = true;
        live.producedWork = true;
        live.writer.send(createNormalizedMessage({ sessionId, provider: 'antigravity', kind: 'stream_delta', content: text }));
      }
      return;
    }
    case 'agent_thought_chunk': {
      live.thought += contentText(update.content);
      return;
    }
    case 'tool_call':
    case 'tool_call_update': {
      const toolCallId = readString(update.toolCallId);
      if (!toolCallId) {
        return;
      }
      closeStream(live, sessionId);
      live.producedWork = true;
      // A planner step's reasoning lands in the transcript around the time the
      // step ends; read it before the tool calls it led to.
      await forwardNewThinking(live).catch(() => {});
      emitToolUse(live, sessionId, update, toolCallId);
      if (update.status === 'completed' || update.status === 'failed') {
        emitToolResult(live, sessionId, update, toolCallId);
      }
      return;
    }
    case 'usage_update': {
      const used = finiteNumber(update.used);
      if (used > 0) {
        live.writer.send(createNormalizedMessage({
          kind: 'status',
          text: 'token_budget',
          tokenBudget: buildTokenBudget({ used, size: finiteNumber(update.size) }),
          sessionId,
          provider: 'antigravity',
        }));
      }
      return;
    }
    default:
  }
}

/** Answers AGY's `session/request_permission` through Studio's permission prompt. */
async function handlePermissionRequest(
  live: LiveProcess,
  params: AnyRecord,
  pending: Map<string, PendingPermission>,
  dependencies: AntigravityRuntimeDependencies,
): Promise<AnyRecord> {
  const options = Array.isArray(params.options) ? params.options as AnyRecord[] : [];
  const pick = (...kinds: string[]) => {
    for (const kind of kinds) {
      const option = options.find((entry) => entry?.kind === kind);
      if (option && typeof option.optionId === 'string') {
        return option.optionId;
      }
    }
    return null;
  };
  const allowOnce = pick('allow_once', 'allow_always');
  if (live.autoApprove && allowOnce) {
    return { outcome: { outcome: 'selected', optionId: allowOnce } };
  }

  const toolCall = (params.toolCall ?? {}) as AnyRecord;
  const toolName = readString(toolCall.name) ?? readString(toolCall.title) ?? 'Antigravity Tool';
  const input = toolCall.rawInput ?? toolCall.args ?? {};
  const sessionId = live.conversationId ?? live.fallbackSessionId;
  const requestId = randomUUID();
  const appSessionId = live.appSessionId ?? live.conversationId;

  // Registered before the prompt goes out, so an answer can never arrive first.
  live.permissions.add(requestId);
  const decisionPromise = new Promise<ProviderPermissionDecision | null>((resolve) => {
    let timer: NodeJS.Timeout | null = null;
    const settle = (value: ProviderPermissionDecision | null) => {
      if (timer) clearTimeout(timer);
      pending.delete(requestId);
      live.permissions.delete(requestId);
      resolve(value);
    };
    if (dependencies.permissionTimeoutMs > 0) {
      timer = setTimeout(() => {
        live.writer.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason: 'timeout', sessionId, provider: 'antigravity' }));
        settle(null);
      }, dependencies.permissionTimeoutMs);
      timer.unref?.();
    }
    pending.set(requestId, { resolve: settle, appSessionId, toolName, input, receivedAt: new Date() });
  });

  closeStream(live, sessionId);
  live.writer.send(createNormalizedMessage({
    kind: 'permission_request',
    requestId,
    toolName,
    input,
    sessionId,
    provider: 'antigravity',
  }));
  // The orchestrator is untyped JavaScript; its defaults type sessionId as null.
  const notificationEvent = (createNotificationEvent as unknown as (input: AnyRecord) => AnyRecord)({
    provider: 'antigravity',
    sessionId: appSessionId,
    kind: 'action_required',
    code: 'permission.required',
    meta: { toolName, sessionName: live.sessionSummary },
    severity: 'warning',
    requiresUserAction: true,
    dedupeKey: `antigravity:permission:${appSessionId ?? 'none'}:${requestId}`,
  });
  notifyUserIfEnabled({ userId: live.writer.userId ?? null, event: notificationEvent });

  const decision = await decisionPromise;
  if (!decision) {
    return { outcome: { outcome: 'cancelled' } };
  }
  // Every attached tab drops the prompt: the answer came over one socket only.
  live.writer.send(createNormalizedMessage({ kind: 'permission_resolved', requestId, sessionId, provider: 'antigravity' }));
  const optionId = decision.allow
    ? (decision.rememberEntry ? pick('allow_always', 'allow_once') : allowOnce)
    : pick('reject_once', 'reject_always');
  return optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } };
}

/** Cancels every permission prompt a process still has open. */
function cancelPermissions(live: LiveProcess, pending: Map<string, PendingPermission>, reason: string): void {
  const sessionId = live.conversationId ?? live.fallbackSessionId;
  for (const requestId of [...live.permissions]) {
    live.writer.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason, sessionId, provider: 'antigravity' }));
    pending.get(requestId)?.resolve(null);
  }
}

/** Starts the ACP session: a new one, or the chat's conversation resumed. */
async function openSession(live: LiveProcess, cwd: string, resumeId: string | null): Promise<void> {
  await request(live, 'initialize', {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  if (resumeId) {
    live.loading = true;
    try {
      await request(live, 'session/load', { sessionId: resumeId, cwd, mcpServers: [] });
    } finally {
      live.loading = false;
    }
    live.conversationId = resumeId;
    return;
  }
  const created = await request(live, 'session/new', { cwd, mcpServers: [] });
  const sessionId = readString(created.sessionId);
  if (!sessionId) {
    throw { message: 'Antigravity did not return a session id' };
  }
  live.conversationId = sessionId;
  const models = created.models as AnyRecord | undefined;
  live.model = readString(models?.currentModelId);
  live.writer.setSessionId?.(sessionId);
  live.writer.send(createNormalizedMessage({
    kind: 'session_created',
    newSessionId: sessionId,
    sessionId,
    provider: 'antigravity',
  }));
}

/** Runs one chat turn, reusing the chat's AGY process when it can. */
async function runAntigravity(
  command: string,
  options: AnyRecord,
  writer: ProviderRuntimeWriter,
  context: ProviderRuntimeContext,
  dependencies: AntigravityRuntimeDependencies,
  liveProcesses: Map<string, LiveProcess>,
  pendingPermissions: Map<string, PendingPermission>,
  triedAccounts: string[] = [],
): Promise<void> {
  const appSessionId = readStringOption(options, 'sessionId');
  // A turn retried on another account resumes the conversation the first attempt opened.
  const providerSessionId = readStringOption(options, 'antigravityResumeId') ?? context.resolveProviderSessionId(appSessionId);
  const fallbackSessionId = appSessionId ?? providerSessionId ?? `${Date.now()}`;
  const processKey = appSessionId ?? providerSessionId ?? fallbackSessionId;
  const workingDirectory = readStringOption(options, 'cwd')
    ?? readStringOption(options, 'projectPath')
    ?? process.cwd();
  const sessionSummary = readStringOption(options, 'sessionSummary');

  const fail = (message: string, sessionId: string): Error => {
    const error = new Error(message);
    writer.send(createNormalizedMessage({ kind: 'error', content: message, sessionId, provider: 'antigravity' }));
    writer.send(createCompleteMessage({ provider: 'antigravity', sessionId, exitCode: 1 }));
    notifyRunFailed({
      userId: writer.userId ?? null,
      provider: 'antigravity',
      sessionId: fallbackSessionId,
      sessionName: sessionSummary,
      error,
    });
    return error;
  };

  let resolvedModel: string | undefined;
  try {
    resolvedModel = await context.resolveResumeModel(appSessionId ?? undefined, readStringOption(options, 'model'));
  } catch (error) {
    throw fail(error instanceof Error ? error.message : String(error), providerSessionId ?? fallbackSessionId);
  }

  let account: Awaited<ReturnType<AntigravityAccountsService['resolveForTurn']>> = null;
  try {
    account = dependencies.accounts ? await dependencies.accounts.resolveForTurn(processKey, triedAccounts) : null;
  } catch (error) {
    console.warn('[Antigravity] Could not pick an account, using the default one:', error instanceof Error ? error.message : error);
  }
  const accountId = account?.account.id ?? null;

  const signature = JSON.stringify([workingDirectory, accountId]);
  let live = liveProcesses.get(processKey);
  if (live && (live.exited || live.turn || live.signature !== signature)) {
    stopProcess(live, liveProcesses, processKey);
    live = undefined;
  }

  if (!live) {
    const child = dependencies.spawnProcess(
      resolveConfiguredCliExecutable(process.env.AGY_CLI_PATH, 'agy'),
      [...ANTIGRAVITY_ACP_ARGS],
      {
        cwd: workingDirectory,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: account?.env ?? buildProviderCliEnv(),
      },
    );
    const created: LiveProcess = {
      child,
      signature,
      conversationId: null,
      appSessionId,
      writer,
      context,
      sessionSummary,
      fallbackSessionId,
      ready: null,
      loading: false,
      model: null,
      mode: 'default',
      autoApprove: false,
      turn: null,
      turnCount: 0,
      aborted: false,
      cancelTimer: null,
      exited: false,
      stderr: '',
      idleTimer: null,
      nextRequestId: 0,
      requests: new Map(),
      permissions: new Set(),
      streaming: false,
      producedWork: false,
      thought: '',
      toolCalls: new Set(),
      toolResults: new Set(),
      transcriptOffset: 0,
      transcriptRemainder: '',
    };
    attachProcess(created, liveProcesses, processKey, pendingPermissions, dependencies);
    created.ready = openSession(created, workingDirectory, providerSessionId);
    live = created;
  }

  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
    live.idleTimer = null;
  }
  live.writer = writer;
  live.context = context;
  live.appSessionId = appSessionId;
  live.sessionSummary = sessionSummary;
  live.fallbackSessionId = fallbackSessionId;
  live.aborted = false;
  live.streaming = false;
  live.producedWork = false;
  live.thought = '';

  const current = live;
  current.turnCount += 1;
  const turnId = current.turnCount;
  // The turn exists from here on, so an abort or an exit while the session
  // opens settles it instead of leaving the run hanging.
  const outcomePromise = new Promise<TurnOutcome>((resolve) => {
    current.turn = { id: turnId, settle: resolve };
  });
  const isCurrentTurn = () => current.turn?.id === turnId && !current.aborted;
  const finishTurn = (outcome: TurnOutcome) => {
    if (current.turn?.id !== turnId) {
      return;
    }
    const turn = current.turn;
    current.turn = null;
    turn.settle(outcome);
  };

  void (async () => {
    try {
      await current.ready;
      if (!isCurrentTurn()) {
        return;
      }
      if (current.conversationId) {
        writer.setSessionId?.(current.conversationId);
      }
      if (resolvedModel && resolvedModel !== current.model) {
        await request(current, 'session/set_model', { sessionId: current.conversationId, modelId: resolvedModel });
        current.model = resolvedModel;
      }
      const mode = resolveAntigravityMode(options.permissionMode);
      if (mode !== current.mode) {
        await request(current, 'session/set_mode', { sessionId: current.conversationId, modeId: mode });
        current.mode = mode;
      }
      current.autoApprove = options.permissionMode === 'bypassPermissions';
      await startTranscriptTail(current);
      if (!isCurrentTurn()) {
        return;
      }
      const result = await request(current, 'session/prompt', {
        sessionId: current.conversationId,
        prompt: [{ type: 'text', text: command.trim() }],
      });
      await forwardNewThinking(current).catch(() => {});
      const outputSessionId = current.conversationId ?? fallbackSessionId;
      closeStream(current, outputSessionId);
      const usage = result.usage as AnyRecord | undefined;
      if (usage) {
        const inputTokens = finiteNumber(usage.inputTokens) + finiteNumber(usage.cachedReadTokens);
        const outputTokens = finiteNumber(usage.outputTokens) + finiteNumber(usage.thoughtTokens);
        writer.send(createNormalizedMessage({
          kind: 'status',
          text: 'token_budget',
          tokenBudget: buildTokenBudget({
            used: inputTokens + outputTokens,
            inputTokens,
            outputTokens,
            cacheReadTokens: finiteNumber(usage.cachedReadTokens),
          }),
          sessionId: outputSessionId,
          provider: 'antigravity',
        }));
      }
      switch (result.stopReason) {
        case 'cancelled':
          finishTurn(current.aborted ? { code: 1, aborted: true } : { code: 1, error: 'Antigravity cancelled the turn' });
          return;
        case 'refusal':
          finishTurn({ code: 1, error: 'Antigravity refused to continue this turn' });
          return;
        default:
          finishTurn({ code: 0 });
      }
    } catch (error) {
      if (current.aborted) {
        finishTurn({ code: 1, aborted: true });
        return;
      }
      finishTurn({ code: 1, error: rpcErrorMessage(error) });
    }
  })();

  const outcome = await outcomePromise;
  if (current.cancelTimer) {
    clearTimeout(current.cancelTimer);
    current.cancelTimer = null;
  }
  cancelPermissions(current, pendingPermissions, outcome.aborted ? 'cancelled' : 'turn ended');

  const outputSessionId = current.conversationId ?? fallbackSessionId;
  if (outcome.aborted) {
    // The websocket abort handler owns the terminal aborted frame.
    notifyRunStopped({
      userId: writer.userId ?? null,
      provider: 'antigravity',
      sessionId: fallbackSessionId,
      sessionName: sessionSummary,
      stopReason: 'aborted',
    });
    scheduleIdle(current, liveProcesses, processKey, dependencies);
    return;
  }

  // Out of quota before showing anything: the turn moves to the next account,
  // resuming the same conversation there.
  if (outcome.code !== 0 && accountId && dependencies.accounts && isAntigravityUsageLimit(outcome.error) && !current.producedWork) {
    dependencies.accounts.markExhausted(accountId);
    const tried = [...triedAccounts, accountId];
    const next = await dependencies.accounts.resolveForTurn(processKey, tried).catch(() => null);
    if (next && !tried.includes(next.account.id)) {
      stopProcess(current, liveProcesses, processKey);
      writer.send(createNormalizedMessage({
        kind: 'status',
        text: `Antigravity: ${account?.account.label ?? accountId} is out of quota, continuing on ${next.account.label}`,
        sessionId: outputSessionId,
        provider: 'antigravity',
      }));
      return runAntigravity(
        command,
        { ...options, ...(current.conversationId ? { antigravityResumeId: current.conversationId } : {}) },
        writer,
        context,
        dependencies,
        liveProcesses,
        pendingPermissions,
        tried,
      );
    }
  }

  if (outcome.error) {
    writer.send(createNormalizedMessage({ kind: 'error', content: outcome.error, sessionId: outputSessionId, provider: 'antigravity' }));
  }
  writer.send(createCompleteMessage({ provider: 'antigravity', sessionId: outputSessionId, exitCode: outcome.code }));

  if (outcome.code === 0) {
    notifyRunStopped({
      userId: writer.userId ?? null,
      provider: 'antigravity',
      sessionId: fallbackSessionId,
      sessionName: sessionSummary,
      stopReason: 'completed',
    });
    scheduleIdle(current, liveProcesses, processKey, dependencies);
    return;
  }

  // A process whose session never opened cannot serve the next turn.
  if (!current.conversationId) {
    stopProcess(current, liveProcesses, processKey);
  } else {
    scheduleIdle(current, liveProcesses, processKey, dependencies);
  }
  const error = new Error(outcome.error ?? `Antigravity CLI exited with code ${outcome.code}`);
  notifyRunFailed({
    userId: writer.userId ?? null,
    provider: 'antigravity',
    sessionId: fallbackSessionId,
    sessionName: sessionSummary,
    error,
  });
  throw error;
}

/** Keeps a finished process for the chat's next turn, then closes it. */
function scheduleIdle(
  live: LiveProcess,
  liveProcesses: Map<string, LiveProcess>,
  processKey: string,
  dependencies: AntigravityRuntimeDependencies,
): void {
  if (live.exited || liveProcesses.get(processKey) !== live) {
    return;
  }
  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
  }
  live.idleTimer = setTimeout(() => stopProcess(live, liveProcesses, processKey), dependencies.idleMs);
  live.idleTimer.unref?.();
}

/** Wires stdout parsing and exit handling for a freshly spawned process. */
function attachProcess(
  live: LiveProcess,
  liveProcesses: Map<string, LiveProcess>,
  processKey: string,
  pendingPermissions: Map<string, PendingPermission>,
  dependencies: AntigravityRuntimeDependencies,
): void {
  liveProcesses.set(processKey, live);
  let buffered = '';
  let updateQueue: Promise<void> = Promise.resolve();

  const handleMessage = (message: AnyRecord) => {
    const hasId = typeof message.id === 'number' || typeof message.id === 'string';
    if (hasId && typeof message.method !== 'string') {
      const waiting = live.requests.get(message.id as number);
      if (!waiting) {
        return;
      }
      live.requests.delete(message.id as number);
      // Responses wait for the updates sent before them, so a prompt result
      // never overtakes its last chunks.
      void updateQueue.then(() => {
        if (message.error) {
          waiting.reject(message.error as RpcError);
        } else {
          waiting.resolve((message.result ?? {}) as AnyRecord);
        }
      });
      return;
    }
    const params = (message.params ?? {}) as AnyRecord;
    if (message.method === 'session/update') {
      const update = (params.update ?? {}) as AnyRecord;
      updateQueue = updateQueue.then(() => handleSessionUpdate(live, update)).catch((error) => {
        console.warn('[Antigravity] Failed to handle an update:', error instanceof Error ? error.message : error);
      });
      return;
    }
    if (!hasId) {
      return;
    }
    if (message.method === 'session/request_permission') {
      void updateQueue
        .then(() => handlePermissionRequest(live, params, pendingPermissions, dependencies))
        .then((result) => writeLine(live, { id: message.id, result }))
        .catch(() => writeLine(live, { id: message.id, result: { outcome: { outcome: 'cancelled' } } }));
      return;
    }
    writeLine(live, { id: message.id, error: { code: -32601, message: `Studio does not support ${String(message.method)}` } });
  };

  live.child.stdout?.on('data', (data: Buffer | string) => {
    buffered += data.toString();
    let newline = buffered.indexOf('\n');
    while (newline >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      newline = buffered.indexOf('\n');
      if (!line) {
        continue;
      }
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && typeof message === 'object') {
        handleMessage(message as AnyRecord);
      }
    }
  });

  live.child.stderr?.on('data', (data: Buffer | string) => {
    // Bounded: a long-lived process should not grow this without limit.
    live.stderr = `${live.stderr}${data.toString()}`.slice(-8000);
  });

  const onExit = async (code: number | null, spawnError?: Error) => {
    if (live.exited) {
      return;
    }
    live.exited = true;
    if (live.idleTimer) {
      clearTimeout(live.idleTimer);
      live.idleTimer = null;
    }
    if (liveProcesses.get(processKey) === live) {
      liveProcesses.delete(processKey);
    }

    let error: string;
    if (spawnError || code === 127) {
      const installed = await live.context.isProviderInstalled();
      error = installed ? (spawnError?.message ?? `Antigravity CLI exited with code ${code}`) : NOT_INSTALLED_MESSAGE;
    } else {
      const stderr = live.stderr.trim();
      error = code === null
        ? 'Antigravity CLI process was terminated'
        : `Antigravity CLI exited with code ${code}${stderr ? `: ${stderr}` : ''}`;
    }
    const waiting = [...live.requests.values()];
    live.requests.clear();
    for (const entry of waiting) {
      entry.reject({ message: error });
    }
    if (live.turn && !live.aborted && waiting.length === 0) {
      const turn = live.turn;
      live.turn = null;
      turn.settle({ code: code === 0 || code === null ? 1 : code, error });
    }
  };

  live.child.once('close', (code: number | null) => { void updateQueue.then(() => onExit(code)); });
  live.child.once('error', (error: Error) => { void updateQueue.then(() => onExit(null, error)); });
  // A write to a process that died before reading stdin must not crash the server.
  live.child.stdin?.on('error', () => {});
}

/** Closes a process's stdin and, if it is mid-turn, kills it. */
function stopProcess(live: LiveProcess, liveProcesses: Map<string, LiveProcess>, processKey: string): void {
  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
    live.idleTimer = null;
  }
  if (liveProcesses.get(processKey) === live) {
    liveProcesses.delete(processKey);
  }
  if (live.exited) {
    return;
  }
  live.child.stdin?.end();
  if (live.turn) {
    live.child.kill('SIGTERM');
  }
}

/**
 * Stops the running turn of an app or provider session id with
 * `session/cancel`; the process stays for the next turn. One that does not
 * stop within the grace period is killed.
 */
function abortAntigravitySession(
  sessionId: string,
  liveProcesses: Map<string, LiveProcess>,
  pendingPermissions: Map<string, PendingPermission>,
  dependencies: AntigravityRuntimeDependencies,
): boolean {
  const live = liveProcesses.get(sessionId)
    ?? [...liveProcesses.values()].find((entry) => entry.conversationId === sessionId);
  if (!live || !live.turn) {
    return false;
  }
  live.aborted = true;
  cancelPermissions(live, pendingPermissions, 'cancelled');
  if (live.conversationId) {
    writeLine(live, { method: 'session/cancel', params: { sessionId: live.conversationId } });
  }
  live.cancelTimer = setTimeout(() => {
    if (!live.turn) {
      return;
    }
    const turn = live.turn;
    live.turn = null;
    for (const [key, entry] of liveProcesses) {
      if (entry === live) liveProcesses.delete(key);
    }
    live.child.kill('SIGTERM');
    turn.settle({ code: 1, aborted: true });
  }, dependencies.cancelGraceMs);
  // A turn still opening its session has no prompt to cancel yet.
  if (!live.conversationId) {
    const turn = live.turn;
    live.turn = null;
    turn.settle({ code: 1, aborted: true });
  }
  return true;
}

/**
 * Creates an Antigravity runtime adapter with injectable process
 * dependencies. The provider registry uses the defaults; Providers module
 * tests inject deterministic in-memory subprocesses.
 */
export function createAntigravityRuntime(
  overrides: Partial<AntigravityRuntimeDependencies> = {},
): IProviderRuntime {
  const dependencies: AntigravityRuntimeDependencies = {
    spawnProcess: crossSpawn as AntigravitySpawn,
    idleMs: parseInt(process.env.ANTIGRAVITY_IDLE_MS ?? '', 10) || DEFAULT_IDLE_MS,
    cancelGraceMs: DEFAULT_CANCEL_GRACE_MS,
    permissionTimeoutMs: DEFAULT_PERMISSION_TIMEOUT_MS,
    accounts: antigravityAccountsService,
    ...overrides,
  };
  const liveProcesses = new Map<string, LiveProcess>();
  const pendingPermissions = new Map<string, PendingPermission>();

  return {
    run: (command, options, writer, context) => (
      runAntigravity(command, options, writer, context, dependencies, liveProcesses, pendingPermissions)
    ),
    abort: (sessionId) => abortAntigravitySession(sessionId, liveProcesses, pendingPermissions, dependencies),
    permissions: {
      resolve: (requestId, decision) => {
        pendingPermissions.get(requestId)?.resolve(decision);
      },
      listPending: (sessionId) => [...pendingPermissions.entries()]
        .filter(([, entry]) => entry.appSessionId === sessionId)
        .map(([requestId, entry]) => ({
          requestId,
          toolName: entry.toolName,
          input: entry.input,
          sessionId,
          receivedAt: entry.receivedAt,
        })),
    },
  };
}

/** Runtime adapter consumed by the Providers registry and runtime service. */
export const antigravityRuntime: IProviderRuntime = createAntigravityRuntime();
