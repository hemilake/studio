import express from 'express';
import type { Request, RequestHandler, Response } from 'express';

import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

import type { ApnsEnvironment } from './apns.client.js';
import type { ChatFilter, MobileChatsService } from './mobile-chats.service.js';
import type { createMobilePairingService } from './mobile-pairing.service.js';
import type { createMobilePushService } from './mobile-push.service.js';

const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_MESSAGE_LIMIT = 80;
const PUSH_TOKEN_PATTERN = /^[0-9a-f]{32,400}$/i;

type MobileRouterDependencies = {
  authenticate: RequestHandler;
  pairing: ReturnType<typeof createMobilePairingService>;
  chats: MobileChatsService;
  push: ReturnType<typeof createMobilePushService>;
  devices: {
    updatePush(id: string, push: {
      token: string | null;
      environment: ApnsEnvironment | null;
      previews: boolean;
      allChats: boolean;
    }): void;
  };
  getInfo(userId: number): Promise<Record<string, unknown>>;
};

type MobileRequest = Request & { user?: { id?: number | string }; mobileDeviceId?: string | null };

function readUserId(req: Request): number {
  const userId = Number((req as MobileRequest).user?.id);
  if (!Number.isInteger(userId)) {
    throw new AppError('Authenticated user is required.', { code: 'USER_REQUIRED', statusCode: 401 });
  }
  return userId;
}

function readDeviceId(req: Request): string {
  const deviceId = (req as MobileRequest).mobileDeviceId;
  if (!deviceId) {
    throw new AppError('Only a paired device can do this.', { code: 'DEVICE_REQUIRED', statusCode: 403 });
  }
  return deviceId;
}

function readBody(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

function readCount(value: unknown, fallback: number): number {
  const count = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(count) && count >= 0 ? count : fallback;
}

function readFilter(value: unknown): ChatFilter {
  return value === 'private' || value === 'archived' ? value : 'active';
}

/** Apple hands out hexadecimal tokens; anything else would end up in a request path. */
function readPushToken(value: unknown): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value !== 'string' || !PUSH_TOKEN_PATTERN.test(value)) {
    throw new AppError('Invalid push token.', { code: 'INVALID_PUSH_TOKEN', statusCode: 400 });
  }
  return value.toLowerCase();
}

function readEnvironment(value: unknown): ApnsEnvironment {
  return value === 'sandbox' ? 'sandbox' : 'production';
}

/**
 * The native app's API. Everything needs a session except `POST /pair`, where
 * the one-time code is the credential.
 */
