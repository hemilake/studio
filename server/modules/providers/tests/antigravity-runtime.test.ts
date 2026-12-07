import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { AntigravitySessionsProvider } from '@/modules/providers/list/antigravity/antigravity-sessions.provider.js';
import {
  ANTIGRAVITY_ACP_ARGS,
  createAntigravityRuntime,
  resolveAntigravityMode,
} from '@/modules/providers/list/antigravity/antigravity-runtime.provider.js';
import type {
  AnyRecord,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';

const sessionsProvider = new AntigravitySessionsProvider();

function createRuntimeContext(
  overrides: Partial<ProviderRuntimeContext> = {},
): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async (_sessionId, requestedModel) => requestedModel || undefined,
    getProviderModels: async () => ({ OPTIONS: [], DEFAULT: '' }),
    normalizeMessage: (raw, sessionId) => sessionsProvider.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    ...overrides,
  };
}

type FakeAntigravityProcess = EventEmitter & {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill(signal?: NodeJS.Signals): boolean;
};

function createFakeProcess(
  onKill?: (signal: NodeJS.Signals | undefined) => void,
): FakeAntigravityProcess {
  const child = new EventEmitter() as FakeAntigravityProcess;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = (signal) => {
    onKill?.(signal);
    queueMicrotask(() => child.emit('close', null, signal));
    return true;
  };
  return child;
}

function createWriter(onMessage?: (message: AnyRecord) => void): {
  writer: ProviderRuntimeWriter;
  messages: AnyRecord[];
  getProviderSessionId(): string | null;
} {
  const messages: AnyRecord[] = [];
  let providerSessionId: string | null = null;
  return {
    messages,
    getProviderSessionId: () => providerSessionId,
    writer: {
      userId: null,
      send(data) {
        const message = data as AnyRecord;
        messages.push(message);
        onMessage?.(message);
      },
      setSessionId(sessionId) {
        providerSessionId = sessionId;
      },
    },
  };
}

type AgentApi = {
  /** Sends a `session/update` for the session. */
  update(update: AnyRecord): void;
  /** Sends a request to the client and resolves with its result. */
  ask(method: string, params: AnyRecord): Promise<AnyRecord>;
};

type AgentHandlers = {
  /** Handles one client request; returns its result, or throws an RPC error. */
  [method: string]: (params: AnyRecord, agent: AgentApi) => unknown;
};

/**
 * Fake `agy acp`: a JSON-RPC peer on the fake process's pipes. Requests go to
 * `handlers` by method (initialize, session/new and session/set_* have
 * defaults); every message the client sends is kept in `received`.
 */
function createAcpAgent(
  handlers: AgentHandlers,
  options: { sessionId?: string; onKill?: (signal: NodeJS.Signals | undefined) => void } = {},
) {
  const child = createFakeProcess(options.onKill);
  const received: AnyRecord[] = [];
  const replies = new Map<number, (result: AnyRecord) => void>();
  let nextId = 1000;
  let currentSession = options.sessionId ?? 'agy-session';
  const write = (message: AnyRecord) => child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const agent: AgentApi = {
    update: (update) => write({ method: 'session/update', params: { sessionId: currentSession, update } }),
    ask: (method, params) => new Promise((resolve) => {
      nextId += 1;
      replies.set(nextId, resolve);
      write({ id: nextId, method, params });
    }),
  };
  const defaults: AgentHandlers = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    'session/new': () => ({ sessionId: currentSession, models: { currentModelId: 'agy-default' } }),
    'session/load': (params) => {
      currentSession = String(params.sessionId);
      return {};
    },
    'session/set_model': () => ({}),
    'session/set_mode': () => ({}),
  };
  let pending = '';
  child.stdin.on('data', (chunk: Buffer) => {
    pending += chunk.toString();
    let newline = pending.indexOf('\n');
    while (newline >= 0) {
      const message = JSON.parse(pending.slice(0, newline)) as AnyRecord;
      pending = pending.slice(newline + 1);
      newline = pending.indexOf('\n');
      received.push(message);
      if (message.id !== undefined && message.method === undefined) {
        replies.get(message.id as number)?.(message.result as AnyRecord);
        continue;
      }
      if (message.id === undefined) {
        handlers[message.method as string]?.(message.params as AnyRecord, agent);
        continue;
      }
      const handler = handlers[message.method as string] ?? defaults[message.method as string];
      void (async () => {
        try {
          const result = await handler?.(message.params as AnyRecord, agent);
          write({ id: message.id, result: result ?? {} });
        } catch (error) {
          write({ id: message.id, error: error as AnyRecord });
        }
      })();
    }
  });
  child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0, null)));
  const methods = () => received.filter((message) => message.method).map((message) => message.method as string);
  return { child, received, methods, agent };
}

