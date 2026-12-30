import assert from 'node:assert/strict';
import test from 'node:test';

import type { NormalizedMessage } from '@/shared/types.js';

import { findLastReply, readInlineImage, toFullMobileMessage, toMobileMessage } from '../mobile-transcript.js';

function msg(overrides: Partial<NormalizedMessage>): NormalizedMessage {
  return {
    id: 'm-1',
    sessionId: 'chat-1',
    timestamp: '2026-12-26T10:00:00.000Z',
    provider: 'claude',
    kind: 'text',
    ...overrides,
  };
}

type Slim = {
  content?: string;
  toolInput?: { command?: string };
  toolResult?: { content: string; truncated: boolean; contentLength: number; answers?: unknown };
  images?: Array<Record<string, unknown>>;
  subagentTools?: Array<Record<string, unknown>>;
};

test('tool output is previewed, and whole when asked for', () => {
  const message = msg({
    kind: 'tool_use',
    toolName: 'Bash',
    toolInput: { command: 'x'.repeat(9000) },
    toolResult: { content: 'y'.repeat(50_000), isError: false, toolUseResult: { stdout: 'y'.repeat(50_000) } },
  });
  const slim = toMobileMessage(message) as Slim;
  assert.equal(slim.toolResult?.truncated, true);
  assert.equal(slim.toolResult?.contentLength, 50_000);
  assert.ok(JSON.stringify(slim).length < 9000);

  const full = toFullMobileMessage(message) as Slim;
  assert.equal(full.toolResult?.truncated, false);
  assert.equal(full.toolResult?.content.length, 50_000);
  assert.equal(full.toolInput?.command?.length, 9000);
});

test('a reply is never cut', () => {
  const content = 'a long answer '.repeat(1000);
  assert.equal((toMobileMessage(msg({ role: 'assistant', content })) as Slim).content, content);
});

test('photos leave the page and are read one by one', () => {
  const bytes = Buffer.from('not really a jpeg');
  const message = msg({
    role: 'user',
    content: 'What is this?',
    images: [{ data: `data:image/jpeg;base64,${bytes.toString('base64')}` }, { path: '/assets/a.png', name: 'a.png' }],
  });
  const slim = toMobileMessage(message) as Slim;
  assert.deepEqual(slim.images?.[0], { index: 0, mimeType: 'image/jpeg', inline: true });
  assert.equal(slim.images?.[1].path, '/assets/a.png');
  assert.deepEqual(readInlineImage(message, 0), { mimeType: 'image/jpeg', body: bytes });
  assert.equal(readInlineImage(message, 1), null);
  assert.equal(readInlineImage(message, 7), null);
});

test('content blocks read as text, and an image inside them as a mark', () => {
  const content = JSON.stringify([{ type: 'text', text: 'Screenshot taken' }, { type: 'image', source: { data: 'A'.repeat(5000) } }]);
  const slim = toMobileMessage(msg({ kind: 'tool_use', toolName: 'shot', toolResult: { content } })) as Slim;
  assert.equal(slim.toolResult?.content, 'Screenshot taken\n[image]');
  const rows = JSON.stringify([{ id: 1, type: 'row' }]);
  assert.equal((toMobileMessage(msg({ kind: 'tool_use', toolResult: { content: rows } })) as Slim).toolResult?.content, rows);
});

test('an answered question keeps its answers, and a subagent keeps its last steps', () => {
  const question = toMobileMessage(msg({
    kind: 'tool_use',
    toolName: 'AskUserQuestion',
    toolResult: { content: 'ok', toolUseResult: { answers: { 'Which one?': 'The blue one' } } },
  })) as Slim;
  assert.deepEqual(question.toolResult?.answers, { 'Which one?': 'The blue one' });

  const agent = toMobileMessage(msg({
    kind: 'tool_use',
    toolName: 'Agent',
    subagentTools: Array.from({ length: 200 }, (_, index) => ({
      kind: 'tool' as const, toolName: `T${index}`, toolInput: { prompt: 'z'.repeat(2000) }, toolResult: { content: 'big', isError: false },
    })),
  })) as Slim;
  assert.equal(agent.subagentTools?.length, 60);
  assert.equal(agent.subagentTools?.at(-1)?.toolName, 'T199');
  assert.equal(agent.subagentTools?.at(-1)?.isDone, true);
  assert.ok(JSON.stringify(agent).length < 60_000);
});

test('the last reply skips subagents, and an unanswered message has none', () => {
  assert.equal(findLastReply([
    msg({ role: 'user', content: 'Hi' }),
    msg({ role: 'assistant', content: 'Hello' }),
    msg({ role: 'assistant', content: 'inner', parentToolUseId: 'call-1' }),
    msg({ kind: 'tool_use', toolName: 'Bash' }),
  ]), 'Hello');
  assert.equal(findLastReply([msg({ role: 'assistant', content: 'Old' }), msg({ role: 'user', content: 'New question' })]), null);
});
