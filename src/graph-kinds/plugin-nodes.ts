import { readFileSync, realpathSync } from 'fs';
import { isAbsolute, relative, resolve } from 'path';
import { parse } from 'yaml';
import type { PluginManifest } from '../plugins/core/manifest.js';
import { isNodeKindAudience, registerNodeKind, type GraphKind, type NodeKindAudience, type NodeKindEgressPolicy, type NodeKindRun } from './registry.js';

export interface PluginNodeLoadResult {
  errors: string[];
}

function parseRunSpec(raw: unknown): NodeKindRun {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('run must be an object');
  const spec = raw as Record<string, unknown>;
  if (Object.keys(spec).length !== 1 || !['bash', 'http', 'skill', 'mcp', 'cft', 'code'].some((key) => key in spec)) {
    throw new Error('run must contain exactly one bash, http, skill, mcp, cft or code executor');
  }
  if ('code' in spec) {
    const code = spec.code;
    if (!code || typeof code !== 'object' || Array.isArray(code)
      || typeof (code as Record<string, unknown>).lang !== 'string'
      || typeof (code as Record<string, unknown>).file !== 'string') {
      throw new Error('code run requires lang and file (inline code is forbidden)');
    }
  }
  if ('mcp' in spec) {
    const mcp = spec.mcp;
    if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)
      || typeof (mcp as Record<string, unknown>).server !== 'string'
      || typeof (mcp as Record<string, unknown>).tool !== 'string') {
      throw new Error('mcp run requires server and tool');
    }
  }
  if ('cft' in spec) {
    const cft = spec.cft;
    if (!cft || typeof cft !== 'object' || Array.isArray(cft)
      || typeof (cft as Record<string, unknown>).method !== 'string'
      || !(cft as Record<string, unknown>).method) {
      throw new Error('cft run requires method');
    }
  }
  return spec as NodeKindRun;
}

function parseEgressPolicy(raw: unknown): NodeKindEgressPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('egress must be an object with hosts');
  const hosts = (raw as Record<string, unknown>).hosts;
  if (!Array.isArray(hosts) || !hosts.every((host) => typeof host === 'string' && host.trim().length > 0)) {
    throw new Error('egress.hosts must be an array of non-empty host patterns');
  }
  return { hosts: hosts.map((host) => host.trim().toLowerCase()) };
}

function parseSecretsList(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.every((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
    throw new Error('secrets must be an array of valid secret names');
  }
  return [...new Set(raw)];
}

/** Load declarative node kinds independently: a broken YAML cannot hide a sibling definition. */
export function loadPluginNodes(pluginDir: string, manifest: PluginManifest): PluginNodeLoadResult {
  const result: PluginNodeLoadResult = { errors: [] };
  for (const path of manifest.contributes.nodes ?? []) {
    try {
      const root = realpathSync(pluginDir);
      const file = realpathSync(resolve(root, path));
      const rel = relative(root, file);
      if (!path.startsWith('./') || !rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
        throw new Error('node path must remain inside the plugin dir');
      }
      const raw: unknown = parse(readFileSync(file, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('node must be an object');
      const node = raw as Record<string, unknown>;
      if (typeof node.kind !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(node.kind)) {
        throw new Error('kind must be a kebab-case name');
      }
      if (node.graph !== 'workflow' && node.graph !== 'harness') throw new Error('graph must be workflow or harness');
      if (!node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs)
        || (node.inputs as Record<string, unknown>).type !== 'object') {
        throw new Error('inputs must be an object schema');
      }
      let run: NodeKindRun | undefined;
      if (node.graph === 'workflow') {
        run = parseRunSpec(node.run);
      } else if (node.run !== undefined) {
        run = parseRunSpec(node.run);
      }
      const egress = node.egress !== undefined ? parseEgressPolicy(node.egress) : undefined;
      const secrets = node.secrets !== undefined ? parseSecretsList(node.secrets) : undefined;
      // WEAVE-PALETTE-NO-HQ-KITS-1213 — `audience: hq` keeps an operating-organization node out of a normal palette.
      if (node.audience !== undefined && !isNodeKindAudience(node.audience)) throw new Error('audience must be product or hq');
      const audience = node.audience as NodeKindAudience | undefined;
      const kind = `${manifest.id}:${node.kind}`;
      const registration = registerNodeKind({
        graph: node.graph as GraphKind,
        kind,
        plugin: manifest.id,
        description: typeof node.description === 'string' ? node.description : '',
        schema: node.inputs as Record<string, unknown>,
        core: false,
        ...(run ? { run } : {}),
        ...(egress ? { egress } : {}),
        ...(secrets ? { secrets } : {}),
        ...(audience ? { audience } : {}),
      });
      if (!registration.ok) throw new Error(`node ${kind} rejected: ${registration.reason}`);
    } catch (err) {
      result.errors.push(`${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}
