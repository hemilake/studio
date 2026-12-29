import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProviderPermissionDecision } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { createMobileChatsService } from '../mobile-chats.service.js';
import type { MobileChatsDependencies, SearchMatch } from '../mobile-chats.service.js';

type SessionRow = NonNullable<ReturnType<MobileChatsDependencies['sessions']['getById']>>;
type StartedTurn = Parameters<MobileChatsDependencies['runs']['startTurn']>[0];

function row(overrides: Partial<SessionRow> & { session_id: string }): SessionRow {
  return {
    provider: 'claude',
    provider_session_id: 'native-1',
    project_path: '/home/me/chat',
    custom_name: 'Trip to Soria',
    model: null,
    effort: null,
    forked_from_session_id: null,
    is_private: 0,
    isArchived: 0,
    created_at: '2026-12-26T09:00:00.000Z',
    updated_at: '2026-12-26T10:00:00.000Z',
    ...overrides,
  };
}

function createHarness(options: { preferences?: Record<string, unknown>; matches?: SearchMatch[]; dispatching?: Promise<void> } = {}) {
  const sessions = new Map<string, SessionRow>([
    ['chat-1', row({ session_id: 'chat-1' })],
    ['other', row({ session_id: 'other', project_path: '/home/me/work' })],
    ['job', row({ session_id: 'job', provider_session_id: 'job' })],
  ]);
  const running = new Map<string, () => void>();
  const turns: StartedTurn[] = [];
  const drafts = new Map<string, { text: string; queuedMessage: unknown | null }>();
  const resolved: Array<{ requestId: string; decision: ProviderPermissionDecision }> = [];
  const pending: Array<{ requestId: string }> = [];
  const preferences: Record<string, unknown> = { ...options.preferences };
  let refusal: string | null = null;
  let created = 0;

  const service = createMobileChatsService({
    workspacesRoot: '/home/me',
    getPreferences: () => preferences,
    savePreferences: (_userId, updates) => { Object.assign(preferences, updates); },
    ensureProject: async (path) => `project:${path}`,
    sessions: {
      getById: (id) => sessions.get(id) ?? null,
      listPage: (path, filter, limit, offset) => {
        const all = [...sessions.values()].filter((session) => session.project_path === path
          && (filter === 'archived') === Boolean(session.isArchived)
          && (filter !== 'private' || session.is_private === 1));
        return { sessions: all.slice(offset, offset + limit), total: all.length };
      },
      create: (provider, projectPath, initialMessage, isPrivate) => {
        created += 1;
        const sessionId = `new-${created}`;
        sessions.set(sessionId, row({
          session_id: sessionId, provider, project_path: projectPath, custom_name: initialMessage,
          is_private: isPrivate ? 1 : 0, provider_session_id: null,
        }));
        return { sessionId };
      },
      fetchHistory: async () => ({ messages: [], total: 0, hasMore: false, offset: 0, limit: null }),
      search: async () => options.matches ?? [],
    },
    runs: {
      listRunning: () => [...running.keys()].map((sessionId) => ({ sessionId, startedAt: 1_000 })),
      isProcessing: (id) => running.has(id),
      startTurn: (turn) => {
        if (refusal) {
          return Promise.resolve({ started: false, error: refusal });
        }
        turns.push(turn);
        return new Promise((resolve) => {
          running.set(turn.sessionId, () => { running.delete(turn.sessionId); resolve({ started: true, error: null }); });
        });
      },
      abort: async (_provider, id) => running.get(id)?.(),
      dispatchQueued: async () => { turns.push({ sessionId: 'dispatched', userId: 1, content: '', options: {} }); await options.dispatching; },
    },
    permissions: {
      listPending: () => pending,
      resolve: (requestId, decision) => { resolved.push({ requestId, decision }); },
    },
    drafts: {
      get: (userId, scope) => drafts.get(`${userId}:${scope}`) ?? null,
      save: (userId, scope, draft) => { drafts.set(`${userId}:${scope}`, draft); },
    },
    now: () => Date.parse('2026-12-26T10:00:00.000Z'),
  });
  return {
    service, sessions, running, turns, drafts, resolved, pending, preferences,
    refuse: (error: string | null) => { refusal = error; },
  };
}

function hasCode(code: string) {
  return (error: unknown) => error instanceof AppError && error.code === code;
}

test('only the chats of the Chat workspace exist for the app', async () => {
  const { service } = createHarness();
  await assert.rejects(service.getChat(1, 'other'), hasCode('CHAT_NOT_FOUND'));
  assert.throws(() => service.sendMessage(1, 'other', { content: 'hi' }), hasCode('CHAT_NOT_FOUND'));
  await assert.rejects(service.stop(1, 'missing'), hasCode('CHAT_NOT_FOUND'));
  assert.deepEqual((await service.getWorkspace(1)).chat, { projectId: 'project:/home/me/chat', path: '/home/me/chat' });
});

