import { Check, ExternalLink, Link2, Loader2, LogIn, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderLoginModal } from '@/modules/provider-auth';
import type { useHemilakeSetup } from '@/modules/hemilake-setup/useHemilakeSetup';

type HemilakeLakePanelProps = {
  setup: ReturnType<typeof useHemilakeSetup>;
};

const inputClassName =
  'w-full rounded-lg border border-border bg-background/60 px-3 py-2 text-sm text-foreground shadow-sm transition-colors placeholder:text-muted-foreground/60 hover:border-foreground/20 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30';
const primaryButton =
  'inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60';
const secondaryButton =
  'inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60';

/**
 * The same Hemilake in Antigravity, when agy is on this computer: the Antigravity build the lake's Connect page
 * hands out (it carries a device key, since agy's hooks cannot sign in with OAuth) is uploaded here and goes into
 * agy's plugins folder.
 */
function AntigravityLakeBlock({ setup }: HemilakeLakePanelProps) {
  const { t } = useTranslation('auth');
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const antigravity = setup.status?.antigravity;
  if (!antigravity?.installed) return null;

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError('');
    setDone(false);
    try {
      await setup.installAntigravityPlugin(file);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const host = antigravity.url && URL.canParse(antigravity.url) ? new URL(antigravity.url).host : '';

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        {t('hemilakeSetup.antigravity.title')}
        {antigravity.plugin && <Check className="h-3.5 w-3.5 text-hemi-ok" />}
      </div>
      <p className="text-xs text-muted-foreground">
        {antigravity.plugin && host ? t('hemilakeSetup.antigravity.connected', { host }) : t('hemilakeSetup.antigravity.hint')}
      </p>
      <div className="flex flex-wrap gap-2">
        {antigravity.connectUrl && !antigravity.plugin && (
          <a className={secondaryButton} href={antigravity.connectUrl} target="_blank" rel="noreferrer">
            <ExternalLink className="h-4 w-4" />
            {t('hemilakeSetup.antigravity.open')}
          </a>
        )}
        <button className={antigravity.plugin ? secondaryButton : primaryButton} disabled={busy} onClick={() => input.current?.click()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          {antigravity.plugin ? t('hemilakeSetup.antigravity.replace') : t('hemilakeSetup.antigravity.upload')}
        </button>
        <input
          ref={input}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          aria-label={t('hemilakeSetup.antigravity.upload')}
          onChange={(event) => void upload(event.target.files?.[0])}
        />
      </div>
      {done && <p className="text-xs text-muted-foreground">{t('hemilakeSetup.antigravity.installed')}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Fork (Hemilake): connects a standalone Studio to the owner's Hemilake: the Hemilake plugin (skills, recall and
 * session-memory hooks, the lake's tools) installed into Claude Code and pointed at the lake, then
 * `claude mcp login plugin:hemilake:hemilake` runs the lake's OAuth sign-in (passkey, then Approve) in the browser;
 * Claude Code keeps the token, Studio never sees it.
 */
export default function HemilakeLakePanel({ setup }: HemilakeLakePanelProps) {
  const { t } = useTranslation('auth');
  const { status } = setup;
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [replaced, setReplaced] = useState<string[]>([]);

  if (!setup.available || !status) return null;

  const lake = status.lake;
  const host = lake.url ? new URL(lake.url).host : '';

  const duplicates = lake.duplicates ?? [];

  // With `target`, connects that address again: the way to clear servers that hide the plugin's (duplicates).
  const connect = async (target: string = address) => {
    setBusy(true);
    setError('');
    try {
      const result = await setup.connectLake(target);
      setReplaced(result.replaced);
      setAddress('');
      setSigningIn(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-3">
      {lake.url && (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              {host}
              {lake.state === 'connected' && <Check className="h-3.5 w-3.5 text-hemi-ok" />}
            </div>
            <div className="text-xs text-muted-foreground">
              {lake.state === 'connected'
                ? t('hemilakeSetup.lake.connected')
                : lake.state === 'needs-sign-in'
                  ? t('hemilakeSetup.lake.needsSignIn')
                  : lake.state === 'failed'
                    ? t('hemilakeSetup.lake.failed')
                    : t('hemilakeSetup.lake.added')}
            </div>
          </div>
          {lake.state !== 'connected' && (
            <button
              className={primaryButton}
              disabled={busy}
              onClick={() => (duplicates.length > 0 && lake.url ? void connect(lake.url) : setSigningIn(true))}
            >
              <LogIn className="h-4 w-4" />
              {t('hemilakeSetup.lake.signIn')}
            </button>
          )}
        </div>
      )}

      {lake.url && !lake.plugin && <p className="text-xs text-muted-foreground">{t('hemilakeSetup.lake.upgradeHint')}</p>}
      {duplicates.length > 0 && (
        <p className="text-xs text-muted-foreground">{t('hemilakeSetup.lake.duplicatesHint', { servers: duplicates.join(', ') })}</p>
      )}
      {replaced.length > 0 && (
        <p className="text-xs text-muted-foreground">{t('hemilakeSetup.lake.replaced', { plugins: replaced.join(', ') })}</p>
      )}

      {!status.claude.installed ? (
        <p className="text-xs text-muted-foreground">{t('hemilakeSetup.lake.needsClaude')}</p>
      ) : (
        <div className="space-y-2">
          <label className="block text-xs text-muted-foreground" htmlFor="hemilake-address">
            {lake.url && lake.plugin ? t('hemilakeSetup.lake.otherAddress') : t('hemilakeSetup.lake.addressHint')}
          </label>
          <div className="flex gap-2">
            <input
              id="hemilake-address"
              className={inputClassName}
              placeholder="nombre.cloud.hemilake.app"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && address.trim()) void connect();
              }}
            />
            <button className={primaryButton} disabled={busy || !address.trim()} onClick={() => void connect()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
              {t('hemilakeSetup.lake.connect')}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      <AntigravityLakeBlock setup={setup} />

      {signingIn && (
        <ProviderLoginModal
          isOpen
          provider="claude"
          customCommand={lake.loginCommand}
          title={t('hemilakeSetup.lake.signInTitle')}
          onClose={() => {
            setSigningIn(false);
            void setup.refresh();
          }}
        />
      )}
    </div>
  );
}
