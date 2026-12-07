import { ArrowDown, ArrowUp, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderLoginModal } from '@/modules/provider-auth';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { authenticatedFetch } from '@/shared/api';
import { Badge, Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';

/*
 * Fork (Hemilake Studio): several Antigravity accounts. Lists them with the
 * quota agy reports, adds and signs in new ones (each with its own HOME for
 * agy), and sets which one new chats start on. The server side lives in
 * server/modules/providers/list/antigravity/accounts.
 */

type AccountUsage = {
  fetchedAt: number;
  signedIn: boolean;
  email: string | null;
  remainingPercent: number | null;
  resetsAt: number | null;
  error: string | null;
};

type AntigravityAccount = {
  id: string;
  label: string;
  enabled: boolean;
  isPrimary: boolean;
  isDefault: boolean;
  usage: AccountUsage | null;
  exhaustedUntil: number | null;
};

type AccountsView = {
  primaryAccountId: string;
  canAddAccounts: boolean;
  accounts: AntigravityAccount[];
};

const API = '/api/providers/antigravity/accounts';
const POLL_MS = 5 * 60_000;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await authenticatedFetch(url, init as never);
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: T; error?: { message?: string } } | null;
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error?.message || `Request failed (${response.status})`);
  }
  return payload.data as T;
}