const text = (value: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });

/** A prompt handler that reads a file with a tool, then answers `reply`. */
function replyPrompt(reply = 'hola') {
  return async (_params: AnyRecord, agent: AgentApi) => {
    agent.update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', name: 'view_file', title: 'a.txt', status: 'in_progress', rawInput: { AbsolutePath: '/tmp/a.txt' } });
    agent.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', name: 'view_file', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '2 lines' } }] });
    agent.update(text(reply));
    agent.update({ sessionUpdate: 'usage_update', used: 15, size: 1000 });
    return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 5 } };
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('Antigravity permission modes map to ACP session modes', () => {
  assert.equal(resolveAntigravityMode('plan'), 'plan');
  assert.equal(resolveAntigravityMode('acceptEdits'), 'accept-edits');
  assert.equal(resolveAntigravityMode('bypassPermissions'), 'default');
  assert.equal(resolveAntigravityMode('default'), 'default');
  assert.deepEqual(ANTIGRAVITY_ACP_ARGS, ['acp']);
});

test('Antigravity opens an ACP session, streams text and tool calls and captures the conversation id', async () => {
  const { child, methods } = createAcpAgent({ 'session/prompt': replyPrompt() }, { sessionId: 'agy-conv-1' });
  let spawnArgs: string[] = [];
  const runtime = createAntigravityRuntime({
    accounts: null,
    spawnProcess: (_command, args) => {
      spawnArgs = args;
      return child as never;
    },
  });
  const { writer, messages, getProviderSessionId } = createWriter();

  await runtime.run('Hi', { sessionId: 'app-1', cwd: '/tmp' }, writer, createRuntimeContext());

  assert.deepEqual(spawnArgs, ['acp']);
  assert.deepEqual(methods(), ['initialize', 'session/new', 'session/prompt']);
  assert.equal(getProviderSessionId(), 'agy-conv-1');
  const kinds = messages.map((message) => message.kind).filter((kind) => kind !== 'status');
  assert.deepEqual(kinds, ['session_created', 'tool_use', 'tool_result', 'stream_delta', 'stream_end', 'complete']);
  const toolUse = messages.find((message) => message.kind === 'tool_use');
  assert.equal(toolUse?.toolName, 'view_file');
  assert.deepEqual(toolUse?.toolInput, { AbsolutePath: '/tmp/a.txt' });
  assert.equal(messages.find((message) => message.kind === 'tool_result')?.content, '2 lines');
  assert.equal(messages.find((message) => message.kind === 'stream_delta')?.content, 'hola');
  assert.equal(messages.find((message) => message.kind === 'complete')?.exitCode, 0);
  assert.ok(messages.some((message) => message.kind === 'status' && message.tokenBudget?.total === 1000));
});

test('Antigravity sends the next turn to the same process and switches model and mode in it', async () => {
  const prompts: AnyRecord[] = [];
  const { child, methods, received } = createAcpAgent({
    'session/prompt': (params, agent) => {
      prompts.push(params);
      return replyPrompt()(params, agent);
    },
  });
  let spawns = 0;
  const runtime = createAntigravityRuntime({
    accounts: null,
    spawnProcess: () => {
      spawns += 1;
      return child as never;
    },
  });

  await runtime.run('One', { sessionId: 'app-2' }, createWriter().writer, createRuntimeContext());
  await runtime.run('Two', { sessionId: 'app-2', model: 'gemini-4-hydrogen-low', permissionMode: 'plan' }, createWriter().writer, createRuntimeContext());

  assert.equal(spawns, 1);
  assert.deepEqual(methods(), ['initialize', 'session/new', 'session/prompt', 'session/set_model', 'session/set_mode', 'session/prompt']);
  assert.equal(received.find((message) => message.method === 'session/set_model')?.params.modelId, 'gemini-4-hydrogen-low');
  assert.equal(received.find((message) => message.method === 'session/set_mode')?.params.modeId, 'plan');
  assert.deepEqual(prompts.map((params) => params.prompt[0].text), ['One', 'Two']);
});

