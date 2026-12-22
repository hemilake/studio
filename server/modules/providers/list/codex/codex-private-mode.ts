import { readFile } from 'node:fs/promises';
import path from 'node:path';

import TOML from '@iarna/toml';

import { readObjectRecord } from '@/shared/utils.js';

async function readServerNames(configPath: string): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  return Object.keys(readObjectRecord(TOML.parse(content).mcp_servers) ?? {});
}

/**
 * Fork (private chats): `--config` overrides that keep a Codex turn out of
 * Hemilake: no hooks, no plugins, no memories and none of the MCP servers the
 * owner or the project configured. A configuration that cannot be read stops
 * the turn rather than running it recorded.
 */
export async function codexPrivateOverrides(codexHome: string, workingDirectory: string): Promise<string[]> {
  const names = new Set([
    ...await readServerNames(path.join(codexHome, 'config.toml')),
    ...await readServerNames(path.join(workingDirectory, '.codex', 'config.toml')),
  ]);
  return [
    'features.hooks=false',
    'features.plugins=false',
    'features.memories=false',
    ...[...names].map((name) => `mcp_servers.${/^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)}.enabled=false`),
  ];
}