test('a new chat starts with the workspace defaults and the user\'s permissions', async () => {
  const { service, turns } = createHarness({
    preferences: { chatWorkspaceModel: 'opus[1m]', claudePermissions: { allowedTools: ['Read'], skipPermissions: true } },
  });
  const result = await service.createChat(1, { content: 'Plan the trip', options: { permissionMode: 'acceptEdits', cwd: '/etc' } });
  assert.deepEqual(result, { chatId: 'new-1', status: 'started' });
  assert.deepEqual(turns[0].options, {
    model: 'opus[1m]',
    effort: 'medium',
    permissionMode: 'acceptEdits',
    toolsSettings: { allowedTools: ['Read'], disallowedTools: [], skipPermissions: true },
    skipPermissions: true,
    sessionSummary: 'Plan the trip',
    attachments: [],
  });
});

test('a turn is spoken only when the app says so', async () => {
  const { service, turns } = createHarness();
  await service.createChat(1, { content: 'What is on today?', options: { spoken: true } });
  assert.equal(turns[0].options.spoken, true);
  await service.createChat(1, { content: 'What is on today?', options: { spoken: 'yes' } });
  assert.equal('spoken' in turns[1].options, false);
});

test('the options of an edit are those the chat runs with', async () => {
  const { service, sessions } = createHarness();
  sessions.set('chat-1', row({ session_id: 'chat-1', model: 'opus', effort: 'high' }));
  const options = service.getTurnOptions(1, 'chat-1', { permissionMode: 'plan', cwd: '/etc' });
  assert.equal(options.model, 'opus');
  assert.equal(options.effort, 'high');
  assert.equal(options.permissionMode, 'plan');
  assert.equal('cwd' in options, false);
  assert.throws(() => service.getTurnOptions(1, 'other', {}), hasCode('CHAT_NOT_FOUND'));
});

test('a retried request does not send twice', async () => {
  const { service, turns } = createHarness();
  const input = { content: 'Once', clientId: 'abc' };
  const [first, second] = await Promise.all([service.createChat(1, input), service.createChat(1, input)]);
  assert.deepEqual(first, second);
  assert.equal(turns.length, 1);
});

test('a refused turn is an error and can be sent again', async () => {
  const { service, refuse, turns } = createHarness();
  refuse('Provider is not available.');
  await assert.rejects(service.sendMessage(1, 'chat-1', { content: 'Hi', clientId: 'x' }), hasCode('TURN_NOT_STARTED'));
  refuse(null);
  assert.equal((await service.sendMessage(1, 'chat-1', { content: 'Hi', clientId: 'x' })).status, 'started');
  assert.equal(turns.length, 1);
});

test('messages sent while a run works wait together and go when it ends', async () => {
  const { service, running, turns, drafts } = createHarness();
  drafts.set('1:chat-1', { text: 'half a thought', queuedMessage: null });
  await service.sendMessage(1, 'chat-1', { content: 'First' });
  assert.equal(service.isPhoneTurn('chat-1'), true);
  assert.equal((await service.sendMessage(1, 'chat-1', { content: 'Second' })).status, 'queued');
  await service.sendMessage(1, 'chat-1', { content: 'Third', attachments: [{ path: '/a.png' }] });

  const chat = await service.getChat(1, 'chat-1');
  assert.deepEqual(chat.queued, { content: 'Second\n\nThird', attachments: [{ path: '/a.png' }] });
  assert.equal(chat.draft, 'half a thought');
  assert.equal(chat.isRunning, true);

  running.get('chat-1')?.();
  await service.finishTurn(1, 'chat-1');
  assert.equal(turns.at(-1)?.sessionId, 'dispatched');
});

test('a message sent between two runs does not overtake the queued one', async () => {
  const { service, running, turns } = createHarness();
  await service.sendMessage(1, 'chat-1', { content: 'First' });
  await service.sendMessage(1, 'chat-1', { content: 'Second' });
  running.get('chat-1')?.();
  assert.equal((await service.sendMessage(1, 'chat-1', { content: 'Third' })).status, 'queued');
  assert.equal(turns.length, 1);
  assert.equal((await service.getChat(1, 'chat-1')).queued?.content, 'Second\n\nThird');
  await service.finishTurn(1, 'chat-1');
  assert.equal(turns.at(-1)?.sessionId, 'dispatched');
});

