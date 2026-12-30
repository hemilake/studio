import { randomUUID } from 'node:crypto';

import { getConnection } from '@/modules/database/connection.js';

/**
 * One phone or tablet paired with Studio's native app (fork, docs/fork/mobile.md).
 *
 * The session token the app holds names this row, so revoking the row signs
 * that device out at once without touching the owner's other sessions.
 */
export type MobileDeviceRow = {
  id: string;
  user_id: number;
  name: string;
  model: string | null;
  app_version: string | null;
  push_token: string | null;
  push_environment: 'production' | 'sandbox' | null;
  /** 1 when notifications may carry the text of a reply; a private chat never does. */
  push_previews: number;
  /** 1 to hear about every chat's replies; 0 for only the turns a phone started. */
  push_all_chats: number;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
};

type MobileDevicePushSettings = {
  token: string | null;
  environment: 'production' | 'sandbox' | null;
  previews: boolean;
  allChats: boolean;
};

const COLUMNS = 'id, user_id, name, model, app_version, push_token, push_environment, push_previews, push_all_chats, created_at, last_seen_at, revoked_at';

export const mobileDevicesDb = {
  create(input: { userId: number; name: string; model: string | null; appVersion: string | null }): MobileDeviceRow {
    const id = randomUUID();
    getConnection().prepare(
      `INSERT INTO mobile_devices (id, user_id, name, model, app_version)
       VALUES (?, ?, ?, ?, ?)`
    ).run(id, input.userId, input.name, input.model, input.appVersion);
    return mobileDevicesDb.getActive(id)!;
  },

  getActive(id: string): MobileDeviceRow | null {
    const row = getConnection().prepare(
      `SELECT ${COLUMNS} FROM mobile_devices WHERE id = ? AND revoked_at IS NULL`
    ).get(id) as MobileDeviceRow | undefined;
    return row ?? null;
  },

  listActive(userId: number): MobileDeviceRow[] {
    return getConnection().prepare(
      `SELECT ${COLUMNS} FROM mobile_devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC`
    ).all(userId) as MobileDeviceRow[];
  },

  /** Devices a notification can reach. */
  listWithPush(userId: number): MobileDeviceRow[] {
    return mobileDevicesDb.listActive(userId).filter((device) => Boolean(device.push_token));
  },

  /** Writes at most once every five minutes, because every request calls it. */
  touch(id: string): void {
    getConnection().prepare(
      `UPDATE mobile_devices SET last_seen_at = CURRENT_TIMESTAMP
       WHERE id = ? AND last_seen_at < datetime('now', '-5 minutes')`
    ).run(id);
  },

  updatePush(id: string, push: MobileDevicePushSettings): void {
    const db = getConnection();
    db.transaction(() => {
      if (push.token) {
        // A reinstalled app pairs again and gets the same token: only its newest row may keep it.
        db.prepare('UPDATE mobile_devices SET push_token = NULL WHERE push_token = ? AND id <> ?').run(push.token, id);
      }
      db.prepare(
        `UPDATE mobile_devices
         SET push_token = ?, push_environment = ?, push_previews = ?, push_all_chats = ?
         WHERE id = ?`
      ).run(push.token, push.environment, push.previews ? 1 : 0, push.allChats ? 1 : 0, id);
    })();
  },

  /** Apple says this token no longer reaches an app. */
  forgetPushToken(token: string): void {
    getConnection().prepare('UPDATE mobile_devices SET push_token = NULL WHERE push_token = ?').run(token);
  },

  revoke(userId: number, id: string): boolean {
    return getConnection().prepare(
      `UPDATE mobile_devices SET revoked_at = CURRENT_TIMESTAMP, push_token = NULL
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
    ).run(id, userId).changes > 0;
  },
};
