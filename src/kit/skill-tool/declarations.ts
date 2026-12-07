import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv from 'ajv';
import { parse } from 'yaml';
import { PluginCapabilityPolicy } from '../../plugins/core/capability-policy.js';
import { loadPluginManifestFromDir, type PluginManifest } from '../../plugins/core/manifest.js';
import type { LoadedTool, Tool } from './contract.js';

const repo = resolve(import.meta.dir, '../../..');
const yaml = (path: string): unknown => parse(readFileSync(path, 'utf8'));

type Policy = {
  probe_timeout_s: number;
  step_timeout_s: number;
  stdout_max_bytes: number;
  inherit_env: string[];
  deny_patterns: Record<string, { target: 'key' | 'value'; pattern: string; reason: string }>;
};

export function skillTools(stateRoot?: string) {
  const { listInstalledPlugins } = require('../../plugins/install/plugin-install.js') as typeof import('../../plugins/install/plugin-install.js');
  const policy = yaml(join(repo, 'graphs/policies/skill-tool.yaml')) as Policy;
  const ajv = new Ajv({ strictRequired: false });
  const declaration = ajv.compile<Tool>(yaml(join(repo, 'graphs/_schema/tool.v1.schema.yaml')) as object);
  const tools = new Map<string, LoadedTool>();
  const sources = [{ path: repo, name: null }, ...listInstalledPlugins(stateRoot)];
  const capability = new PluginCapabilityPolicy();
  for (const source of sources) {
    const dir = join(source.path, 'graphs/tools');
    if (!existsSync(dir)) continue;
    const manifest: PluginManifest | null = source.name
      ? loadPluginManifestFromDir(source.path, { id: source.name, allowClaudeManifest: true }).manifest : null;
    for (const file of readdirSync(dir).sort().filter(name => name.endsWith('.tool.yaml'))) {
      try {
        const tool = yaml(join(dir, file));
        if (!declaration(tool) || file !== tool.id + '.tool.yaml') throw new Error();
        if (tools.has(tool.id)) throw new Error();
        if ('adapter' in tool) {
          // Installed declarations use the existing process and secret capability checks.
          if (source.name !== null || tool.id !== 'bookforge') throw new Error();
        } else {
          const ids = tool.steps.map(step => step.id);
          if (new Set(ids).size !== ids.length) throw new Error();
          if (Object.keys(tool.secret_env ?? {}).some(name => !tool.secrets?.includes(name))) throw new Error();
          const secretNames = tool.secrets?.map(name => tool.secret_env?.[name] ?? name) ?? [];
          if (tool.steps.some(step => secretNames.some(name => Object.hasOwn(step.env ?? {}, name)))) throw new Error();
          for (const probe of tool.probe) {
            if ('cmd' in probe && probe.expect) new RegExp(probe.expect, 'u');
          }
        }
        const fence = (tool.input.deny_patterns ?? []).map(name => {
          const rule = Object.hasOwn(policy.deny_patterns, name) && policy.deny_patterns[name];
          if (!rule) throw new Error();
          return { target: rule.target, regex: new RegExp(rule.pattern, 'iu'), reason: rule.reason };
        });
        let approval: string | undefined;
        if (manifest && !('adapter' in tool)) {
          const ctx = { pluginId: manifest.id, source: 'installed' as const, capabilities: manifest.capabilities };
          const commands = [
            ...tool.probe.flatMap(probe => 'cmd' in probe ? [probe.cmd] : []),
            ...tool.steps.map(step => step.cmd),
          ];
          if (commands.some(([command]) => !capability.canSpawnProcess(ctx, { command, cwd: dir }).ok)) {
            approval = 'approval:process';
          } else if (tool.secrets?.some(name => !manifest.capabilities.some(cap => cap.kind === `secret:${name}`))) {
            approval = 'approval:secret';
          }
        }
        tools.set(tool.id, { tool, validate: ajv.compile(tool.input.schema), fence, approval });
      } catch {
        throw new Error(`Invalid or duplicate tool declaration: ${file}`);
      }
    }
  }
  return { tools, policy, stateRoot };
}
