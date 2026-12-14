import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createAntigravityAccountsService,
  isAntigravityUsageLimit,
  parseAntigravityUsage,
} from '@/modules/providers/list/antigravity/accounts/antigravity-accounts.service.js';

async function harness(options: { platform?: NodeJS.Platform; usage?: (home: string | undefined) => { exitCode: number; stdout: string; stderr: string } } = {}) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'agy-accounts-'));
  const home = path.join(base, 'home');
  const root = path.join(home, '.cloudcli', 'antigravity-accounts');
  await mkdir(path.join(home, '.ssh'), { recursive: true });
  await writeFile(path.join(home, '.gitconfig'), '[user]\n');
  await mkdir(path.join(home, '.gemini', 'config', 'plugins', 'hemilake'), { recursive: true });
  await mkdir(path.join(home, '.gemini', 'antigravity-cli', 'brain'), { recursive: true });
  await writeFile(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), '{}');
  await writeFile(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'owner-token');
  await writeFile(path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db-wal'), '');
  let now = 1_000_000;
  const usageCalls: (string | undefined)[] = [];
  const service = createAntigravityAccountsService({
    homeDirectory: () => home,
    root: () => root,
    platform: () => options.platform ?? 'linux',
    environment: () => ({}),
    now: () => now,
    runAgy: async (_args, env) => {
      usageCalls.push(env.HOME);
      return options.usage?.(env.HOME) ?? { exitCode: 0, stdout: 'All Models\tGemini 4 Neon (Medium)\t100%\t1970-01-01T00:00:00Z\n', stderr: '' };
    },
  });
  return {
    service,
    home,
    root,
    usageCalls,
    advance: (ms: number) => { now += ms; },
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}

test('parseAntigravityUsage reads the lowest remaining quota and the soonest reset', () => {
  const parsed = parseAntigravityUsage([
    'All Models\tGemini 4 Neon (Medium)\t100%\t1970-01-01T00:00:00Z',
    'All Models\tGemini 4 Carbon (High)\t35%\t2026-12-07T12:00:00Z',
    'All Models\tGemini 3.8 Flash (Low)\t80%\t2026-12-07T10:00:00Z',
  ].join('\n'));
  assert.equal(parsed.remainingPercent, 35);
  assert.equal(parsed.resetsAt, Date.parse('2026-12-07T10:00:00Z'));
  assert.deepEqual(parseAntigravityUsage('Fetching...\n'), { remainingPercent: null, resetsAt: null });
});

test('usage-limit errors are recognised', () => {
  assert.equal(isAntigravityUsageLimit('5-hour usage limit reached'), true);
  assert.equal(isAntigravityUsageLimit('RESOURCE_EXHAUSTED: quota exceeded'), true);
  assert.equal(isAntigravityUsageLimit('Organization prepaid AI credits are empty'), true);
  assert.equal(isAntigravityUsageLimit('permission denied'), false);
  assert.equal(isAntigravityUsageLimit(undefined), false);
});

test('without a registry there is only the default account, on the real HOME and environment', async () => {
  const { service, home, cleanup } = await harness();
  try {
    const view = await service.list();
    assert.deepEqual(view.accounts.map((account) => [account.id, account.isPrimary, account.isDefault]), [['default', true, true]]);
    const turn = await service.resolveForTurn('chat-1');
    assert.equal(turn?.account.id, 'default');
    assert.equal(turn?.account.home, home);
    assert.equal(turn?.env.DBUS_SESSION_BUS_ADDRESS, process.env.DBUS_SESSION_BUS_ADDRESS);
  } finally {
    await cleanup();
  }
});

test('an extra account gets its own HOME: shared config and conversations, its own sign-in, no D-Bus', async () => {
  const { service, home, root, cleanup } = await harness();
  try {
    const { account, loginCommand } = await service.create('Personal Gmail');
    assert.equal(account.id, 'personal-gmail');
    const accountHome = path.join(root, 'personal-gmail');
    assert.equal(account.home, accountHome);
    assert.equal(loginCommand, `env HOME='${accountHome}' DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent agy`);

    assert.equal(await readlink(path.join(accountHome, '.ssh')), path.join(home, '.ssh'));
    assert.equal(await readlink(path.join(accountHome, '.gitconfig')), path.join(home, '.gitconfig'));
    assert.equal(await readlink(path.join(accountHome, '.gemini', 'config')), path.join(home, '.gemini', 'config'));
    assert.equal(await readlink(path.join(accountHome, '.gemini', 'antigravity-cli', 'brain')), path.join(home, '.gemini', 'antigravity-cli', 'brain'));
    assert.equal(await readlink(path.join(accountHome, '.gemini', 'antigravity-cli', 'settings.json')), path.join(home, '.gemini', 'antigravity-cli', 'settings.json'));
    // The owner's sign-in, SQLite side files and Studio's own folder are not shared.
    await assert.rejects(lstat(path.join(accountHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')));
    await assert.rejects(lstat(path.join(accountHome, '.gemini', 'antigravity-cli', 'conversation_summaries.db-wal')));
    await assert.rejects(lstat(path.join(accountHome, '.cloudcli')));
    assert.equal((await lstat(path.join(accountHome, '.gemini', 'antigravity-cli'))).isDirectory(), true);

    const second = await service.create('Personal Gmail');
    assert.equal(second.account.id, 'personal-gmail-2');
  } finally {
    await cleanup();
  }
});

test('turns stay on a chat\'s account, start on the primary, and skip an account that ran out', async () => {
  const { service, cleanup, advance } = await harness();
  try {
    await service.create('Work');
    await service.updateSettings({ primaryAccountId: 'work' });
    const first = await service.resolveForTurn('chat-1');
    assert.equal(first?.account.id, 'work');
    assert.equal(first?.env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/nonexistent');
    assert.match(String(first?.env.HOME), /antigravity-accounts\/work$/);

    service.markExhausted('work');
    const moved = await service.resolveForTurn('chat-1');
    assert.equal(moved?.account.id, 'default');
    assert.equal(moved?.switchedFrom, 'work');
    // The chat stays where it moved, even once the primary is back.
    advance(2 * 60 * 60 * 1000);
    assert.equal((await service.resolveForTurn('chat-1'))?.account.id, 'default');
    assert.equal((await service.resolveForTurn('chat-2'))?.account.id, 'work');
    assert.equal(await service.resolveForTurn('chat-3', ['work', 'default']), null);
  } finally {
    await cleanup();
  }
});

test('background runs try the primary first, skip disabled accounts and leave ones that ran out for last', async () => {
  const { service, cleanup, home } = await harness();
  try {
    await service.create('Work');
    await service.create('Spare');
    await service.updateSettings({ primaryAccountId: 'spare' });
    const order = async () => (await service.accountsForBackgroundRun()).map((account) => account.id);
    assert.deepEqual(await order(), ['spare', 'default', 'work']);

    const [spare, fallback] = await service.accountsForBackgroundRun();
    assert.deepEqual(spare.env, { HOME: path.join(home, '.cloudcli', 'antigravity-accounts', 'spare'), DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' });
    // The account's HOME is laid out before agy runs in it.
    assert.ok((await lstat(path.join(spare.env.HOME, '.ssh'))).isSymbolicLink());
    // The default account runs with the inherited environment.
    assert.deepEqual(fallback.env, {});

    service.markExhausted('spare');
    await service.update('default', { enabled: false });
    assert.deepEqual(await order(), ['work', 'spare']);
  } finally {
    await cleanup();
  }
});

test('disabled accounts are never picked, and the last one cannot be turned off', async () => {
  const { service, cleanup } = await harness();
  try {
    await service.create('Work');
    await service.update('default', { enabled: false });
    assert.equal((await service.resolveForTurn('chat-1'))?.account.id, 'work');
    await assert.rejects(service.update('work', { enabled: false }), /At least one account/);
  } finally {
    await cleanup();
  }
});

test('removing an account deletes its folder only, never what its links point to', async () => {
  const { service, home, root, cleanup } = await harness();
  try {
    await service.create('Work');
    await service.updateSettings({ primaryAccountId: 'work' });
    await service.remove('work');
    await assert.rejects(lstat(path.join(root, 'work')));
    assert.equal(await readFile(path.join(home, '.gitconfig'), 'utf8'), '[user]\n');
    assert.equal(await readFile(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'utf8'), 'owner-token');
    assert.equal((await service.list()).primaryAccountId, 'default');
    await assert.rejects(service.remove('default'), /default account/);
  } finally {
    await cleanup();
  }
});

test('the account list reads each account\'s usage with its own HOME', async () => {
  const { service, root, usageCalls, cleanup } = await harness({
    usage: (home) => (home?.endsWith('/work')
      ? { exitCode: 1, stdout: '', stderr: 'You are not logged into Antigravity.' }
      : { exitCode: 0, stdout: 'All Models\tGemini 4 Neon (Medium)\t40%\t2026-12-07T12:00:00Z\n', stderr: '' }),
  });
  try {
    await service.create('Work');
    const view = await service.list({ refresh: true });
    assert.ok(usageCalls.includes(path.join(root, 'work')));
    const byId = Object.fromEntries(view.accounts.map((account) => [account.id, account.usage]));
    assert.equal(byId.default?.remainingPercent, 40);
    assert.equal(byId.default?.signedIn, true);
    assert.equal(byId.work?.signedIn, false);
    assert.equal(byId.work?.error, 'Not signed in');
  } finally {
    await cleanup();
  }
});

test('on macOS extra accounts are refused: the Keychain would share one sign-in', async () => {
  const { service, cleanup } = await harness({ platform: 'darwin' });
  try {
    assert.equal((await service.list()).canAddAccounts, false);
    await assert.rejects(service.create('Work'), /Keychain/);
  } finally {
    await cleanup();
  }
});