test('Antigravity resumes with session/load and drops the history it replays', async () => {
  const { child, methods, received } = createAcpAgent({
    'session/load': (params, agent) => {
      agent.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } });
      agent.update(text('old answer'));
      return { sessionId: params.sessionId };
    },
    'session/prompt': async (_params, agent) => {
      agent.update(text('new answer'));
      return { stopReason: 'end_turn' };
    },
  });
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never });
  const { writer, messages, getProviderSessionId } = createWriter();

  await runtime.run('Continue', { sessionId: 'app-3' }, writer, createRuntimeContext({
    resolveProviderSessionId: (sessionId) => (sessionId === 'app-3' ? 'agy-existing' : null),
  }));

  assert.deepEqual(methods(), ['initialize', 'session/load', 'session/prompt']);
  assert.equal(received.find((message) => message.method === 'session/load')?.params.sessionId, 'agy-existing');
  assert.equal(getProviderSessionId(), 'agy-existing');
  assert.deepEqual(messages.filter((message) => message.kind === 'stream_delta').map((message) => message.content), ['new answer']);
  assert.equal(messages.some((message) => message.kind === 'session_created'), false);
});

test('Antigravity asks Studio before a tool runs and answers AGY with the chosen option', async () => {
  let answer: AnyRecord | null = null;
  const { child } = createAcpAgent({
    'session/prompt': async (_params, agent) => {
      answer = await agent.ask('session/request_permission', {
        sessionId: 'agy-session',
        toolCall: { toolCallId: 'call-9', name: 'run_command', rawInput: { CommandLine: 'rm -rf build' } },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      });
      return { stopReason: 'end_turn' };
    },
  });
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never });
  const { writer, messages } = createWriter((message) => {
    if (message.kind === 'permission_request') {
      assert.deepEqual(runtime.permissions?.listPending('app-perm').map((entry) => (entry as AnyRecord).toolName), ['run_command']);
      runtime.permissions?.resolve(message.requestId as string, { allow: false });
    }
  });

  await runtime.run('Clean', { sessionId: 'app-perm' }, writer, createRuntimeContext());

  const prompt = messages.find((message) => message.kind === 'permission_request');
  assert.equal(prompt?.toolName, 'run_command');
  assert.deepEqual(prompt?.input, { CommandLine: 'rm -rf build' });
  assert.ok(messages.some((message) => message.kind === 'permission_resolved' && message.requestId === prompt?.requestId));
  assert.deepEqual(answer, { outcome: { outcome: 'selected', optionId: 'deny' } });
  assert.deepEqual(runtime.permissions?.listPending('app-perm'), []);
});

test('Antigravity answers permission requests itself in bypassPermissions', async () => {
  let answer: AnyRecord | null = null;
  const { child } = createAcpAgent({
    'session/prompt': async (_params, agent) => {
      answer = await agent.ask('session/request_permission', {
        toolCall: { toolCallId: 'call-1', name: 'run_command' },
        options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
      });
      return { stopReason: 'end_turn' };
    },
  });
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never });
  const { writer, messages } = createWriter();

  await runtime.run('Go', { sessionId: 'app-bypass', permissionMode: 'bypassPermissions' }, writer, createRuntimeContext());

  assert.deepEqual(answer, { outcome: { outcome: 'selected', optionId: 'allow' } });
  assert.equal(messages.some((message) => message.kind === 'permission_request'), false);
});

test('Antigravity abort sends session/cancel, keeps the process and leaves the aborted complete to the gateway', async () => {
  let killed = false;
  let finishPrompt: ((value: AnyRecord) => void) | null = null;
  let started: () => void = () => {};
  const promptStarted = new Promise<void>((resolve) => { started = resolve; });
  const { child, received } = createAcpAgent({
    'session/prompt': () => new Promise((done) => {
      finishPrompt = done;
      started();
    }),
    'session/cancel': () => finishPrompt?.({ stopReason: 'cancelled' }),
  }, { onKill: () => { killed = true; } });
  const state = { child, received };
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => state.child as never });
  const { writer, messages } = createWriter();
  const run = runtime.run('Wait', { sessionId: 'app-abort' }, writer, createRuntimeContext());

  await promptStarted;
  assert.equal(await runtime.abort('app-abort'), true);
  await run;

  assert.equal(killed, false);
  assert.ok(state.received?.some((message) => message.method === 'session/cancel'));
  assert.equal(messages.some((message) => message.kind === 'complete'), false);
});

