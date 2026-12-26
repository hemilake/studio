import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ApnsConfig } from '../apns.client.js';
import { createApnsClient } from '../apns.client.js';
import { createApnsKeyring } from '../apns-key.js';

const { privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function createHarness(t: test.TestContext, env: NodeJS.ProcessEnv = {}) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'apns-key-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const configs: ApnsConfig[] = [];
  const keyring = createApnsKeyring(
    { CLOUDCLI_APNS_KEY_FILE: folder, CLOUDCLI_APNS_TEAM_ID: 'TEAM123456', ...env },
    (config) => { configs.push(config); return createApnsClient(config); },
  );
  return { folder, configs, keyring };
}

test('a key dropped in the folder is used without a restart, with the ID in its name', (t) => {
  const { folder, configs, keyring } = createHarness(t);
  assert.equal(keyring.current(), null);
  writeFileSync(path.join(folder, 'notes.txt'), 'not a key');
  assert.equal(keyring.current(), null);

  writeFileSync(path.join(folder, 'AuthKey_ABC1234567.p8'), privateKey);
  const client = keyring.current();
  assert.ok(client);
  assert.equal(keyring.current(), client);
  assert.deepEqual(configs, [{ privateKey, keyId: 'ABC1234567', teamId: 'TEAM123456', topic: 'com.hemilake.studio' }]);
});

test('a file that is not a key turns notifications off and is reported once', (t) => {
  const { folder, keyring } = createHarness(t);
  const errors = t.mock.method(console, 'error', () => {});
  writeFileSync(path.join(folder, 'AuthKey_BAD0000000.p8'), 'garbage');
  assert.equal(keyring.current(), null);
  assert.equal(keyring.current(), null);
  assert.equal(errors.mock.callCount(), 1);
});

test('without a team there is nothing to look for', (t) => {
  const { folder, keyring } = createHarness(t, { CLOUDCLI_APNS_TEAM_ID: '' });
  writeFileSync(path.join(folder, 'AuthKey_ABC1234567.p8'), privateKey);
  assert.equal(keyring.current(), null);
});
