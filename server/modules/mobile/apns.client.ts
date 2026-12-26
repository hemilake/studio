import { createPrivateKey, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import http2 from 'node:http2';

const HOSTS = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
} as const;
/** Apple rejects tokens older than an hour and throttles ones renewed too often. */
const PROVIDER_TOKEN_LIFETIME_MS = 45 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Answers that mean the token will never work again. */
const DEAD_TOKEN_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic', 'ExpiredToken']);

export type ApnsConfig = { privateKey: string; keyId: string; teamId: string; topic: string };
export type ApnsEnvironment = keyof typeof HOSTS;
export type ApnsNotification = {
  token: string;
  environment: ApnsEnvironment;
  type: 'alert' | 'liveactivity';
  /** 10 shows at once; 5 lets the phone save battery. */
  priority: 5 | 10;
  collapseId?: string;
  /** How long Apple keeps trying a phone that is off. */
  expiresInSeconds: number;
  payload: Record<string, unknown>;
};
export type ApnsResult = { status: 'sent' | 'dead-token' | 'failed'; reason: string | null };

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The ES256 token that identifies this server to Apple. */
export function createProviderToken(config: Pick<ApnsConfig, 'keyId' | 'teamId'>, key: KeyObject, nowMs: number): string {
  const unsigned = `${encode({ alg: 'ES256', kid: config.keyId })}.${encode({ iss: config.teamId, iat: Math.floor(nowMs / 1000) })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${signature.toString('base64url')}`;
}

/** Sends notifications to Apple over one HTTP/2 connection per environment, opened on first use. */
export function createApnsClient(config: ApnsConfig, hosts: Record<ApnsEnvironment, string> = HOSTS) {
  const key = createPrivateKey(config.privateKey);
  const connections = new Map<ApnsEnvironment, http2.ClientHttp2Session>();
  let providerToken: { value: string; createdAt: number } | null = null;

  const readProviderToken = (): string => {
    const now = Date.now();
    if (!providerToken || now - providerToken.createdAt > PROVIDER_TOKEN_LIFETIME_MS) {
      providerToken = { value: createProviderToken(config, key, now), createdAt: now };
    }
    return providerToken.value;
  };

  const connect = (environment: ApnsEnvironment): http2.ClientHttp2Session => {
    const open = connections.get(environment);
    if (open && !open.closed && !open.destroyed) {
      return open;
    }
    const session = http2.connect(hosts[environment]);
    const forget = () => {
      if (connections.get(environment) === session) {
        connections.delete(environment);
      }
    };
    session.on('error', forget);
    session.on('goaway', forget);
    session.on('close', forget);
    // An idle connection to Apple must not keep Studio from shutting down.
    session.unref();
    connections.set(environment, session);
    return session;
  };

  return {
    send(notification: ApnsNotification): Promise<ApnsResult> {
      return new Promise((resolve) => {
        const isActivity = notification.type === 'liveactivity';
        const request = connect(notification.environment).request({
          ':method': 'POST',
          ':path': `/3/device/${notification.token}`,
          authorization: `bearer ${readProviderToken()}`,
          'apns-topic': isActivity ? `${config.topic}.push-type.liveactivity` : config.topic,
          'apns-push-type': notification.type,
          'apns-priority': String(notification.priority),
          'apns-expiration': String(Math.floor(Date.now() / 1000) + notification.expiresInSeconds),
          ...(notification.collapseId ? { 'apns-collapse-id': notification.collapseId } : {}),
        });
        let status = 0;
        let body = '';
        request.setEncoding('utf8');
        request.setTimeout(REQUEST_TIMEOUT_MS, () => request.close(http2.constants.NGHTTP2_CANCEL));
        request.on('response', (headers) => { status = Number(headers[':status'] ?? 0); });
        request.on('data', (chunk: string) => { body += chunk; });
        request.on('error', (error) => resolve({ status: 'failed', reason: error.message }));
        request.on('close', () => {
          if (status === 200) {
            resolve({ status: 'sent', reason: null });
            return;
          }
          let reason: string | null = null;
          try {
            reason = (JSON.parse(body) as { reason?: string }).reason ?? null;
          } catch {
            // Apple answered without a body, or not at all.
          }
          const isDead = status === 410 || (reason !== null && DEAD_TOKEN_REASONS.has(reason));
          resolve({ status: isDead ? 'dead-token' : 'failed', reason: reason ?? `status ${status}` });
        });
        request.end(JSON.stringify(notification.payload));
      });
    },

    close(): void {
      for (const session of connections.values()) {
        session.close();
      }
      connections.clear();
    },
  };
}