test('Antigravity kills a process that does not stop after session/cancel', async () => {
  let signal: NodeJS.Signals | undefined;
  let started: () => void = () => {};
  const promptStarted = new Promise<void>((resolve) => { started = resolve; });
  const { child } = createAcpAgent({
    'session/prompt': () => new Promise(() => started()),
  }, { onKill: (received) => { signal = received; } });
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never, cancelGraceMs: 5 });
  const run = runtime.run('Wait', { sessionId: 'app-stuck' }, createWriter().writer, createRuntimeContext());

  await promptStarted;
  assert.equal(await runtime.abort('app-stuck'), true);
  await run;

  assert.equal(signal, 'SIGTERM');
});

test('Antigravity reports a failed prompt as an error and a failed complete', async () => {
  const { child } = createAcpAgent({
    'session/prompt': () => {
      throw { code: -32000, message: 'quota exhausted' };
    },
  });
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never });
  const { writer, messages } = createWriter();

  await assert.rejects(runtime.run('Hi', { sessionId: 'app-err' }, writer, createRuntimeContext()), /quota exhausted/);

  assert.equal(messages.find((message) => message.kind === 'error')?.content, 'quota exhausted');
  assert.equal(messages.find((message) => message.kind === 'complete')?.exitCode, 1);
});

test('Antigravity closes an idle process after the idle period', async () => {
  const { child } = createAcpAgent({ 'session/prompt': replyPrompt() });
  let closed = false;
  child.once('close', () => { closed = true; });
  const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never, idleMs: 5 });

  await runtime.run('One', { sessionId: 'app-idle' }, createWriter().writer, createRuntimeContext());
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(closed, true);
});

test('Antigravity runtime uses the configured AGY executable', { concurrency: false }, async () => {
  const previousPath = process.env.AGY_CLI_PATH;
  const { child } = createAcpAgent({ 'session/prompt': replyPrompt() });
  let capturedCommand = '';
  const runtime = createAntigravityRuntime({
    accounts: null,
    spawnProcess: (command) => {
      capturedCommand = command;
      return child as never;
    },
  });

  try {
    process.env.AGY_CLI_PATH = '  "/opt/agent wrappers/agy"  ';
    await runtime.run('Hi', {}, createWriter().writer, createRuntimeContext());
    assert.equal(capturedCommand, '/opt/agent wrappers/agy');
  } finally {
    if (previousPath === undefined) {
      delete process.env.AGY_CLI_PATH;
    } else {
      process.env.AGY_CLI_PATH = previousPath;
    }
  }
});

test('Antigravity reports model-resolution failures as terminal errors', async () => {
  const runtime = createAntigravityRuntime({
    accounts: null,
    spawnProcess: () => {
      throw new Error('process must not start');
    },
  });
  const { writer, messages } = createWriter();
  await assert.rejects(
    runtime.run('Hi', { sessionId: 'app-model-error' }, writer, createRuntimeContext({
      resolveResumeModel: async () => {
        throw new Error('model lookup failed');
      },
    })),
    /model lookup failed/,
  );

  assert.equal(messages.some((message) => message.kind === 'error'), true);
  assert.equal(messages.filter((message) => message.kind === 'complete').length, 1);
});

test('Antigravity emits one terminal lifecycle when the CLI cannot spawn', async () => {
  const child = createFakeProcess();
  const runtime = createAntigravityRuntime({
    accounts: null,
    spawnProcess: () => {
      queueMicrotask(() => {
        child.emit('error', new Error('spawn agy ENOENT'));
        child.emit('close', -2, null);
      });
      return child as never;
    },
  });
  const { writer, messages } = createWriter();

  await assert.rejects(
    runtime.run('Hi', { sessionId: 'app-spawn-error' }, writer, createRuntimeContext({
      isProviderInstalled: async () => false,
    })),
    /not installed/,
  );
  await tick();

  assert.equal(messages.filter((message) => message.kind === 'error').length, 1);
  assert.equal(messages.filter((message) => message.kind === 'complete').length, 1);
});

