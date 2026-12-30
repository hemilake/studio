import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import { Button, buttonVariants } from '@/shared/ui';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import { encodeQrCode } from '@/modules/settings/qrCode';

const STATUS_POLL_MS = 2000;
/** Light modules around the code; scanners need them to find its edges. */
const QUIET_ZONE = 4;

type MobileDevice = { id: string; name: string; model: string | null; pushEnabled: boolean; lastSeenAt: string };
type Pairing = { id: string; code: string; expiresAt: string };
type PairingState =
  | { phase: 'idle' | 'creating' | 'expired' }
  | { phase: 'waiting'; pairing: Pairing }
  | { phase: 'paired'; deviceName: string }
  | { phase: 'failed'; message: string };

/** The link the app opens. The camera reads it from the QR, and a tap follows it on the phone itself. */
function buildPairingLink(origin: string, code: string): string {
  return `hemilake-studio://pair?u=${encodeURIComponent(origin)}&c=${code}`;
}

function isLocalAddress(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || hostname.startsWith('127.');
}

function QrCode({ text, label }: { text: string; label: string }) {
  const rows = useMemo(() => encodeQrCode(text), [text]);
  const size = rows.length + QUIET_ZONE * 2;
  const path = rows
    .flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z` : '')))
    .join('');
  // Black on white in every theme: many scanners cannot read an inverted code.
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" className="h-52 w-52 rounded-lg">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** Fork (mobile app). Rendered by Settings to pair phones with this Studio and to sign them out. */
export default function MobileSettingsTab() {
  const { t, i18n } = useTranslation('settings');
  const [devices, setDevices] = useState<MobileDevice[] | null>(null);
  const [hasLoadError, setHasLoadError] = useState(false);
  const [state, setState] = useState<PairingState>({ phase: 'idle' });
  const [isCopied, setIsCopied] = useState(false);
  const [askedAbout, setAskedAbout] = useState<string | null>(null);
  const waitingFor = state.phase === 'waiting' ? state.pairing : null;

  const loadDevices = useCallback(async () => {
    try {
      const body = await readApiJson<{ data: { devices: MobileDevice[] } }>(await api.mobile.devices());
      setDevices(body.data.devices);
      setHasLoadError(false);
    } catch {
      setHasLoadError(true);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  // The phone finishes the pairing on its own, so this page asks until it has.
  useEffect(() => {
    if (!waitingFor) {
      return undefined;
    }
    const timer = window.setInterval(async () => {
      try {
        const { data } = await readApiJson<{ data: { status: string; device: MobileDevice | null } }>(
          await api.mobile.pairingStatus(waitingFor.id),
        );
        if (data.status === 'paired' && data.device) {
          setState({ phase: 'paired', deviceName: data.device.name });
          void loadDevices();
        } else if (data.status === 'expired') {
          setState({ phase: 'expired' });
        }
      } catch {
        // A lost request is retried by the next tick.
      }
    }, STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waitingFor, loadDevices]);

  const startPairing = async () => {
    setState({ phase: 'creating' });
    setIsCopied(false);
    try {
      const { data } = await readApiJson<{ data: Pairing }>(await api.mobile.startPairing());
      setState({ phase: 'waiting', pairing: data });
    } catch (error) {
      setState({ phase: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  };

  const revoke = async (device: MobileDevice) => {
    setAskedAbout(null);
    try {
      await readApiJson(await api.mobile.revokeDevice(device.id));
    } finally {
      await loadDevices();
    }
  };

  const formatTime = (value: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(i18n.language, options).format(new Date(value));
  const origin = window.location.origin;

  return (
    <>
      <SettingsSection title={t('mobileSettings.title')} description={t('mobileSettings.description')}>
        <SettingsCard className="p-4">
          {isLocalAddress(window.location.hostname) && (
            <p className="mb-3 text-sm text-muted-foreground">{t('mobileSettings.localAddress')}</p>
          )}
          {waitingFor ? (
            <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
              <QrCode text={buildPairingLink(origin, waitingFor.code)} label={t('mobileSettings.scan')} />
              <div className="min-w-0 flex-1 space-y-3 text-sm">
                <p className="text-foreground">{t('mobileSettings.scan')}</p>
                <dl className="space-y-2">
                  <div>
                    <dt className="text-muted-foreground">{t('mobileSettings.code')}</dt>
                    <dd className="font-mono text-lg tracking-wider text-foreground">
                      {`${waitingFor.code.slice(0, 5)}-${waitingFor.code.slice(5)}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t('mobileSettings.address')}</dt>
                    <dd className="break-all text-foreground">{origin}</dd>
                  </div>
                </dl>
                <p className="text-muted-foreground">
                  {t('mobileSettings.expires', { time: formatTime(waitingFor.expiresAt, { timeStyle: 'short' }) })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(waitingFor.code).then(() => setIsCopied(true));
                    }}
                  >
                    {isCopied ? t('mobileSettings.copied') : t('mobileSettings.copy')}
                  </Button>
                  <a
                    href={buildPairingLink(origin, waitingFor.code)}
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  >
                    {t('mobileSettings.openHere')}
                  </a>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm" role="status">
                <div className="font-medium text-foreground">{t('mobileSettings.pairTitle')}</div>
                {state.phase === 'paired' ? (
                  <p className="mt-0.5 flex items-center gap-1.5 text-foreground">
                    <Check className="h-4 w-4 flex-shrink-0" />
                    {t('mobileSettings.paired', { name: state.deviceName })}
                  </p>
                ) : (
                  <p className="mt-0.5 text-muted-foreground">
                    {state.phase === 'expired' && t('mobileSettings.expired')}
                    {state.phase === 'failed' && t('mobileSettings.error', { message: state.message })}
                    {(state.phase === 'idle' || state.phase === 'creating') && t('mobileSettings.pairHint')}
                  </p>
                )}
              </div>
              <Button size="sm" className="flex-shrink-0" disabled={state.phase === 'creating'} onClick={startPairing}>
                {state.phase === 'creating' && t('mobileSettings.creating')}
                {state.phase === 'idle' && t('mobileSettings.create')}
                {(state.phase === 'expired' || state.phase === 'failed' || state.phase === 'paired') && t('mobileSettings.renew')}
              </Button>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('mobileSettings.devicesTitle')}>
        <SettingsCard divided>
          {hasLoadError && <p className="p-4 text-sm text-muted-foreground">{t('mobileSettings.loadError')}</p>}
          {devices?.length === 0 && !hasLoadError && (
            <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <Smartphone className="h-4 w-4 flex-shrink-0" />
              {t('mobileSettings.noDevices')}
            </p>
          )}
          {devices?.map((device) => (
            <SettingsRow
              key={device.id}
              label={device.name}
              description={askedAbout === device.id ? t('mobileSettings.revokeConfirm', { name: device.name }) : [
                t('mobileSettings.lastSeen', {
                  time: formatTime(device.lastSeenAt, { dateStyle: 'medium', timeStyle: 'short' }),
                }),
                device.pushEnabled ? t('mobileSettings.notifications') : '',
              ].filter(Boolean).join(' · ')}
            >
              {/* Asked in the page: a browser shows no confirm() of a frame from another origin, as in the Hemilake console. */}
              {askedAbout === device.id ? (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAskedAbout(null)}>
                    {t('mobileSettings.revokeCancel')}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => void revoke(device)}>
                    {t('mobileSettings.revoke')}
                  </Button>
                </div>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setAskedAbout(device.id)}>
                  {t('mobileSettings.revoke')}
                </Button>
              )}
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
