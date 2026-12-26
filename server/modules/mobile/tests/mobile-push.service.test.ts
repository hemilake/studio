import assert from 'node:assert/strict';
import test from 'node:test';

import type { MobileDeviceRow } from '@/modules/database/index.js';
import type { ChatRunSnapshot } from '@/modules/websocket/index.js';
import type { NormalizedMessage } from '@/shared/types.js';

import type { ApnsNotification, ApnsResult } from '../apns.client.js';
import { createMobilePushService, toPreview } from '../mobile-push.service.js';

const START = Date.parse('2026-12-26T10:00:00.000Z');

function device(overrides: Partial<MobileDeviceRow> = {}): MobileDeviceRow {
  return {
    id: 'device-1', user_id: 1, name: 'iPhone', model: null, app_version: null,
    push_token: 'aa11', push_environment: 'production', push_previews: 1, push_all_chats: 0,
    created_at: '', last_seen_at: '', revoked_at: null, ...overrides,
  };
}

function createHarness(options: { devices?: MobileDeviceRow[]; result?: ApnsResult; events?: Partial<Record<'actionRequired' | 'stop' | 'error', boolean>> } = {}) {
  const sent: ApnsNotification[] = [];
  const forgotten: string[] = [];
  let clock = START;
  const service = createMobilePushService({
    getApns: () => ({ send: async (notification) => { sent.push(notification); return options.result ?? { status: 'sent', reason: null }; } }),
    devices: {
      listWithPush: () => options.devices ?? [device()],
      forgetPushToken: (token) => { forgotten.push(token); },
    },
    getEnabledEvents: () => ({ actionRequired: true, stop: true, error: true, ...options.events }),
    now: () => clock,
  });
  const events: NormalizedMessage[] = [];
  const run: ChatRunSnapshot = { appSessionId: 'chat-1', provider: 'claude', startedAt: START, userId: 1, events };
  const emit = (event: Partial<NormalizedMessage>, input: { isPrivate?: boolean; isPhoneTurn?: boolean } = {}) => {
    const full: NormalizedMessage = { id: `e-${events.length}`, sessionId: 'chat-1', timestamp: '', provider: 'claude', kind: 'text', ...event };
    events.push(full);
    service.handleRunEvent({
      userId: 1,
      chat: { id: 'chat-1', title: 'Trip to Soria', isPrivate: input.isPrivate ?? false },
      run,
      event: full,
      isPhoneTurn: input.isPhoneTurn ?? true,
    });
  };
  return { service, sent, forgotten, emit, advance: (ms: number) => { clock += ms; } };
}

type Aps = { alert: Record<string, string>; category: string; event?: string; 'content-state'?: Record<string, unknown> };
const aps = (notification: ApnsNotification): Aps => notification.payload.aps as Aps;

test('a finished reply arrives with its words, without Markdown', () => {
  const { emit, sent } = createHarness();
  emit({ role: 'assistant', content: '## Plan\n\nLeave at **nine**, see [the map](https://x.y).' });
  emit({ kind: 'complete', success: true, exitCode: 0 });
  assert.equal(sent.length, 1);
  assert.deepEqual(aps(sent[0]).alert, { title: 'Trip to Soria', body: 'Plan Leave at nine, see the map.' });
  assert.equal(sent[0].payload.chatId, 'chat-1');
});

test('a reply that came in pieces is joined, and beats what was said before a tool', () => {
  const { emit, sent } = createHarness();
  emit({ role: 'assistant', content: 'Let me look.' });
  emit({ kind: 'tool_use', toolName: 'Bash' });
  emit({ kind: 'stream_delta', content: 'It is ' });
  emit({ kind: 'stream_delta', content: 'ready.' });
  emit({ kind: 'stream_end' });
  emit({ kind: 'complete', success: true, exitCode: 0 });
  assert.equal(aps(sent[0]).alert.body, 'It is ready.');
});

test('a private chat gives nothing away', () => {
  const { emit, sent } = createHarness();
  emit({ kind: 'permission_request', requestId: 'r-1', toolName: 'Bash', input: { command: 'cat diary.txt' } }, { isPrivate: true });
  emit({ role: 'assistant', content: 'Something secret' }, { isPrivate: true });
  emit({ kind: 'complete', success: true, exitCode: 0 }, { isPrivate: true });
  assert.equal(sent.length, 2);
  const text = JSON.stringify(sent.map((notification) => notification.payload));
  assert.doesNotMatch(text, /secret|Soria|diary|Bash/);
  assert.deepEqual(aps(sent[1]).alert, { 'title-loc-key': 'push.title.private', 'loc-key': 'push.done' });
});

