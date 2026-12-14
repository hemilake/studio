/**
 * Several Antigravity accounts on one Studio.
 *
 * agy keeps everything under `$HOME/.gemini` and has no setting for another
 * directory, so an extra account is a HOME of its own under the accounts root
 * (`$CLOUDCLI_AGY_ACCOUNTS_DIR`, else `~/.cloudcli/antigravity-accounts`):
 *
 *   accounts.json                 the registry
 *   <account-id>/                 that account's HOME for agy
 *     .gemini/config         ->   ~/.gemini/config (plugins, MCP servers, skills)
 *     .gemini/antigravity-cli/    its own sign-in, caches and logs; every other
 *                                 entry links to ~/.gemini/antigravity-cli, so
 *                                 conversations, settings and history are one set
 *     <every other entry>    ->   the same entry of the real HOME (~/.ssh,
 *                                 ~/.gitconfig, ~/.config...), for the commands
 *                                 agy runs
 *
 * A conversation started on one account resumes on another: that is what lets a
 * turn that hits one account's usage limit run again on the next.
 *
 * The sign-in: on Linux agy stores its token in the Secret Service keyring,
 * which does not depend on HOME, so every account would read the same one. An
 * extra account runs agy without a D-Bus session: the keyring is unreachable
 * and agy keeps the token in its HOME's file storage
 * (.gemini/antigravity-cli/antigravity-oauth-token). Checked on 2026-12-07 with
 * agy 1.5.25: a fresh HOME without D-Bus asks to sign in. On macOS agy uses the
 * Keychain, which no environment variable keeps apart, so extra accounts are
 * refused there until that is solved (CLOUDCLI_AGY_ACCOUNTS_ON_MACOS=1 lifts
 * the refusal for testing).
 *
 * The default account is the user's own HOME and agy as it always runs.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AppError, buildProviderCliEnv, resolveConfiguredCliExecutable } from '@/shared/utils.js';

export const DEFAULT_ANTIGRAVITY_ACCOUNT_ID = 'default';
const REGISTRY_FILE = 'accounts.json';
const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** How long an account that hit its usage limit is skipped when agy did not say when it resets. */
const DEFAULT_EXHAUSTED_MS = 60 * 60 * 1000;
const USAGE_TTL_MS = 5 * 60 * 1000;

/**
 * Entries of ~/.gemini/antigravity-cli an extra account keeps for itself: the
 * sign-in, what depends on it (caches, plugin sign-ins and their MCP state) and
 * what belongs to one running process.
 */
const PRIVATE_AGY_ENTRIES = new Set([
  'antigravity-oauth-token',
  'cache',
  'log',
  'cli.log',
  'crashes',
  'installation_id',
  'updater',
  'presence',
  'last_check.timestamp',
  'jetski_state.pbtxt',
  'mcp',
  'plugin_data',
]);
/** Entries of the real HOME an account's HOME does not link. */
const UNLINKED_HOME_ENTRIES = new Set(['.gemini', '.cloudcli']);
/** Shared folders that must exist in the real tree before they are linked, so new files land there. */
const SHARED_AGY_DIRS = ['brain', 'conversations', 'annotations', 'knowledge', 'implicit'];

export type AntigravityAccountRecord = {
  id: string;
  label: string;
  /** The HOME agy runs with; the real HOME for the default account. */
  home: string;
  enabled: boolean;
  createdAt: string;
};

export type AntigravityAccountsRegistry = {
  version: 1;
  /** The account a new chat starts on; the others take over, in order, when it runs out. */
  primaryAccountId: string;
  accounts: AntigravityAccountRecord[];
};

export type AntigravityAccountUsage = {
  fetchedAt: number;
  signedIn: boolean;
  email: string | null;
  /** Lowest remaining quota across agy's models, in percent; null when unknown. */
  remainingPercent: number | null;
  /** Epoch ms of the soonest reset among the models below 100 %. */
  resetsAt: number | null;
  error: string | null;
};

export type AntigravityAccountView = {
  id: string;
  label: string;
  enabled: boolean;
  isPrimary: boolean;
  isDefault: boolean;
  usage: AntigravityAccountUsage | null;
  exhaustedUntil: number | null;
};

export type AntigravityAccountsView = {
  primaryAccountId: string;
  /** False where extra accounts cannot be kept apart (macOS, for now). */
  canAddAccounts: boolean;
  accounts: AntigravityAccountView[];
};

