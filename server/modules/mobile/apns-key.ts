import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { createApnsClient } from './apns.client.js';

const DEFAULT_TOPIC = 'com.hemilake.studio';
/** The name Apple gives the file it lets you download once. */
const KEY_FILE_NAME = /^AuthKey_([A-Z0-9]+)\.p8$/;

type ApnsClient = ReturnType<typeof createApnsClient>;

/** The key file to use. For a folder, the newest key in it. */
function findKeyFile(location: string): string | null {
  const stats = statSync(location, { throwIfNoEntry: false });
  if (!stats?.isDirectory()) {
    return stats ? location : null;
  }
  const files = readdirSync(location)
    .filter((name) => KEY_FILE_NAME.test(name))
    .map((name) => path.join(location, name));
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
}

/**
 * Reads the Apple push key named by the environment. A key that is not there yet is
 * looked for again on each call, so it can be added while Studio runs.
 */
export function createApnsKeyring(env: NodeJS.ProcessEnv, connect: (...args: Parameters<typeof createApnsClient>) => ApnsClient = createApnsClient) {
  let client: ApnsClient | null = null;
  let rejected: string | null = null;

  return {
    current(): ApnsClient | null {
      const location = env.CLOUDCLI_APNS_KEY_FILE;
      const teamId = env.CLOUDCLI_APNS_TEAM_ID;
      if (client || !location || !teamId) {
        return client;
      }
      let file: string | null = null;
      try {
        file = findKeyFile(location);
        if (!file || file === rejected) {
          return null;
        }
        const keyId = env.CLOUDCLI_APNS_KEY_ID || KEY_FILE_NAME.exec(path.basename(file))?.[1];
        if (!keyId) {
          throw new Error('CLOUDCLI_APNS_KEY_ID is not set and the file is not named AuthKey_<id>.p8');
        }
        client = connect({ privateKey: readFileSync(file, 'utf8'), keyId, teamId, topic: env.CLOUDCLI_APNS_TOPIC || DEFAULT_TOPIC });
      } catch (error) {
        // Studio works without notifications; a bad key must not stop it, nor fill the log.
        rejected = file;
        console.error('[Mobile] The Apple push key could not be read: notifications are off', error);
      }
      return client;
    },

    close(): void {
      client?.close();
      client = null;
    },
  };
}