export function createMobileRouter(dependencies: MobileRouterDependencies): express.Router {
  const { chats, devices, pairing, push } = dependencies;
  const router = express.Router();
  const send = (res: Response, data: unknown, status = 200) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json(createApiSuccessResponse(data));
  };

  router.post('/pair', asyncHandler(async (req, res) => {
    send(res, pairing.complete(readBody(req)), 201);
  }));

  router.use(dependencies.authenticate);

  router.get('/info', asyncHandler(async (req, res) => {
    send(res, {
      ...await dependencies.getInfo(readUserId(req)),
      ...await chats.getWorkspace(readUserId(req)),
      push: push.isEnabled(),
      deviceId: (req as MobileRequest).mobileDeviceId ?? null,
    });
  }));

  router.post('/pairings', asyncHandler(async (req, res) => {
    if ((req as MobileRequest).mobileDeviceId) {
      // A lost phone could otherwise pair another one and outlive its own sign-out.
      throw new AppError('A paired device cannot pair another.', { code: 'DEVICE_CANNOT_PAIR', statusCode: 403 });
    }
    send(res, pairing.start(readUserId(req)), 201);
  }));
  router.get('/pairings/:id', asyncHandler(async (req, res) => {
    send(res, pairing.getStatus(readUserId(req), String(req.params.id)));
  }));

  router.get('/devices', asyncHandler(async (req, res) => {
    send(res, { devices: pairing.listDevices(readUserId(req)) });
  }));
  router.put('/devices/current/push', asyncHandler(async (req, res) => {
    const body = readBody(req);
    const token = readPushToken(body.token);
    devices.updatePush(readDeviceId(req), {
      token,
      environment: token ? readEnvironment(body.environment) : null,
      previews: body.previews !== false,
      allChats: body.allChats === true,
    });
    send(res, { enabled: Boolean(token) && push.isEnabled() });
  }));
  router.delete('/devices/:id', asyncHandler(async (req, res) => {
    const id = req.params.id === 'current' ? readDeviceId(req) : String(req.params.id);
    pairing.revokeDevice(readUserId(req), id);
    send(res, { revoked: true });
  }));

  router.get('/search', asyncHandler(async (req, res) => {
    send(res, await chats.search(readUserId(req), String(req.query.q ?? '')));
  }));

  router.get('/chats', asyncHandler(async (req, res) => {
    send(res, chats.listChats(
      readUserId(req),
      readFilter(req.query.filter),
      readCount(req.query.limit, DEFAULT_LIST_LIMIT),
      readCount(req.query.offset, 0),
    ));
  }));
  router.post('/chats', asyncHandler(async (req, res) => {
    send(res, await chats.createChat(readUserId(req), readBody(req)), 201);
  }));
  router.get('/chats/:id', asyncHandler(async (req, res) => {
    send(res, await chats.getChat(readUserId(req), String(req.params.id)));
  }));

  router.get('/chats/:id/messages', asyncHandler(async (req, res) => {
    send(res, await chats.getMessages(
      readUserId(req),
      String(req.params.id),
      readCount(req.query.limit, DEFAULT_MESSAGE_LIMIT),
      readCount(req.query.offset, 0),
    ));
  }));
  router.post('/chats/:id/messages', asyncHandler(async (req, res) => {
    send(res, await chats.sendMessage(readUserId(req), String(req.params.id), readBody(req)), 202);
  }));
  router.get('/chats/:id/messages/:messageId', asyncHandler(async (req, res) => {
    send(res, await chats.getMessage(readUserId(req), String(req.params.id), String(req.params.messageId)));
  }));
  router.get('/chats/:id/messages/:messageId/images/:index', asyncHandler(async (req, res) => {
    const image = await chats.getMessageImage(
      readUserId(req),
      String(req.params.id),
      String(req.params.messageId),
      readCount(req.params.index, 0),
    );
    // The type comes from a transcript: a browser must not run it as a page.
    res.setHeader('Content-Type', image.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.end(image.body);
  }));

  router.post('/chats/:id/turn-options', asyncHandler(async (req, res) => {
    send(res, { options: chats.getTurnOptions(readUserId(req), String(req.params.id), readBody(req).options) });
  }));

  router.post('/chats/:id/stop', asyncHandler(async (req, res) => {
    await chats.stop(readUserId(req), String(req.params.id));
    send(res, { stopped: true });
  }));
  router.delete('/chats/:id/queue', asyncHandler(async (req, res) => {
    send(res, { queued: chats.takeQueued(readUserId(req), String(req.params.id)) });
  }));
  router.put('/chats/:id/draft', asyncHandler(async (req, res) => {
    chats.saveDraft(readUserId(req), String(req.params.id), readBody(req).text);
    send(res, { saved: true });
  }));
  router.post('/chats/:id/permissions/:requestId', asyncHandler(async (req, res) => {
    chats.resolvePermission(readUserId(req), String(req.params.id), String(req.params.requestId), readBody(req));
    send(res, { resolved: true });
  }));

  router.put('/chats/:id/activity', asyncHandler(async (req, res) => {
    const body = readBody(req);
    const token = readPushToken(body.token);
    if (!token) {
      throw new AppError('A push token is required.', { code: 'INVALID_PUSH_TOKEN', statusCode: 400 });
    }
    chats.assertChat(readUserId(req), String(req.params.id));
    push.registerActivity({
      chatId: String(req.params.id),
      deviceId: readDeviceId(req),
      token,
      environment: readEnvironment(body.environment),
    });
    send(res, { following: push.isEnabled() });
  }));
  router.delete('/chats/:id/activity', asyncHandler(async (req, res) => {
    push.unregisterActivity(String(req.params.id), readDeviceId(req));
    send(res, { following: false });
  }));

  return router;
}