type CommandResult = { exitCode: number; stdout: string; stderr: string };

export type AntigravityAccountsDependencies = {
  homeDirectory: () => string;
  root: () => string;
  platform: () => NodeJS.Platform;
  environment: () => NodeJS.ProcessEnv;
  runAgy: (args: string[], env: NodeJS.ProcessEnv) => Promise<CommandResult>;
  now: () => number;
};

const defaultDependencies: AntigravityAccountsDependencies = {
  homeDirectory: () => os.homedir(),
  root: () => {
    const configured = process.env.CLOUDCLI_AGY_ACCOUNTS_DIR?.trim();
    return configured ? path.resolve(configured) : path.join(os.homedir(), '.cloudcli', 'antigravity-accounts');
  },
  platform: () => process.platform,
  environment: () => process.env,
  runAgy: (args, env) => new Promise((resolve) => {
    execFile(resolveConfiguredCliExecutable(env.AGY_CLI_PATH, 'agy'), args, { env, timeout: 30_000 }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 0;
      resolve({ exitCode: error ? code || 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  }),
  now: () => Date.now(),
};

/** Whether an agy error means the account ran out of quota, so another account should take the turn. */
export function isAntigravityUsageLimit(message: unknown): boolean {
  return typeof message === 'string'
    && /usage limit|quota|resource[_ ]exhausted|rate limit|429|credits (are )?(empty|exhausted)|limit reached/i.test(message);
}

function slugify(label: string): string {
  return label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** Parses `agy usage`: one `group\tmodel\tremaining%\treset` line per model. */
export function parseAntigravityUsage(stdout: string): { remainingPercent: number | null; resetsAt: number | null } {
  let remaining: number | null = null;
  let resetsAt: number | null = null;
  for (const line of stdout.split('\n')) {
    const fields = line.split('\t');
    if (fields.length < 3) continue;
    const percent = Number.parseFloat(fields[2] ?? '');
    if (!Number.isFinite(percent)) continue;
    remaining = remaining === null ? percent : Math.min(remaining, percent);
    const reset = Date.parse(fields[3] ?? '');
    if (percent < 100 && Number.isFinite(reset) && reset > 0) {
      resetsAt = resetsAt === null ? reset : Math.min(resetsAt, reset);
    }
  }
  return { remainingPercent: remaining, resetsAt };
}

export function createAntigravityAccountsService(overrides: Partial<AntigravityAccountsDependencies> = {}) {
  const deps: AntigravityAccountsDependencies = { ...defaultDependencies, ...overrides };
  const usage = new Map<string, AntigravityAccountUsage>();
  const exhaustedUntil = new Map<string, number>();
  /** The account each chat runs on, so its turns stay on one account until it runs out. */
  const sticky = new Map<string, string>();

  const registryPath = () => path.join(deps.root(), REGISTRY_FILE);
  const canAddAccounts = () => deps.platform() !== 'darwin' || deps.environment().CLOUDCLI_AGY_ACCOUNTS_ON_MACOS === '1';

  const defaultAccount = (): AntigravityAccountRecord => ({
    id: DEFAULT_ANTIGRAVITY_ACCOUNT_ID,
    label: 'Default',
    home: deps.homeDirectory(),
    enabled: true,
    createdAt: new Date(0).toISOString(),
  });

  const load = async (): Promise<AntigravityAccountsRegistry> => {
    let parsed: Partial<AntigravityAccountsRegistry> = {};
    try {
      parsed = JSON.parse(await readFile(registryPath(), 'utf8')) as Partial<AntigravityAccountsRegistry>;
    } catch {
      // No registry yet: only the default account.
    }
    const extra = (Array.isArray(parsed.accounts) ? parsed.accounts : [])
      .filter((account): account is AntigravityAccountRecord => (
        Boolean(account) && ACCOUNT_ID_PATTERN.test(String(account.id)) && account.id !== DEFAULT_ANTIGRAVITY_ACCOUNT_ID
      ))
      .map((account) => ({ ...account, home: path.join(deps.root(), account.id), enabled: account.enabled !== false }));
    const stored = (Array.isArray(parsed.accounts) ? parsed.accounts : []).find((account) => account?.id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID);
    const ordered = [{ ...defaultAccount(), label: stored?.label || 'Default', enabled: stored?.enabled !== false }, ...extra];
    // The stored order wins, the default account included.
    const order = (Array.isArray(parsed.accounts) ? parsed.accounts : []).map((account) => account?.id);
    ordered.sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      return (ia < 0 ? 0 : ia) - (ib < 0 ? 0 : ib);
    });
    const primary = ordered.some((account) => account.id === parsed.primaryAccountId)
      ? String(parsed.primaryAccountId)
      : DEFAULT_ANTIGRAVITY_ACCOUNT_ID;
    return { version: 1, primaryAccountId: primary, accounts: ordered };
  };

  const save = async (registry: AntigravityAccountsRegistry): Promise<void> => {
    await mkdir(deps.root(), { recursive: true });
    const temporary = `${registryPath()}.${randomBytes(4).toString('hex')}.tmp`;
    const stored = {
      ...registry,
      accounts: registry.accounts.map(({ home: _home, ...account }) => account),
    };
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, registryPath());
  };

  const requireAccount = (registry: AntigravityAccountsRegistry, accountId: string): AntigravityAccountRecord => {
    const account = registry.accounts.find((entry) => entry.id === accountId);
    if (!account) {
      throw new AppError(`Antigravity account "${accountId}" not found.`, { code: 'ACCOUNT_NOT_FOUND', statusCode: 404 });
    }
    return account;
  };

  const linkMissing = async (sourceDir: string, targetDir: string, skip: (name: string) => boolean) => {
    let names: string[] = [];
    try {
      names = await readdir(sourceDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (skip(name)) continue;
      const target = path.join(targetDir, name);
      try {
        await lstat(target);
        continue;
      } catch {
        // Not there yet.
      }
      await symlink(path.join(sourceDir, name), target).catch(() => {});
    }
  };

  /**
   * Lays out (or tops up) an extra account's HOME: links to every entry of the
   * real HOME and of ~/.gemini/antigravity-cli that it does not keep for itself.
   * Run before each spawn, so entries added to the real HOME since show up.
   */
  const prepareHome = async (account: AntigravityAccountRecord): Promise<void> => {
    if (account.id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID) return;
    const realHome = deps.homeDirectory();
    const realGemini = path.join(realHome, '.gemini');
    const realAgy = path.join(realGemini, 'antigravity-cli');
    await mkdir(path.join(realGemini, 'config'), { recursive: true });
    for (const dir of SHARED_AGY_DIRS) {
      await mkdir(path.join(realAgy, dir), { recursive: true });
    }
    const accountAgy = path.join(account.home, '.gemini', 'antigravity-cli');
    await mkdir(accountAgy, { recursive: true, mode: 0o700 });
    await linkMissing(realHome, account.home, (name) => UNLINKED_HOME_ENTRIES.has(name));
    await linkMissing(realGemini, path.join(account.home, '.gemini'), (name) => name !== 'config');
    await linkMissing(realAgy, accountAgy, (name) => PRIVATE_AGY_ENTRIES.has(name) || /-(wal|shm|journal)$/.test(name));
  };

  /** The environment agy runs with for an account. */
  const environmentFor = (account: AntigravityAccountRecord, base: NodeJS.ProcessEnv = buildProviderCliEnv()): NodeJS.ProcessEnv => {
    if (account.id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID) return base;
    // No D-Bus: agy cannot reach the keyring and keeps this account's token in its HOME.
    return { ...base, HOME: account.home, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' };
  };

  const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

  const loginCommand = (account: AntigravityAccountRecord): string => {
    if (account.id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID) return 'agy';
    return `env HOME=${shellQuote(account.home)} DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent agy`;
  };

  /** The address agy last said it signed in as, from the account's own log. */
  const readEmail = async (account: AntigravityAccountRecord): Promise<string | null> => {
    const logDir = path.join(account.home, '.gemini', 'antigravity-cli', 'log');
    let files: string[] = [];
    try {
      files = (await readdir(logDir)).filter((name) => name.endsWith('.log')).sort().reverse().slice(0, 5);
    } catch {
      return null;
    }
    for (const file of files) {
      const text = await readFile(path.join(logDir, file), 'utf8').catch(() => '');
      const matches = [...text.matchAll(/authenticated successfully as (\S+)/g)];
      const last = matches.at(-1)?.[1];
      if (last) return last;
    }
    return null;
  };

  const refreshUsage = async (account: AntigravityAccountRecord): Promise<AntigravityAccountUsage> => {
    await prepareHome(account);
    const result = await deps.runAgy(['usage'], environmentFor(account, buildProviderCliEnv(deps.environment())));
    const output = `${result.stdout}\n${result.stderr}`;
    const parsed = parseAntigravityUsage(result.stdout);
    const signedIn = result.exitCode === 0 && parsed.remainingPercent !== null;
    const entry: AntigravityAccountUsage = {
      fetchedAt: deps.now(),
      signedIn,
      email: await readEmail(account),
      remainingPercent: parsed.remainingPercent,
      resetsAt: parsed.resetsAt,
      error: signedIn
        ? null
        : /log(ged)? ?in|sign(ed)? ?in|authenticat/i.test(output) ? 'Not signed in' : (output.trim().split('\n').pop() || 'agy usage failed'),
    };
    usage.set(account.id, entry);
    if (signedIn && (parsed.remainingPercent ?? 0) > 0) {
      exhaustedUntil.delete(account.id);
    }
    return entry;
  };

  const isExhausted = (accountId: string) => (exhaustedUntil.get(accountId) ?? 0) > deps.now();

  return {
    async list(options: { refresh?: boolean } = {}): Promise<AntigravityAccountsView> {
      const registry = await load();
      if (options.refresh) {
        await Promise.all(registry.accounts.map((account) => refreshUsage(account).catch(() => null)));
      } else {
        await Promise.all(registry.accounts
          .filter((account) => (usage.get(account.id)?.fetchedAt ?? 0) + USAGE_TTL_MS < deps.now())
          .map((account) => refreshUsage(account).catch(() => null)));
      }
      return {
        primaryAccountId: registry.primaryAccountId,
        canAddAccounts: canAddAccounts(),
        accounts: registry.accounts.map((account) => ({
          id: account.id,
          label: account.label,
          enabled: account.enabled,
          isPrimary: account.id === registry.primaryAccountId,
          isDefault: account.id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID,
          usage: usage.get(account.id) ?? null,
          exhaustedUntil: isExhausted(account.id) ? exhaustedUntil.get(account.id) ?? null : null,
        })),
      };
    },

    /** Adds an account and returns the command that signs it in, run in Studio's terminal. */
    async create(label: string): Promise<{ account: AntigravityAccountRecord; loginCommand: string }> {
      if (!canAddAccounts()) {
        throw new AppError(
          'Separate Antigravity accounts need Linux for now: on macOS agy keeps its sign-in in the Keychain, which every account would share.',
          { code: 'ACCOUNTS_UNSUPPORTED', statusCode: 409 },
        );
      }
      const trimmed = label.trim();
      if (!trimmed) {
        throw new AppError('Name the account.', { code: 'LABEL_REQUIRED', statusCode: 400 });
      }
      const registry = await load();
      const base = slugify(trimmed) || 'account';
      let id = base;
      for (let n = 2; registry.accounts.some((account) => account.id === id) || id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID; n += 1) {
        id = `${base}-${n}`;
      }
      const account: AntigravityAccountRecord = {
        id,
        label: trimmed.slice(0, 80),
        home: path.join(deps.root(), id),
        enabled: true,
        createdAt: new Date(deps.now()).toISOString(),
      };
      registry.accounts.push(account);
      await save(registry);
      await prepareHome(account);
      return { account, loginCommand: loginCommand(account) };
    },

    async getLoginCommand(accountId: string): Promise<string> {
      const account = requireAccount(await load(), accountId);
      await prepareHome(account);
      return loginCommand(account);
    },

    async update(accountId: string, input: { label?: string; enabled?: boolean }): Promise<AntigravityAccountRecord> {
      const registry = await load();
      const account = requireAccount(registry, accountId);
      if (typeof input.label === 'string' && input.label.trim()) account.label = input.label.trim().slice(0, 80);
      if (typeof input.enabled === 'boolean') {
        if (!input.enabled && registry.accounts.filter((entry) => entry.enabled && entry.id !== accountId).length === 0) {
          throw new AppError('At least one account stays on.', { code: 'LAST_ACCOUNT', statusCode: 409 });
        }
        account.enabled = input.enabled;
      }
      await save(registry);
      return account;
    },

    async remove(accountId: string): Promise<void> {
      if (accountId === DEFAULT_ANTIGRAVITY_ACCOUNT_ID) {
        throw new AppError('The default account is your own agy sign-in; turn it off instead.', { code: 'DEFAULT_ACCOUNT', statusCode: 409 });
      }
      const registry = await load();
      const account = requireAccount(registry, accountId);
      registry.accounts = registry.accounts.filter((entry) => entry.id !== accountId);
      if (registry.primaryAccountId === accountId) registry.primaryAccountId = DEFAULT_ANTIGRAVITY_ACCOUNT_ID;
      await save(registry);
      usage.delete(accountId);
      exhaustedUntil.delete(accountId);
      for (const [key, value] of sticky) if (value === accountId) sticky.delete(key);
      // Only the account's own folder: its links point into the real HOME and rm does not follow them.
      await rm(account.home, { recursive: true, force: true });
    },

    async updateSettings(input: { primaryAccountId?: string; order?: string[] }): Promise<void> {
      const registry = await load();
      if (input.primaryAccountId !== undefined) {
        requireAccount(registry, input.primaryAccountId);
        registry.primaryAccountId = input.primaryAccountId;
      }
      if (input.order) {
        const rank = (id: string) => {
          const index = input.order!.indexOf(id);
          return index < 0 ? Number.MAX_SAFE_INTEGER : index;
        };
        registry.accounts.sort((a, b) => rank(a.id) - rank(b.id));
      }
      await save(registry);
    },

    async refresh(accountId: string): Promise<AntigravityAccountUsage> {
      return refreshUsage(requireAccount(await load(), accountId));
    },

    /**
     * The account a chat's turn runs on: the one it already runs on while that
     * one has quota, else the primary, else the next enabled account in order.
     * `exclude` skips accounts that already failed this turn.
     */
    async resolveForTurn(chatKey: string, exclude: string[] = []): Promise<{ account: AntigravityAccountRecord; env: NodeJS.ProcessEnv; switchedFrom: string | null } | null> {
      const registry = await load();
      const usable = registry.accounts.filter((account) => account.enabled && !exclude.includes(account.id));
      if (usable.length === 0) return null;
      const current = sticky.get(chatKey);
      const fresh = usable.filter((account) => !isExhausted(account.id));
      const byId = (id: string | undefined) => fresh.find((account) => account.id === id);
      const chosen = byId(current) ?? byId(registry.primaryAccountId) ?? fresh[0] ?? usable[0];
      if (!chosen) return null;
      sticky.set(chatKey, chosen.id);
      await prepareHome(chosen);
      return { account: chosen, env: environmentFor(chosen), switchedFrom: current && current !== chosen.id ? current : null };
    },

    /**
     * Enabled accounts in the order a run outside a chat (an adversarial
     * review) tries them: the primary first, then the rest in order, with
     * those that ran out recently last. Each comes with the variables agy
     * needs on top of the inherited environment; none for the default account.
     */
    async accountsForBackgroundRun(): Promise<Array<{ id: string; env: Record<string, string> }>> {
      const registry = await load();
      const enabled = registry.accounts.filter((account) => account.enabled);
      const ordered = [
        ...enabled.filter((account) => account.id === registry.primaryAccountId),
        ...enabled.filter((account) => account.id !== registry.primaryAccountId),
      ].sort((a, b) => Number(isExhausted(a.id)) - Number(isExhausted(b.id)));
      await Promise.all(ordered.map((account) => prepareHome(account)));
      return ordered.map((account): { id: string; env: Record<string, string> } => ({
        id: account.id,
        env: account.id === DEFAULT_ANTIGRAVITY_ACCOUNT_ID
          ? {}
          : { HOME: account.home, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' },
      }));
    },

    /** Records that an account hit its usage limit, so new turns skip it for a while. */
    markExhausted(accountId: string, untilMs?: number): void {
      exhaustedUntil.set(accountId, untilMs && untilMs > deps.now() ? untilMs : deps.now() + DEFAULT_EXHAUSTED_MS);
    },

    /** Forgets which account a chat runs on (the chat was deleted). */
    forget(chatKey: string): void {
      sticky.delete(chatKey);
    },

    async accountCount(): Promise<number> {
      return (await load()).accounts.filter((account) => account.enabled).length;
    },
  };
}

export type AntigravityAccountsService = ReturnType<typeof createAntigravityAccountsService>;

export const antigravityAccountsService = createAntigravityAccountsService();
