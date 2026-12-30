import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import { WebSocket } from 'ws';

type Json = { success?: boolean; code?: string; data?: any; error?: any };

/**
 * The whole path a phone takes, on a real database: pair, use the token, be
 * signed out. Modules load after DATABASE_PATH points at the test's own file,
 * because the auth module reads its secret from the database on import.
 */
test('a phone pairs, uses its own token, and loses it when it is signed out', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mobile-routes-'));
  const previous = { database: process.env.DATABASE_PATH, secret: process.env.JWT_SECRET };
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  process.env.JWT_SECRET = 'test-secret';

  const database = await import('@/modules/database/index.js');
  database.closeConnection();
  await database.initializeDatabase();
  const auth = await import('@/modules/auth/index.js');
  const { mobileRoutes } = await import('../index.js');
  const { createWebSocketServer } = await import('@/modules/websocket/index.js');

  const workspace = path.join(directory, 'chat');
  database.projectsDb.createProjectPath(workspace, 'Chat');
  const user = database.userDb.createUser('owner', 'hash') as { id: number; username: string };
  database.userPreferencesDb.savePreferences(user.id, { chatWorkspacePath: workspace });

  const app = express();
  app.use(express.json());
  app.use('/api/mobile', mobileRoutes);
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({ success: false, error: { code: error.code, message: error.message } });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  const sockets = createWebSocketServer(server, {
    verifyClient: { isPlatform: false, authenticateWebSocket: auth.authenticateWebSocket },
    chat: { runtime: {} },
    shell: {},
    getPluginPort: () => null,
  } as never);
  const connect = async (token: string): Promise<WebSocket> => {
    const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws?token=${token}`);
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    return socket;
  };
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mobile`;
  const call = async (method: string, url: string, token?: string, body?: unknown): Promise<{ status: number; body: Json }> => {
    const response = await fetch(`${origin}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Json };
  };

  context.after(async () => {
    sockets.clients.forEach((socket) => socket.terminate());
    await new Promise((resolve) => { server.close(resolve); });
    database.closeConnection();
    for (const [key, value] of [['DATABASE_PATH', previous.database], ['JWT_SECRET', previous.secret]] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await rm(directory, { recursive: true, force: true });
  });

  const browser = auth.generateToken(user);
  assert.equal((await call('GET', '/info')).status, 401);
  assert.equal((await call('POST', '/pair', undefined, { code: 'NOPE' })).status, 401);

  const pairing = (await call('POST', '/pairings', browser)).body.data;
  const paired = await call('POST', '/pair', undefined, { code: pairing.code, device: { name: 'iPhone', model: 'iPhone18,2' } });
  assert.equal(paired.status, 201);
  const phone = paired.body.data.token as string;
  const deviceId = paired.body.data.device.id as string;
  assert.equal((await call('GET', `/pairings/${pairing.id}`, browser)).body.data.status, 'paired');

  const pairedByPhone = await call('POST', '/pairings', phone);
  assert.equal(pairedByPhone.status, 403);
  assert.equal(pairedByPhone.body.error.code, 'DEVICE_CANNOT_PAIR');

  const info = (await call('GET', '/info', phone)).body.data;
  assert.equal(info.api, 1);
  assert.equal(info.deviceId, deviceId);
  assert.equal(info.chat.path, workspace);
  assert.equal(info.push, false);

  database.sessionsDb.createAppSession('chat-a', 'claude', workspace, 'First chat');
  database.sessionsDb.createAppSession('chat-p', 'claude', workspace, 'Quiet chat', true);
  database.sessionsDb.createAppSession('elsewhere', 'claude', path.join(directory, 'work'), 'Not a chat');
  const ids = async (filter: string) => (await call('GET', `/chats?filter=${filter}`, phone)).body.data.chats
    .map((chat: { id: string }) => chat.id).sort();
  assert.deepEqual(await ids('active'), ['chat-a']);
  assert.deepEqual(await ids('private'), ['chat-p']);
  assert.deepEqual(await ids('archived'), []);
  assert.equal((await call('GET', '/chats/elsewhere', phone)).status, 404);

  assert.equal((await call('PUT', '/devices/current/push', phone, { token: '../../evil' })).status, 400);
  assert.equal((await call('PUT', '/devices/current/push', browser, { token: 'ab'.repeat(32) })).status, 403);
  assert.equal((await call('PUT', '/devices/current/push', phone, { token: 'AB'.repeat(32), environment: 'sandbox', previews: false })).status, 200);
  const row = database.mobileDevicesDb.listWithPush(user.id)[0];
  assert.deepEqual(
    [row.push_token, row.push_environment, row.push_previews, row.push_all_chats],
    ['ab'.repeat(32), 'sandbox', 0, 0],
  );
  // A reinstalled app pairs again with the same Apple token: only the new row keeps it.
  const second = database.mobileDevicesDb.create({ userId: user.id, name: 'iPhone', model: null, appVersion: null });
  database.mobileDevicesDb.updatePush(second.id, { token: 'ab'.repeat(32), environment: 'sandbox', previews: true, allChats: true });
  assert.deepEqual(database.mobileDevicesDb.listWithPush(user.id).map((device) => device.id), [second.id]);

  assert.deepEqual(auth.authenticateWebSocket(phone), { userId: user.id, username: 'owner', deviceId });
  const [phoneSocket, browserSocket] = [await connect(phone), await connect(browser)];
  const hungUp = new Promise((resolve) => { phoneSocket.once('close', resolve); });
  assert.equal((await call('DELETE', `/devices/${deviceId}`, browser)).status, 200);
  await hungUp;
  assert.equal(browserSocket.readyState, WebSocket.OPEN);
  const refused = await call('GET', '/info', phone);
  assert.equal(refused.status, 401);
  assert.equal(refused.body.code, 'AUTH_DEVICE_REVOKED');
  assert.equal(auth.authenticateWebSocket(phone), null);
  assert.equal((await call('GET', '/info', browser)).status, 200);
});