test('a chat is free again when its queued turn ends, however long others last', async () => {
  const { service, running, turns } = createHarness({ dispatching: new Promise(() => {}) });
  await service.sendMessage(1, 'chat-1', { content: 'First' });
  await service.sendMessage(1, 'chat-1', { content: 'Second' });
  running.get('chat-1')?.();
  void service.finishTurn(1, 'chat-1');
  assert.equal((await service.sendMessage(1, 'chat-1', { content: 'Third' })).status, 'queued');
  service.takeQueued(1, 'chat-1');
  await service.finishTurn(1, 'chat-1');
  assert.equal((await service.sendMessage(1, 'chat-1', { content: 'Fourth' })).status, 'started');
  assert.equal(turns.at(-1)?.content, 'Fourth');
});

test('a run that started meanwhile keeps the queue for its own end', async () => {
  const { service, running, turns } = createHarness();
  await service.sendMessage(1, 'chat-1', { content: 'First' });
  running.get('chat-1')?.();
  await service.sendMessage(1, 'chat-1', { content: 'Second' });
  await service.sendMessage(1, 'chat-1', { content: 'Third' });
  await service.finishTurn(1, 'chat-1');
  assert.equal(turns.length, 2);
  assert.equal(service.isPhoneTurn('chat-1'), true);
  running.get('chat-1')?.();
  await service.finishTurn(1, 'chat-1');
  assert.equal(turns.at(-1)?.sessionId, 'dispatched');
});

test('a queued message can be taken back', async () => {
  const { service, turns, running } = createHarness();
  await service.sendMessage(1, 'chat-1', { content: 'First' });
  await service.sendMessage(1, 'chat-1', { content: 'Wait' });
  assert.deepEqual(service.takeQueued(1, 'chat-1'), { content: 'Wait', attachments: [] });
  assert.equal(service.takeQueued(1, 'chat-1'), null);
  running.get('chat-1')?.();
  await service.finishTurn(1, 'chat-1');
  assert.equal(turns.length, 1);
});

test('saving a draft leaves the waiting message alone', async () => {
  const { service, drafts } = createHarness();
  await service.sendMessage(1, 'chat-1', { content: 'First' });
  await service.sendMessage(1, 'chat-1', { content: 'Wait' });
  service.saveDraft(1, 'chat-1', 'typing');
  assert.equal(drafts.get('1:chat-1')?.text, 'typing');
  assert.equal((drafts.get('1:chat-1')?.queuedMessage as { content: string } | undefined)?.content, 'Wait');
});

test('an empty message is refused', async () => {
  const { service } = createHarness();
  await assert.rejects(service.createChat(1, { content: '  ' }), hasCode('EMPTY_MESSAGE'));
  await assert.rejects(service.createChat(1, { content: 'x', provider: 'nope' }), hasCode('UNSUPPORTED_PROVIDER'));
});

test('a permission is answered once, and "always" is remembered', () => {
  const { service, pending, resolved, preferences } = createHarness({
    preferences: { claudePermissions: { allowedTools: ['Read'], disallowedTools: ['Bash(git push:*)'], skipPermissions: false } },
  });
  pending.push({ requestId: 'r-1' });
  service.resolvePermission(1, 'chat-1', 'r-1', { allow: true, rememberEntry: 'Bash(git push:*)' });
  assert.deepEqual(resolved, [{ requestId: 'r-1', decision: { allow: true, rememberEntry: 'Bash(git push:*)' } }]);
  assert.deepEqual(preferences.claudePermissions, {
    allowedTools: ['Read', 'Bash(git push:*)'], disallowedTools: [], skipPermissions: false,
  });
  pending.length = 0;
  assert.throws(() => service.resolvePermission(1, 'chat-1', 'r-1', { allow: true }), hasCode('PERMISSION_NOT_PENDING'));
});

test('a denial never grows the allow-list', () => {
  const { service, pending, preferences } = createHarness();
  pending.push({ requestId: 'r-1' });
  service.resolvePermission(1, 'chat-1', 'r-1', { allow: false, rememberEntry: 'Bash', message: 'No' });
  assert.equal(preferences.claudePermissions, undefined);
});

test('search groups matches by chat and leaves automated runs out', async () => {
  const match = { highlights: [], role: 'user', timestamp: null };
  const { service } = createHarness({
    matches: [
      { chatId: 'chat-1', snippet: null, ...match },
      { chatId: 'chat-1', snippet: 'to Soria', ...match },
      { chatId: 'job', snippet: 'Soria', ...match },
    ],
  });
  const { results } = await service.search(1, 'soria');
  assert.equal(results.length, 1);
  assert.equal(results[0].matches.length, 1);
  assert.deepEqual(await service.search(1, 's'), { results: [] });
});
