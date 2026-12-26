// @ts-nocheck -- JWT request augmentation is narrowed by Auth route contracts.
import jwt from 'jsonwebtoken';

import { IS_PLATFORM } from '@/shared/utils.js';

import { userDb, appConfigDb, mobileDevicesDb } from '../database/index.js';

// Use env var if set, otherwise auto-generate a unique secret per installation
const JWT_SECRET = process.env.JWT_SECRET || appConfigDb.getOrCreateJwtSecret();

// Optional API key middleware
const validateApiKey = (req, res, next) => {
  // Skip API key validation if not configured
  if (!process.env.API_KEY) {
    return next();
  }
  
  const apiKey = req.headers['x-api-key'];
  if (apiKey !== process.env.API_KEY) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
};

const logAuthRejection = (req, reason) => {
  console.warn(
    `[auth] 401 ${reason} ${req.method} ${req.originalUrl?.split('?')[0]} host=${req.headers.host} cf-ray=${req.headers['cf-ray'] || '-'}`,
  );
};

// Fork (mobile app): a paired phone's token names its device and lasts longer,
// because revoking the device ends it at once.
const DEVICE_TOKEN_LIFETIME = '90d';

const isDeviceAllowed = (decoded) => {
  if (!decoded.deviceId) {
    return true;
  }
  const device = mobileDevicesDb.getActive(decoded.deviceId);
  if (!device || device.user_id !== Number(decoded.userId)) {
    return false;
  }
  mobileDevicesDb.touch(device.id);
  return true;
};

// JWT authentication middleware
const authenticateToken = async (req, res, next) => {
  // Platform mode:  use single database user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (!user) {
        return res.status(500).json({ error: 'Platform mode: No user found in database' });
      }
      req.user = user;
      return next();
    } catch (error) {
      console.error('Platform mode error:', error);
      return res.status(500).json({ error: 'Platform mode: Failed to fetch user' });
    }
  }

  // Normal OSS JWT validation
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  // Also check query param for SSE endpoints (EventSource can't set headers)
  if (!token && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    logAuthRejection(req, 'no-token');
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Access denied. No token provided.',
      code: 'AUTH_TOKEN_INVALID',
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });

    // Verify user still exists and is active
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      logAuthRejection(req, `user-not-found:${decoded.userId}`);
      res.setHeader('X-Auth-Error', 'invalid-token');
      return res.status(401).json({
        error: 'Invalid token. User not found.',
        code: 'AUTH_TOKEN_INVALID',
      });
    }

    if (!isDeviceAllowed(decoded)) {
      logAuthRejection(req, 'device-revoked');
      res.setHeader('X-Auth-Error', 'device-revoked');
      return res.status(401).json({
        error: 'This device was signed out of Studio.',
        code: 'AUTH_DEVICE_REVOKED',
      });
    }

    // Auto-refresh: if token is past halfway through its lifetime, issue a new one
    if (decoded.exp && decoded.iat) {
      const now = Math.floor(Date.now() / 1000);
      const halfLife = (decoded.exp - decoded.iat) / 2;
      if (now > decoded.iat + halfLife) {
        const newToken = generateToken(user, decoded.deviceId);
        res.setHeader('X-Refreshed-Token', newToken);
      }
    }

    req.user = user;
    req.mobileDeviceId = decoded.deviceId ?? null;
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      logAuthRejection(req, 'expired');
      res.setHeader('X-Auth-Error', 'session-expired');
      return res.status(401).json({
        error: 'Session expired. Please log in again.',
        code: 'AUTH_TOKEN_EXPIRED',
      });
    }

    logAuthRejection(req, `verify-failed:${error instanceof Error ? error.message : String(error)}`);
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Invalid token',
      code: 'AUTH_TOKEN_INVALID',
    });
  }
};

// Generate JWT token. `deviceId` ties it to one paired phone (fork, mobile app).
const generateToken = (user, deviceId = '') => {
  return jwt.sign(
    {
      userId: user.id,
      username: user.username,
      ...(deviceId ? { deviceId } : {})
    },
    JWT_SECRET,
    { expiresIn: deviceId ? DEVICE_TOKEN_LIFETIME : '7d' }
  );
};

// WebSocket authentication function
const authenticateWebSocket = (token) => {
  // Platform mode: bypass token validation, return first user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (user) {
        return { id: user.id, userId: user.id, username: user.username };
      }
      return null;
    } catch (error) {
      console.error('Platform mode WebSocket error:', error);
      return null;
    }
  }

  // Normal OSS JWT validation
  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    // Verify user actually exists in database (matches REST authenticateToken behavior)
    const user = userDb.getUserById(decoded.userId);
    if (!user || !isDeviceAllowed(decoded)) {
      return null;
    }
    return { userId: user.id, username: user.username, deviceId: decoded.deviceId ?? null };
  } catch (error) {
    if (!(error instanceof jwt.TokenExpiredError)) {
      console.warn(
        'WebSocket token verification failed:',
        error instanceof Error ? error.message : String(error),
      );
    }
    return null;
  }
};

export {
  validateApiKey,
  authenticateToken,
  generateToken,
  authenticateWebSocket,
  JWT_SECRET
};
