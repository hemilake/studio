import { randomUUID } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AppError, getClaudeConfigDirectory, readObjectRecord } from '@/shared/utils.js';

/**
 * Fork (private chats): conversations that stay out of the owner's Hemilake.
 * They run with a Claude Code profile of their own, so no plugin, lake hook or
 * MCP server of the main profile loads, and the transcript is written where
 * nothing that reads `~/.claude/projects` finds it. See docs/fork/private-chats.md.
 */
export type ClaudePrivateProfile = {
  configDir: string;
  /** Server that answers instead of the usual one; only for models listed as private. */
  baseUrl: string | null;
};

type Environment = NodeJS.ProcessEnv;

const LAKE = /hemilake|hemisphere/i;
const LAKE_VARIABLE = /^(HEMILAKE|HEMISPHERE)_/;

const baseModelId = (model: string | null | undefined): string =>
  (model ?? '').trim().replace(/\[1m\]$/i, '').toLowerCase();

/** Models this instance always runs privately, whatever the chat was started as. */
export function isClaudePrivateModel(
  model: string | null | undefined,
  environment: Environment = process.env,
): boolean {
  const wanted = baseModelId(model);
  return Boolean(wanted)
    && (environment.CLOUDCLI_CLAUDE_PRIVATE_MODELS ?? '').split(',').map(baseModelId).includes(wanted);
}

/** Inside the owner's Claude directory by default, so it persists wherever that does. */
export function getClaudePrivateConfigDir(environment: Environment = process.env): string {
  const configured = environment.CLOUDCLI_CLAUDE_PRIVATE_CONFIG_DIR?.trim();
  return configured
    ? path.resolve(configured)
    : path.join(getClaudeConfigDirectory(undefined, environment), 'private');
}

export function isInClaudePrivateProfile(filePath: string, environment: Environment = process.env): boolean {
  const relative = path.relative(getClaudePrivateConfigDir(environment), path.resolve(filePath));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function hasPrivateTranscript(configDir: string, providerSessionId: string): Promise<boolean> {
  const projectsDir = path.join(configDir, 'projects');
  const directories = await readdir(projectsDir).catch(() => [] as string[]);
  for (const directory of directories) {
    try {
      await access(path.join(projectsDir, directory, `${providerSessionId}.jsonl`));
      return true;
    } catch {
      // Not in this project; keep looking.
    }
  }
  return false;
}

/**
 * The owner's Claude Code settings without anything that reaches the lake.
 * Keeps what a turn needs to sign in and behave (gateway variables, key
 * helper, permissions, the owner's own hooks) and drops plugins and whatever
 * names the lake. Settings that exist but cannot be read stop the turn: a
 * guard hook silently lost is worse than an error.
 */
export function withoutLake(settings: Record<string, unknown>): Record<string, unknown> {
  const { enabledPlugins: _plugins, extraKnownMarketplaces: _marketplaces, hooks, env, ...rest } = settings;
  const result: Record<string, unknown> = { ...rest };

  const variables = Object.entries(readObjectRecord(env) ?? {})
    .filter(([name]) => !LAKE_VARIABLE.test(name));
  if (variables.length > 0) {
    result.env = Object.fromEntries(variables);
  }

  const keptHooks: Record<string, unknown[]> = {};
  for (const [event, groups] of Object.entries(readObjectRecord(hooks) ?? {})) {
    const kept = (Array.isArray(groups) ? groups : [])
      .map((group) => {
        const record = readObjectRecord(group) ?? {};
        const commands = Array.isArray(record.hooks) ? record.hooks : [];
        return { ...record, hooks: commands.filter((hook) => !LAKE.test(JSON.stringify(hook))) };
      })
      .filter((group) => group.hooks.length > 0);
    if (kept.length > 0) {
      keptHooks[event] = kept;
    }
  }
  if (Object.keys(keptHooks).length > 0) {
    result.hooks = keptHooks;
  }
  return result;
}

async function readOwnerSettings(environment: Environment): Promise<Record<string, unknown>> {
  const settingsPath = path.join(getClaudeConfigDirectory(undefined, environment), 'settings.json');
  let content: string;
  try {
    content = await readFile(settingsPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
  return readObjectRecord(JSON.parse(content)) ?? {};
}

/**
 * Refreshed on every turn so the profile follows the owner's settings. A file
 * and not an SDK option: options travel in the process arguments, where any
 * user of the machine could read a token kept in the settings.
 */
async function writePrivateSettings(configDir: string, settings: Record<string, unknown>): Promise<void> {
  const settingsPath = path.join(configDir, 'settings.json');
  const temporaryPath = `${settingsPath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, settingsPath);
}

/**
 * Decides whether a turn runs in the private profile. A conversation that has
 * started keeps its side: a private one stays private with any model, and one
 * the lake already holds cannot become private.
 */
export async function resolveClaudePrivateProfile(
  input: { privateMode?: boolean; model?: string | null; providerSessionId?: string | null },
  environment: Environment = process.env,
): Promise<ClaudePrivateProfile | null> {
  const configDir = getClaudePrivateConfigDir(environment);
  const privateModel = isClaudePrivateModel(input.model, environment);
  const wantsPrivate = Boolean(input.privateMode) || privateModel;
  const startedPrivate = input.providerSessionId
    ? await hasPrivateTranscript(configDir, input.providerSessionId)
    : false;

  if (!wantsPrivate && !startedPrivate) {
    return null;
  }
  if (input.providerSessionId && !startedPrivate) {
    throw new AppError(
      'This conversation did not start in private mode. Open a new chat to have a private one.',
      { code: 'PRIVATE_SESSION_MISMATCH', statusCode: 409 },
    );
  }

  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const baseUrl = privateModel ? environment.CLOUDCLI_CLAUDE_PRIVATE_BASE_URL?.trim() || null : null;
  await writePrivateSettings(configDir, withoutLake(await readOwnerSettings(environment)));
  return { configDir, baseUrl };
}

/**
 * Points every model role at a private model's own server, so titles,
 * summaries and subagents do not go to the usual provider.
 */
export function privateServerVariables(profile: ClaudePrivateProfile, model: string): Record<string, string> {
  return profile.baseUrl
    ? {
      ANTHROPIC_BASE_URL: profile.baseUrl,
      ANTHROPIC_AUTH_TOKEN: 'local',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: model,
      ANTHROPIC_SMALL_FAST_MODEL: model,
      ANTHROPIC_DEFAULT_FABLE_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '0',
      CLAUDE_CODE_USE_VERTEX: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      API_TIMEOUT_MS: '3000000',
    }
    : {};
}

/** Subprocess environment of a private turn. */
export function buildPrivateClaudeEnv(
  baseEnv: Environment,
  profile: ClaudePrivateProfile,
  model: string,
): Environment {
  const env: Environment = Object.fromEntries(
    Object.entries(baseEnv).filter(([name]) => !LAKE_VARIABLE.test(name)),
  );
  // The sign-in stays the owner's. Claude Code names its credentials after
  // this variable exactly as after CLAUDE_CONFIG_DIR, and empty is how it
  // names those of the default directory (on macOS a path there, even
  // ~/.claude, would look up another keychain entry).
  env.CLAUDE_SECURESTORAGE_CONFIG_DIR = baseEnv.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? baseEnv.CLAUDE_CONFIG_DIR ?? '';
  env.CLAUDE_CONFIG_DIR = profile.configDir;

  return { ...env, ...privateServerVariables(profile, model) };
}
