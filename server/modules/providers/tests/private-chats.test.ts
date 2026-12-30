import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  buildPrivateClaudeEnv,
  isClaudePrivateModel,
  resolveClaudePrivateProfile,
} from '@/modules/providers/list/claude/claude-private-profile.service.js';
import { mapCliOptionsToSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { codexPrivateOverrides } from '@/modules/providers/list/codex/codex-private-mode.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'private-chats-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('an ordinary turn has no private profile', async () => {
  await withDirectory(async (dir) => {
    assert.equal(await resolveClaudePrivateProfile({ model: 'opus' }, { CLAUDE_CONFIG_DIR: dir }), null);
  });
});

test('the private profile keeps the owner settings and drops what reaches the lake', async () => {
  await withDirectory(async (dir) => {
    const guard = { type: 'command', command: 'guard.py' };
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({
      env: { HEMILAKE_TOKEN: 't', HEMISPHERE_URL: 'u', ANTHROPIC_AUTH_TOKEN: 'gateway' },
      enabledPlugins: { 'hemilake@hemilake': true },
      cleanupPeriodDays: 10,
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [guard, { type: 'command', command: '~/.hemilake/hook.py' }] }],
        Stop: [{ hooks: [{ type: 'mcp_tool', server: 'plugin:hemilake:hemilake' }] }],
      },
    }));
    const profile = await resolveClaudePrivateProfile({ privateMode: true }, { CLAUDE_CONFIG_DIR: dir });
    assert.equal(profile?.configDir, path.join(dir, 'private'));
    const settingsPath = path.join(dir, 'private', 'settings.json');
    assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), {
      cleanupPeriodDays: 10,
      env: { ANTHROPIC_AUTH_TOKEN: 'gateway' },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [guard] }] },
    });
    assert.equal((await stat(settingsPath)).mode & 0o777, 0o600);
  });
});

test('settings that cannot be read stop the turn', async () => {
  await withDirectory(async (dir) => {
    await writeFile(path.join(dir, 'settings.json'), '{ broken');
    await assert.rejects(resolveClaudePrivateProfile({ privateMode: true }, { CLAUDE_CONFIG_DIR: dir }));
  });
});

test('a started conversation keeps its side', async () => {
  await withDirectory(async (dir) => {
    const env = { CLAUDE_CONFIG_DIR: dir };
    await mkdir(path.join(dir, 'private', 'projects', '-w'), { recursive: true });
    await writeFile(path.join(dir, 'private', 'projects', '-w', 'secret.jsonl'), '{}\n');
    assert.ok(await resolveClaudePrivateProfile({ model: 'opus', providerSessionId: 'secret' }, env));
    assert.equal(await resolveClaudePrivateProfile({ model: 'opus', providerSessionId: 'recorded' }, env), null);
    await assert.rejects(
      resolveClaudePrivateProfile({ privateMode: true, providerSessionId: 'recorded' }, env),
      /did not start in private mode/,
    );
  });
});

test('the sign-in stays on the main profile', () => {
  const profile = { configDir: '/p', baseUrl: null };
  assert.equal(buildPrivateClaudeEnv({}, profile, 'opus').CLAUDE_SECURESTORAGE_CONFIG_DIR, '');
  const env = buildPrivateClaudeEnv({ CLAUDE_CONFIG_DIR: '/owner', HEMILAKE_TOKEN: 't', ANTHROPIC_API_KEY: 'k' }, profile, 'opus');
  assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, '/owner');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/p');
  assert.equal(env.ANTHROPIC_API_KEY, 'k');
  assert.equal(env.HEMILAKE_TOKEN, undefined);
});

test('a private turn reads no project settings, and a private model uses only its server', () => {
  assert.deepEqual(mapCliOptionsToSDK({ model: 'opus' }).settingSources, ['project', 'user', 'local']);
  const sdk = mapCliOptionsToSDK({ model: 'local-model', privateProfile: { configDir: '/p', baseUrl: 'http://127.0.0.1:1' } });
  assert.deepEqual(sdk.settingSources, ['user']);
  for (const variables of [sdk.env, sdk.settings.env]) {
    assert.equal(variables.ANTHROPIC_BASE_URL, 'http://127.0.0.1:1');
    assert.equal(variables.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'local-model');
  }
});

test('only listed models are always private', () => {
  const env = { CLOUDCLI_CLAUDE_PRIVATE_MODELS: 'local-model, other' };
  assert.equal(isClaudePrivateModel('local-model[1m]', env), true);
  assert.equal(isClaudePrivateModel('opus', env), false);
  assert.equal(isClaudePrivateModel('', {}), false);
});

test('Codex runs without hooks, plugins or configured MCP servers', async () => {
  await withDirectory(async (dir) => {
    await mkdir(path.join(dir, 'project', '.codex'), { recursive: true });
    await writeFile(path.join(dir, 'config.toml'), '[mcp_servers.hemilake]\ncommand = "x"\n[mcp_servers."a.b"]\ncommand = "y"\n');
    await writeFile(path.join(dir, 'project', '.codex', 'config.toml'), '[mcp_servers.local]\ncommand = "z"\n');
    assert.deepEqual(await codexPrivateOverrides(dir, path.join(dir, 'project')), [
      'features.hooks=false',
      'features.plugins=false',
      'features.memories=false',
      'mcp_servers.hemilake.enabled=false',
      'mcp_servers."a.b".enabled=false',
      'mcp_servers.local.enabled=false',
    ]);
  });
});

test('a private session is stored as such, cannot be forked, and needs a provider that supports it', async () => {
  await withDirectory(async (dir) => {
    const previous = process.env.DATABASE_PATH;
    closeConnection();
    process.env.DATABASE_PATH = path.join(dir, 'auth.db');
    try {
      await initializeDatabase();
      const { sessionId } = sessionsService.createAppSession('claude', dir, 'hello', true);
      assert.equal(sessionsDb.getSessionById(sessionId)?.is_private, 1);
      // The indexer finding the transcript must not clear it.
      sessionsDb.assignProviderSessionId(sessionId, 'native');
      sessionsDb.createSession('native', 'claude', dir, 'hello', undefined, undefined, path.join(dir, 'native.jsonl'));
      assert.equal(sessionsService.getSessionDetailsById(sessionId).isPrivate, true);
      await assert.rejects(sessionsService.forkSessionById(sessionId), /cannot be forked/);
      const ordinary = sessionsService.createAppSession('claude', dir, 'hello');
      assert.equal(sessionsService.getSessionDetailsById(ordinary.sessionId).isPrivate, false);
      assert.throws(() => sessionsService.createAppSession('antigravity', dir, 'hello', true), /not available/);
    } finally {
      closeConnection();
      if (previous === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = previous;
    }
  });
});
