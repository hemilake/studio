import { randomInt } from 'node:crypto';

import type { MobileDeviceRow } from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';

/** No 0/O, 1/I/L or U: the code can be read aloud and typed on a phone. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 10;
const PAIRING_TTL_MS = 5 * 60 * 1000;
const FINISHED_PAIRING_RETENTION_MS = 60 * 1000;
const FAILURE_WINDOW_MS = 60 * 1000;
const MAX_FAILURES_PER_WINDOW = 10;

type Pairing = {
  id: string;
  code: string;
  userId: number;
  expiresAt: number;
  device: PublicMobileDevice | null;
};

/** A paired device as clients see it; push tokens never leave the server. */
export type PublicMobileDevice = {
  id: string;
  name: string;
  model: string | null;
  appVersion: string | null;
  pushEnabled: boolean;
  createdAt: string;
  lastSeenAt: string;
};

export type MobilePairingDependencies = {
  devices: {
    create(input: { userId: number; name: string; model: string | null; appVersion: string | null }): MobileDeviceRow;
    listActive(userId: number): MobileDeviceRow[];
    revoke(userId: number, id: string): boolean;
  };
  getUser(userId: number): { id: number; username: string } | null;
  generateDeviceToken(user: { id: number; username: string }, deviceId: string): string;
  createId(): string;
  now(): number;
};

function normalizeCode(value: unknown): string {
  return typeof value === 'string' ? value.toUpperCase().replace(/[^0-9A-Z]/g, '') : '';
}

function readLabel(value: unknown, fallback: string): string {
  const label = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return label.slice(0, 80) || fallback;
}

/** SQLite's CURRENT_TIMESTAMP is UTC without saying so; clients would read it as local time. */
function toIsoTimestamp(value: string): string {
  return /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
}

function createCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

export function toPublicDevice(device: MobileDeviceRow): PublicMobileDevice {
  return {
    id: device.id,
    name: device.name,
    model: device.model,
    appVersion: device.app_version,
    pushEnabled: Boolean(device.push_token),
    createdAt: toIsoTimestamp(device.created_at),
    lastSeenAt: toIsoTimestamp(device.last_seen_at),
  };
}

/**
 * Pairs phones with Studio: a signed-in client asks for a short-lived code and
 * the phone swaps it, once, for a session token of its own.
 *
 * Pending codes live in memory only: a restart cancels them, which costs the
 * user a second scan and leaves nothing usable in the database.
 */
export function createMobilePairingService(dependencies: MobilePairingDependencies) {
  const pairings = new Map<string, Pairing>();
  let failures: number[] = [];

  const dropExpired = () => {
    for (const [id, pairing] of pairings) {
      if (pairing.expiresAt <= dependencies.now()) {
        pairings.delete(id);
      }
    }
  };

  return {
    start(userId: number): { id: string; code: string; expiresAt: string } {
      dropExpired();
      const pairing: Pairing = {
        id: dependencies.createId(),
        code: createCode(),
        userId,
        expiresAt: dependencies.now() + PAIRING_TTL_MS,
        device: null,
      };
      pairings.set(pairing.id, pairing);
      return { id: pairing.id, code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString() };
    },

    /** What the page showing the QR polls to learn that the phone got in. */
    getStatus(userId: number, id: string): { status: 'pending' | 'paired' | 'expired'; device: PublicMobileDevice | null } {
      dropExpired();
      const pairing = pairings.get(id);
      if (!pairing || pairing.userId !== userId) {
        return { status: 'expired', device: null };
      }
      return { status: pairing.device ? 'paired' : 'pending', device: pairing.device };
    },

    /**
     * Swaps a code for a device token. Public, so wrong guesses are counted
     * across all callers: behind a proxy every request shares one address.
     */
    complete(input: { code?: unknown; device?: unknown }): {
      token: string;
      device: PublicMobileDevice;
      user: { id: number; username: string };
    } {
      dropExpired();
      const now = dependencies.now();
      failures = failures.filter((at) => at > now - FAILURE_WINDOW_MS);
      if (failures.length >= MAX_FAILURES_PER_WINDOW) {
        throw new AppError('Too many attempts. Wait a minute and try again.', {
          code: 'PAIRING_RATE_LIMITED',
          statusCode: 429,
        });
      }

      const code = normalizeCode(input.code);
      const pairing = [...pairings.values()].find((candidate) => candidate.code === code && !candidate.device);
      const user = pairing ? dependencies.getUser(pairing.userId) : null;
      if (!pairing || !user) {
        failures.push(now);
        throw new AppError('This code is not valid or has expired.', {
          code: 'PAIRING_CODE_INVALID',
          statusCode: 401,
        });
      }

      const details = (input.device && typeof input.device === 'object' ? input.device : {}) as Record<string, unknown>;
      const device = dependencies.devices.create({
        userId: user.id,
        name: readLabel(details.name, 'iPhone'),
        model: readLabel(details.model, '') || null,
        appVersion: readLabel(details.appVersion, '') || null,
      });
      pairing.device = toPublicDevice(device);
      pairing.expiresAt = now + FINISHED_PAIRING_RETENTION_MS;

      return {
        token: dependencies.generateDeviceToken(user, device.id),
        device: pairing.device,
        user: { id: user.id, username: user.username },
      };
    },

    listDevices(userId: number): PublicMobileDevice[] {
      return dependencies.devices.listActive(userId).map(toPublicDevice);
    },

    revokeDevice(userId: number, id: string): void {
      if (!dependencies.devices.revoke(userId, id)) {
        throw new AppError('That device is not paired.', { code: 'DEVICE_NOT_FOUND', statusCode: 404 });
      }
    },
  };
}
