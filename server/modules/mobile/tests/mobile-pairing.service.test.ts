import assert from 'node:assert/strict';
import test from 'node:test';

import type { MobileDeviceRow } from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';

import { createMobilePairingService } from '../mobile-pairing.service.js';

function createHarness() {
  let clock = Date.parse('2026-12-26T10:00:00.000Z');
  let ids = 0;
  const rows: MobileDeviceRow[] = [];
  const service = createMobilePairingService({
    devices: {
      create: (input) => {
        const row: MobileDeviceRow = {
          id: `device-${rows.length + 1}`,
          user_id: input.userId,
          name: input.name,
          model: input.model,
          app_version: input.appVersion,
          push_token: null,
          push_environment: null,
          push_previews: 1,
          push_all_chats: 0,
          created_at: '2026-12-26 10:00:00',
          last_seen_at: '2026-12-26 10:00:00',
          revoked_at: null,
        };
        rows.push(row);
        return row;
      },
      listActive: (userId) => rows.filter((row) => row.user_id === userId && !row.revoked_at),
      revoke: (userId, id) => {
        const row = rows.find((candidate) => candidate.id === id && candidate.user_id === userId && !candidate.revoked_at);
        if (row) {
          row.revoked_at = 'now';
        }
        return Boolean(row);
      },
    },
    getUser: (userId) => (userId === 1 ? { id: 1, username: 'owner' } : null),
    generateDeviceToken: (user, deviceId) => `token:${user.id}:${deviceId}`,
    createId: () => `pairing-${ids += 1}`,
    now: () => clock,
  });
  return { service, rows, advance: (ms: number) => { clock += ms; } };
}

function hasCode(code: string) {
  return (error: unknown) => error instanceof AppError && error.code === code;
}

test('a code pairs one phone, once, and the page that shows it learns which', () => {
  const { service } = createHarness();
  const pairing = service.start(1);
  assert.match(pairing.code, /^[2-9A-HJKMNP-TV-Z]{10}$/);
  assert.equal(service.getStatus(1, pairing.id).status, 'pending');

  const typed = `${pairing.code.slice(0, 5).toLowerCase()}-${pairing.code.slice(5)}`;
  const result = service.complete({ code: typed, device: { name: '  Pablo’s   iPhone ', model: 'iPhone18,2', appVersion: '1.0' } });
  assert.equal(result.token, 'token:1:device-1');
  assert.equal(result.device.name, 'Pablo’s iPhone');
  assert.equal(result.device.createdAt, '2026-12-26T10:00:00Z');
  assert.equal(service.getStatus(1, pairing.id).device?.id, 'device-1');

  assert.throws(() => service.complete({ code: pairing.code }), hasCode('PAIRING_CODE_INVALID'));
});

test('a code dies after five minutes and only its owner can watch it', () => {
  const { service, advance } = createHarness();
  const pairing = service.start(1);
  assert.equal(service.getStatus(2, pairing.id).status, 'expired');
  advance(5 * 60 * 1000);
  assert.throws(() => service.complete({ code: pairing.code }), hasCode('PAIRING_CODE_INVALID'));
  assert.equal(service.getStatus(1, pairing.id).status, 'expired');
});

test('guessing is stopped, even with the right code, until a minute passes', () => {
  const { service, advance } = createHarness();
  const pairing = service.start(1);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.throws(() => service.complete({ code: 'WRONG' }), hasCode('PAIRING_CODE_INVALID'));
  }
  assert.throws(() => service.complete({ code: pairing.code }), hasCode('PAIRING_RATE_LIMITED'));
  advance(61_000);
  assert.equal(service.complete({ code: pairing.code }).device.name, 'iPhone');
});

test('a device can be signed out only by its owner', () => {
  const { service } = createHarness();
  service.complete({ code: service.start(1).code });
  assert.throws(() => service.revokeDevice(2, 'device-1'), hasCode('DEVICE_NOT_FOUND'));
  service.revokeDevice(1, 'device-1');
  assert.deepEqual(service.listDevices(1), []);
});