test('a turn started in the browser only reaches phones that asked for every chat', () => {
  const { emit, sent } = createHarness({ devices: [device(), device({ id: 'device-2', push_token: 'bb22', push_all_chats: 1 })] });
  emit({ kind: 'complete', success: true, exitCode: 0 }, { isPhoneTurn: false });
  assert.deepEqual(sent.map((notification) => notification.token), ['bb22']);
});

test('a question reaches every phone, whoever started the turn', () => {
  const { emit, sent } = createHarness();
  emit({
    kind: 'permission_request', requestId: 'r-1', toolName: 'AskUserQuestion',
    input: { questions: [{ question: 'Train or car?' }] },
  }, { isPhoneTurn: false });
  assert.equal(aps(sent[0]).category, 'chat.question');
  assert.equal(aps(sent[0]).alert.body, 'Train or car?');
  assert.equal(sent[0].payload.requestId, 'r-1');
});

test('stopping a run is silent, and so is what the user turned off', () => {
  const stopped = createHarness();
  stopped.emit({ kind: 'complete', aborted: true, success: false, exitCode: 0 });
  assert.equal(stopped.sent.length, 0);

  const muted = createHarness({ events: { stop: false } });
  muted.emit({ kind: 'complete', success: true, exitCode: 0 });
  assert.equal(muted.sent.length, 0);
  muted.emit({ kind: 'complete', success: false, exitCode: 1 });
  assert.equal(aps(muted.sent[0]).alert['loc-key'], 'push.error');
});

test('previews can be hidden per device, and a dead token is forgotten', async () => {
  const { emit, sent, forgotten } = createHarness({
    devices: [device({ push_previews: 0 })],
    result: { status: 'dead-token', reason: 'Unregistered' },
  });
  emit({ role: 'assistant', content: 'Private to this phone' });
  emit({ kind: 'complete', success: true, exitCode: 0 });
  assert.deepEqual(aps(sent[0]).alert, { title: 'Trip to Soria', 'loc-key': 'push.done' });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(forgotten, ['aa11']);
});

test('the lock screen follows a run at the pace Apple allows, and hears at once when it waits or ends', () => {
  const { service, emit, sent, advance } = createHarness({ devices: [] });
  service.registerActivity({ chatId: 'chat-1', deviceId: 'device-1', token: 'old', environment: 'sandbox' });
  service.registerActivity({ chatId: 'chat-1', deviceId: 'device-1', token: 'cc33', environment: 'sandbox' });
  emit({ kind: 'tool_use', toolName: 'Bash' });
  emit({ kind: 'tool_use', toolName: 'Read' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, 'cc33');
  advance(9_000);
  emit({ kind: 'tool_use', toolName: 'mcp__plugin_hemilake_hemilake__recall' });
  assert.deepEqual(aps(sent[1])['content-state'], {
    status: 'working', step: 'lake', stepCount: 3, startedAt: START / 1000, endedAt: null,
  });
  emit({ kind: 'permission_request', requestId: 'r', toolName: 'Bash' });
  assert.equal(aps(sent[2])['content-state']?.status, 'waiting');
  emit({ kind: 'complete', success: true, exitCode: 0 });
  assert.equal(aps(sent[3]).event, 'end');
  emit({ kind: 'tool_use', toolName: 'Bash' });
  assert.equal(sent.length, 4);
});

test('without an Apple key nothing is attempted', () => {
  const service = createMobilePushService({
    getApns: () => null,
    devices: { listWithPush: () => { throw new Error('unused'); }, forgetPushToken: () => {} },
    getEnabledEvents: () => ({ actionRequired: true, stop: true, error: true }),
    now: () => START,
  });
  assert.equal(service.isEnabled(), false);
});

test('previews keep words and drop code, tables and links', () => {
  assert.equal(toPreview('Run this:\n```sh\nrm -rf /\n```\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |'), 'Run this: one two a b 1 2');
  assert.equal(toPreview('x '.repeat(400)).length <= 240, true);
});
