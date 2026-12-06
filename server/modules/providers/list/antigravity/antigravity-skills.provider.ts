import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkill, ProviderSkillListOptions, ProviderSkillSource } from '@/shared/types.js';

/** Where AGY keeps the user's configuration: MCP servers, skills and plugins. */
function resolveAgyConfigDir(): string {
  return path.join(os.homedir(), '.gemini', 'config');
}

/** Antigravity skill filesystem adapter used by shared skill routes. */
export class AntigravitySkillsProvider extends SkillsProvider {
  /** Initializes the shared skill adapter with the Antigravity provider id. */
  constructor() {
    super('antigravity');
  }

  /**
   * The roots AGY discovers skills in: the workspace's `.agents/skills`, the
   * user's `~/.gemini/config/skills` and the shared `~/.agents/skills`, then the
   * skills of each installed plugin, which AGY names `<plugin>:<skill>`.
   */
  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const configDir = resolveAgyConfigDir();
    const sources: ProviderSkillSource[] = [
      {
        scope: 'project',
        rootDir: path.join(workspacePath, '.agents', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(configDir, 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(os.homedir(), '.agents', 'skills'),
        commandPrefix: '/',
      },
    ];

    let pluginNames: string[] = [];
    try {
      const entries = await readdir(path.join(configDir, 'plugins'), { withFileTypes: true });
      pluginNames = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    } catch {
      // No plugins installed.
    }
    for (const pluginName of pluginNames) {
      sources.push({
        scope: 'plugin',
        rootDir: path.join(configDir, 'plugins', pluginName, 'skills'),
        commandForSkill: (skillName) => `/${pluginName}:${skillName}`,
        pluginName,
        pluginId: pluginName,
      });
    }
    return sources;
  }

  /** Lists skills once per command: the first root that has a name wins, as in AGY. */
  async listSkills(options?: ProviderSkillListOptions): Promise<ProviderSkill[]> {
    const seen = new Set<string>();
    return (await super.listSkills(options)).filter((skill) => {
      if (seen.has(skill.command)) {
        return false;
      }
      seen.add(skill.command);
      return true;
    });
  }

  /** Returns the user-level root used by global skill installation. */
  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(resolveAgyConfigDir(), 'skills'),
      commandPrefix: '/',
    };
  }
}