test('Antigravity forwards the reasoning AGY writes to the transcript before the tool call', { concurrency: false }, async () => {
  const brainDir = await mkdtemp(path.join(os.tmpdir(), 'agy-brain-'));
  const previousBrainDir = process.env.ANTIGRAVITY_BRAIN_DIR;
  process.env.ANTIGRAVITY_BRAIN_DIR = brainDir;
  const logsDir = path.join(brainDir, 'agy-think', '.system_generated', 'logs');
  try {
    const { child } = createAcpAgent({
      'session/prompt': async (_params, agent) => {
        // The planner row is in the transcript by the time its tool call starts.
        mkdirSync(logsDir, { recursive: true });
        appendFileSync(
          path.join(logsDir, 'transcript_full.jsonl'),
          `${JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', thinking: 'I should list the files.' })}\n`,
        );
        agent.update({ sessionUpdate: 'tool_call', toolCallId: 'call-ls', name: 'run_command', status: 'in_progress', rawInput: { CommandLine: 'ls' } });
        return { stopReason: 'end_turn' };
      },
    }, { sessionId: 'agy-think' });
    const runtime = createAntigravityRuntime({ accounts: null, spawnProcess: () => child as never });
    const { writer, messages } = createWriter();

    await runtime.run('List', { sessionId: 'app-think' }, writer, createRuntimeContext());

    const kinds = messages.map((message) => message.kind).filter((kind) => kind !== 'status');
    assert.deepEqual(kinds, ['session_created', 'thinking', 'tool_use', 'complete']);
    assert.equal(messages.find((message) => message.kind === 'thinking')?.content, 'I should list the files.');
  } finally {
    if (previousBrainDir === undefined) {
      delete process.env.ANTIGRAVITY_BRAIN_DIR;
    } else {
      process.env.ANTIGRAVITY_BRAIN_DIR = previousBrainDir;
    }
    await rm(brainDir, { recursive: true, force: true });
  }
});

test('Antigravity moves a turn that hits a usage limit to the next account, resuming the conversation there', async () => {
  const first = createAcpAgent({
    'session/prompt': () => {
      throw { code: -32000, message: '5-hour usage limit reached' };
    },
  }, { sessionId: 'agy-conv-quota' });
  const second = createAcpAgent({
    'session/prompt': async (_params, agent) => {
      agent.update(text('done on the second account'));
      return { stopReason: 'end_turn' };
    },
  });
  const envs: (string | undefined)[] = [];
  const exhausted: string[] = [];
  const accounts = [
    { account: { id: 'a', label: 'Work', home: '/h/a', enabled: true, createdAt: '' }, env: { HOME: '/h/a' } },
    { account: { id: 'b', label: 'Personal', home: '/h/b', enabled: true, createdAt: '' }, env: { HOME: '/h/b' } },
  ];
  const children = [first.child, second.child];
  const runtime = createAntigravityRuntime({
    spawnProcess: (_command, _args, options) => {
      envs.push(options.env.HOME);
      return children.shift() as never;
    },
    accounts: {
      resolveForTurn: async (_key, exclude = []) => {
        const next = accounts.find((entry) => !exclude.includes(entry.account.id));
        return next ? { ...next, switchedFrom: null } : null;
      },
      markExhausted: (id) => { exhausted.push(id); },
    },
  });
  const { writer, messages } = createWriter();

  await runtime.run('Hi', { sessionId: 'app-quota' }, writer, createRuntimeContext());

  assert.deepEqual(envs, ['/h/a', '/h/b']);
  assert.deepEqual(exhausted, ['a']);
  assert.equal(second.received.find((message) => message.method === 'session/load')?.params.sessionId, 'agy-conv-quota');
  assert.ok(messages.some((message) => message.kind === 'status' && /Work is out of quota, continuing on Personal/.test(String(message.text))));
  assert.equal(messages.some((message) => message.kind === 'error'), false);
  assert.equal(messages.find((message) => message.kind === 'complete')?.exitCode, 0);
  assert.deepEqual(messages.filter((message) => message.kind === 'stream_delta').map((message) => message.content), ['done on the second account']);
});

test('Antigravity keeps a usage-limit error when no other account is left', async () => {
  const { child } = createAcpAgent({
    'session/prompt': () => {
      throw { code: -32000, message: 'quota exhausted' };
    },
  });
  const only = { account: { id: 'a', label: 'Work', home: '/h/a', enabled: true, createdAt: '' }, env: { HOME: '/h/a' } };
  const runtime = createAntigravityRuntime({
    spawnProcess: () => child as never,
    accounts: {
      resolveForTurn: async (_key, exclude = []) => (exclude.includes('a') ? null : { ...only, switchedFrom: null }),
      markExhausted: () => {},
    },
  });
  const { writer, messages } = createWriter();

  await assert.rejects(runtime.run('Hi', { sessionId: 'app-quota-2' }, writer, createRuntimeContext()), /quota exhausted/);
  assert.equal(messages.find((message) => message.kind === 'complete')?.exitCode, 1);
});
