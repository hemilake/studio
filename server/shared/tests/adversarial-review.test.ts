import assert from 'node:assert/strict';
import test from 'node:test';

import {
  adversaryClis,
  appendAdversarialReviewTag,
  normalizeAdversaries,
  parseAdversarialReviewTag,
} from '@/shared/adversarial-review.js';
import { appendFilesInputTag, parseFilesInputTag } from '@/shared/image-attachments.js';

test('normalizeAdversaries keeps known ids once, in catalog order', () => {
  assert.deepEqual(normalizeAdversaries(['codex', 'rm -rf', 'antigravity', 'codex', 3]), ['antigravity', 'codex']);
  assert.deepEqual(normalizeAdversaries('antigravity'), []);
  assert.deepEqual(normalizeAdversaries(undefined), []);
});

test('appendAdversarialReviewTag leaves the prompt alone without valid adversaries', () => {
  assert.equal(appendAdversarialReviewTag('hola', [], '/tmp/p'), 'hola');
  assert.equal(appendAdversarialReviewTag('hola', ['nope'], '/tmp/p'), 'hola');
});

test('appendAdversarialReviewTag names only the chosen adversaries with read-only commands', () => {
  const prompt = appendAdversarialReviewTag('Review the plan', ['antigravity'], "/home/u/it's here");
  assert.ok(prompt.startsWith('Review the plan\n\n<adversarial_review adversaries="antigravity">'));
  assert.match(prompt, /agy -p .* --model gemini-4-hydrogen-high --mode plan /);
  assert.doesNotMatch(prompt, /codex exec/);
  // The project path is shell-quoted, single quote included.
  assert.ok(prompt.includes(`cd '/home/u/it'\\''s here' && agy`));

  const both = appendAdversarialReviewTag('x', ['codex', 'antigravity'], '/p');
  assert.match(both, /adversaries="antigravity,codex"/);
  assert.match(both, /codex exec -C '\/p' -s read-only -m gpt-6\.3-astra /);
  // Each run leaves an exit-code marker the agent waits on.
  assert.match(both, /2>&1\) \); echo \$\? > <dir>\/codex\.done/);
  assert.match(both, /antigravity\.done, codex\.done/);
});

test('Gemini 4 Argon runs in Claude Code restricted to Read and Bash, without settings files or MCP servers', () => {
  const prompt = appendAdversarialReviewTag('x', ['gemini4', 'codex'], '/p');
  assert.match(prompt, /adversaries="codex,gemini4"/);
  assert.match(prompt, /cd '\/p' && claude -p --model 'gemini-4-argon\[1m\]' /);
  assert.match(prompt, /--bare --restricted --tools Read Bash /);
  assert.match(prompt, /--permission-mode dontAsk /);
  assert.match(prompt, /--strict-mcp-config --mcp-config '\{"mcpServers":\{\}\}' /);
  assert.match(prompt, /< <dir>\/brief\.md > <dir>\/gemini4\.md 2> <dir>\/gemini4\.err\) \); echo \$\? > <dir>\/gemini4\.done/);
});

test('parseAdversarialReviewTag restores the typed text and the adversaries', () => {
  const sent = appendAdversarialReviewTag('¿Qué opináis?', ['antigravity', 'codex'], '/p');
  assert.deepEqual(parseAdversarialReviewTag(sent), { text: '¿Qué opináis?', adversaries: ['antigravity', 'codex'] });
  assert.deepEqual(parseAdversarialReviewTag('plain'), { text: 'plain', adversaries: [] });
});

test('the block survives the files tag the Claude runtime appends after it', () => {
  const sent = appendFilesInputTag(
    appendAdversarialReviewTag('Look at this', ['codex'], '/p'),
    [{ path: '/home/u/.cloudcli/assets/a.pdf', name: 'a.pdf' }],
  );
  const files = parseFilesInputTag(sent);
  assert.equal(files.attachments.length, 1);
  assert.deepEqual(parseAdversarialReviewTag(files.text), { text: 'Look at this', adversaries: ['codex'] });
});

test('only the last block is stripped, so typed text that quotes one stays', () => {
  const typed = 'Explain <adversarial_review adversaries="codex">this</adversarial_review> please';
  const parsed = parseAdversarialReviewTag(appendAdversarialReviewTag(typed, ['antigravity'], '/p'));
  assert.equal(parsed.text, typed);
  assert.deepEqual(parsed.adversaries, ['antigravity']);
});

test('every Gemini 4 and GPT model runs on its own output files', () => {
  const prompt = appendAdversarialReviewTag('x', ['codex-sol', 'antigravity-carbon', 'antigravity-neon', 'codex'], '/p');
  assert.match(prompt, /adversaries="antigravity-neon,antigravity-carbon,codex,codex-sol"/);
  assert.match(prompt, /--model gemini-4-neon-high .*> <dir>\/antigravity-neon\.md 2>> <dir>\/antigravity-neon\.err/);
  assert.match(prompt, /--model gemini-4-carbon-high .*> <dir>\/antigravity-carbon\.md/);
  assert.match(prompt, /-m gpt-6\.2-sol .*-o <dir>\/codex-sol\.md /);
  assert.match(prompt, /antigravity-neon\.done, antigravity-carbon\.done, codex\.done, codex-sol\.done/);
  // Without accounts there is one attempt each and nothing to fall through.
  assert.doesNotMatch(prompt, / \|\| /);
  assert.doesNotMatch(prompt, /env HOME=/);
});

test('each CLI falls through its accounts in order, with their variables quoted', () => {
  const prompt = appendAdversarialReviewTag('x', ['antigravity', 'codex', 'gemini4'], '/p', {
    antigravity: [
      { HOME: "/home/u/.cloudcli/antigravity-accounts/it's", DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' },
      {},
    ],
    codex: [{ CODEX_HOME: '/home/u/.codex' }, { CODEX_HOME: '/home/u/.cloudcli/codex-accounts/acct-1', 'BAD;NAME': 'x' }],
  });
  const line = (label: string) => prompt.split('\n').find((entry) => entry.includes(`- ${label}:`)) ?? '';

  const agy = line('Gemini 4 Hydrogen (Antigravity)');
  assert.equal(agy.split(' || ').length, 2);
  assert.ok(agy.includes(`cd '/p' && env HOME='/home/u/.cloudcli/antigravity-accounts/it'\\''s' DBUS_SESSION_BUS_ADDRESS='unix:path=/nonexistent' agy -p`));
  // The default account runs agy with the inherited environment.
  assert.ok(agy.includes(`|| (cd '/p' && agy -p`));
  assert.match(agy, /\) \); echo \$\? > <dir>\/antigravity\.done$/);
  // Never `((`, which bash reads as arithmetic.
  assert.doesNotMatch(prompt, /\(\(/);

  const codex = line('GPT-6.3 Astra (Codex)');
  assert.ok(codex.includes(`(env CODEX_HOME='/home/u/.codex' codex exec`));
  assert.ok(codex.includes(`|| (env CODEX_HOME='/home/u/.cloudcli/codex-accounts/acct-1' codex exec`));
  assert.doesNotMatch(codex, /BAD;NAME/);

  // Claude Code has no accounts here.
  assert.doesNotMatch(line('Gemini 4 Argon (Claude Code)'), / \|\| |env /);
  assert.match(prompt, /next one only runs when the one before fails/);
});

test('adversaryClis names only the account-backed CLIs in use', () => {
  assert.deepEqual(adversaryClis(['gemini4']), []);
  assert.deepEqual(adversaryClis(['codex-sol', 'antigravity-neon', 'codex']), ['antigravity', 'codex']);
});