function resetIn(resetsAt: number | null, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (!resetsAt) return '';
  const minutes = Math.max(0, Math.round((resetsAt - Date.now()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const span = hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
  return t('agents.antigravityAccounts.resetsIn', { span, defaultValue: 'resets in {{span}}' });
}

function barColor(remaining: number): string {
  if (remaining <= 10) return 'bg-destructive';
  if (remaining <= 30) return 'bg-hemi-copper';
  return 'bg-hemi-ok';
}

/** Rendered by AccountContent for Antigravity. */
export default function AntigravityAccountsSection() {
  const { t } = useTranslation('settings');
  const [view, setView] = useState<AccountsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [login, setLogin] = useState<{ command: string; label: string } | null>(null);
  const mounted = useRef(true);

  const load = useCallback(async (refresh = false) => {
    try {
      const data = await request<AccountsView>(`${API}${refresh ? '?refresh=1' : ''}`);
      if (mounted.current) {
        setView(data);
        setError(null);
      }
    } catch (loadError) {
      if (mounted.current) setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  const run = useCallback(async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await action();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setBusy(null);
    }
  }, [load]);

  const saveSettings = (body: Record<string, unknown>) => run('settings', () =>
    request(`${API}/settings`, { method: 'PUT', body: JSON.stringify(body) }));

  const addAccount = () => run('add', async () => {
    const label = newLabel.trim();
    if (!label) return;
    const result = await request<{ account: { label: string }; loginCommand: string }>(API, {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    setNewLabel('');
    setAdding(false);
    setLogin({ command: result.loginCommand, label: result.account.label });
  });

  const signIn = (account: AntigravityAccount) => run(`login-${account.id}`, async () => {
    const result = await request<{ loginCommand: string }>(`${API}/${account.id}/login-command`);
    setLogin({ command: result.loginCommand, label: account.label });
  });

  const move = (index: number, offset: number) => {
    if (!view) return;
    const order = view.accounts.map((account) => account.id);
    const target = index + offset;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    void saveSettings({ order });
  };

  const remove = (account: AntigravityAccount) => {
    const confirmed = window.confirm(t('agents.antigravityAccounts.confirmRemove', {
      label: account.label,
      defaultValue: 'Remove the Antigravity account "{{label}}"? Its sign-in is deleted; conversations stay.',
    }));
    if (confirmed) {
      void run(`remove-${account.id}`, () => request(`${API}/${account.id}`, { method: 'DELETE' }));
    }
  };

  const several = (view?.accounts.length ?? 0) > 1;

  return (
    <div className="rounded-[10px] border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium text-foreground">{t('agents.antigravityAccounts.title', { defaultValue: 'Antigravity accounts' })}</div>
          <div className="text-sm text-muted-foreground">
            {t('agents.antigravityAccounts.description', {
              defaultValue: 'New chats start on the primary account. A chat stays on its account and moves to the next one in the list when that one runs out of quota.',
            })}
          </div>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void run('refresh', () => load(true))} disabled={busy !== null}>
            <RefreshCw className={cn('h-4 w-4', busy === 'refresh' && 'animate-spin')} />
            {t('agents.antigravityAccounts.refresh', { defaultValue: 'Refresh' })}
          </Button>
          {view?.canAddAccounts !== false && (
            <Button size="sm" onClick={() => setAdding((value) => !value)}>
              <Plus className="h-4 w-4" />
              {t('agents.antigravityAccounts.add', { defaultValue: 'Add account' })}
            </Button>
          )}
        </div>
      </div>

      {view?.canAddAccounts === false && (
        <p className="mb-3 text-xs text-muted-foreground">
          {t('agents.antigravityAccounts.macosHint', {
            defaultValue: 'On macOS agy keeps its sign-in in the Keychain, shared by every account, so Studio cannot add more for now.',
          })}
        </p>
      )}

      {adding && (
        <form
          className="mb-4 flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void addAccount();
          }}
        >
          <Input
            autoFocus
            value={newLabel}
            onChange={(event) => setNewLabel(event.target.value)}
            placeholder={t('agents.antigravityAccounts.labelPlaceholder', { defaultValue: 'Name, e.g. Personal' })}
            className="min-w-0 flex-1"
            maxLength={80}
          />
          <Button size="sm" type="submit" disabled={!newLabel.trim() || busy === 'add'}>
            {t('agents.antigravityAccounts.addAndSignIn', { defaultValue: 'Add and sign in' })}
          </Button>
        </form>
      )}

      {error && <div className="mb-3 text-sm text-destructive">{error}</div>}
      {!view && !error && <div className="text-sm text-muted-foreground">{t('agents.authStatus.checking')}</div>}

      <ul className="space-y-3">
        {view?.accounts.map((account, index) => {
          const usage = account.usage;
          const signedOut = usage?.signedIn === false;
          const remaining = usage?.remainingPercent ?? null;
          const exhausted = account.exhaustedUntil !== null || remaining === 0;
          return (
            <li key={account.id} className={cn('rounded-md border border-border p-3', !account.enabled && 'opacity-60')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  {renaming?.id === account.id ? (
                    <form
                      className="flex gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const label = renaming.label.trim();
                        setRenaming(null);
                        if (label && label !== account.label) {
                          void run(`rename-${account.id}`, () => request(`${API}/${account.id}`, { method: 'PATCH', body: JSON.stringify({ label }) }));
                        }
                      }}
                    >
                      <Input autoFocus value={renaming.label} maxLength={80} className="h-8" onChange={(event) => setRenaming({ id: account.id, label: event.target.value })} />
                      <Button size="sm" type="submit">OK</Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">{account.label}</span>
                      {several && account.isPrimary && (
                        <Badge variant="secondary" className="bg-hemi-copper-tint text-hemi-copper-text hover:bg-hemi-copper-tint">
                          {t('agents.antigravityAccounts.primary', { defaultValue: 'Primary' })}
                        </Badge>
                      )}
                      {exhausted && account.enabled && !signedOut && (
                        <Badge variant="destructive">{t('agents.antigravityAccounts.limitReached', { defaultValue: 'Out of quota' })}</Badge>
                      )}
                    </div>
                  )}
                  <div className="truncate text-sm text-muted-foreground">
                    {signedOut
                      ? t('agents.antigravityAccounts.notSignedIn', { defaultValue: 'Not signed in' })
                      : usage?.email || (usage ? '' : t('agents.authStatus.checking'))}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={t('agents.antigravityAccounts.moveUp', { defaultValue: 'Move up' })} disabled={index === 0 || busy !== null} onClick={() => move(index, -1)}>
                    <ArrowUp />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={t('agents.antigravityAccounts.moveDown', { defaultValue: 'Move down' })} disabled={index === view.accounts.length - 1 || busy !== null} onClick={() => move(index, 1)}>
                    <ArrowDown />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={t('agents.antigravityAccounts.rename', { defaultValue: 'Rename' })} onClick={() => setRenaming({ id: account.id, label: account.label })}>
                    <Pencil />
                  </Button>
                  {!account.isDefault && (
                    <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" aria-label={t('agents.antigravityAccounts.remove', { defaultValue: 'Remove' })} disabled={busy !== null} onClick={() => remove(account)}>
                      <Trash2 />
                    </Button>
                  )}
                  <SettingsToggle
                    checked={account.enabled}
                    ariaLabel={t('agents.antigravityAccounts.enabled', { defaultValue: 'Use this account' })}
                    disabled={busy !== null}
                    onChange={(enabled) => void run(`toggle-${account.id}`, () => request(`${API}/${account.id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }))}
                  />
                </div>
              </div>

              {remaining !== null && !signedOut && (
                <div className="mt-3">
                  <div className="mb-1 flex justify-between gap-2 text-xs text-muted-foreground">
                    <span>{t('agents.antigravityAccounts.quota', { defaultValue: 'Quota left (lowest model)' })}</span>
                    <span>{Math.round(remaining)}%{usage?.resetsAt ? ` · ${resetIn(usage.resetsAt, t)}` : ''}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className={cn('h-full rounded-full', barColor(remaining))} style={{ width: `${Math.max(0, Math.min(100, remaining))}%` }} />
                  </div>
                </div>
              )}

              {usage?.error && !signedOut && <div className="mt-2 text-xs text-destructive">{usage.error}</div>}

              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant={signedOut ? 'default' : 'outline'} disabled={busy !== null} onClick={() => void signIn(account)}>
                  {signedOut ? t('agents.login.button') : t('agents.login.reLoginButton')}
                </Button>
                {several && !account.isPrimary && (
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void saveSettings({ primaryAccountId: account.id })}>
                    {t('agents.antigravityAccounts.makePrimary', { defaultValue: 'Make primary' })}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <ProviderLoginModal
        isOpen={login !== null}
        provider="antigravity"
        customCommand={login?.command}
        onClose={() => {
          setLogin(null);
          void load(true);
        }}
        onComplete={() => void load(true)}
      />
    </div>
  );
}
