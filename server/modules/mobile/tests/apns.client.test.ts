import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { createApnsClient, createProviderToken } from '../apns.client.js';

const { privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

test('the provider token is an ES256 token Apple can verify', () => {
  const token = createProviderToken({ keyId: 'KEY1234567', teamId: 'TEAM123456' }, createPrivateKey(privateKey), 1_800_000_000_500);
  const [header, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'ES256', kid: 'KEY1234567' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), { iss: 'TEAM123456', iat: 1_800_000_000 });
  assert.equal(verify(
    'sha256',
    Buffer.from(`${header}.${claims}`),
    { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  ), true);
});

test('requests carry the headers Apple asks for, and answers are told apart', async () => {
  const requests: Array<{ headers: http2.IncomingHttpHeaders; body: string }> = [];
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.on('data', (chunk) => { body += chunk; });
    stream.on('end', () => {
      requests.push({ headers, body });
      const token = String(headers[':path']).split('/').at(-1);
      if (token === 'gone') {
        stream.respond({ ':status': 410 });
        stream.end(JSON.stringify({ reason: 'Unregistered' }));
      } else if (token === 'busy') {
        stream.respond({ ':status': 429 });
        stream.end(JSON.stringify({ reason: 'TooManyRequests' }));
      } else {
        stream.respond({ ':status': 200 });
        stream.end();
      }
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = createApnsClient(
    { privateKey, keyId: 'KEY1234567', teamId: 'TEAM123456', topic: 'com.example.app' },
    { production: host, sandbox: host },
  );
  const base = { environment: 'production' as const, priority: 10 as const, expiresInSeconds: 60, payload: { aps: {} } };

  try {
    assert.deepEqual(await client.send({ ...base, token: 'ok', type: 'alert', collapseId: 'chat-1' }), { status: 'sent', reason: null });
    assert.deepEqual(await client.send({ ...base, token: 'gone', type: 'liveactivity' }), { status: 'dead-token', reason: 'Unregistered' });
    assert.deepEqual(await client.send({ ...base, token: 'busy', type: 'alert' }), { status: 'failed', reason: 'TooManyRequests' });
    assert.equal(requests[0].headers['apns-topic'], 'com.example.app');
    assert.equal(requests[0].headers['apns-collapse-id'], 'chat-1');
    assert.match(String(requests[0].headers.authorization), /^bearer .+\..+\..+$/);
    assert.equal(requests[1].headers['apns-topic'], 'com.example.app.push-type.liveactivity');
    assert.equal(requests[1].headers['apns-push-type'], 'liveactivity');
  } finally {
    client.close();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
  }
  assert.equal((await client.send({ ...base, token: 'ok', type: 'alert' })).status, 'failed');
  client.close();
});
