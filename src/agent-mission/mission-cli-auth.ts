import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resolveStaticLeaseCopy, staticLeaseCopyPath, type ActiveStaticLease } from '../secret/static-lease-consumer.js';

/**
 * MISSION-LEASE-NATIVE: a codex / claude mission hand authenticates with the host's native subscription login first and an
 * `eln secret` static lease only when that host has no native login (policy = graphs/policies/mission-cli-auth.yaml).
 * The native probe reads key presence only, never a credential value.
 */
export type MissionCliAgent = 'codex' | 'claude' | 'grok';

interface NativeProbe { dirEnv: string; dirDefault: string; file: string; requireAny: readonly string[] }
/** lease = null → subscription login only (grok: MISSION-AGENT-GROK — no API-key door, no shadow billing path). */
interface AgentAuthPolicy { native: readonly NativeProbe[]; lease: { item: string; env: string } | null }
export interface MissionCliAuthPolicy { order: readonly ('native' | 'lease')[]; agents: Record<MissionCliAgent, AgentAuthPolicy> }

export const MISSION_CLI_AUTH_POLICY_PATH = fileURLToPath(new URL('../../graphs/policies/mission-cli-auth.yaml', import.meta.url));

export class MissionLeaseMissingError extends Error {}

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new Error(`mission-cli-auth policy: ${what} must be a string`);
  return v;
};

export function loadMissionCliAuthPolicy(path = MISSION_CLI_AUTH_POLICY_PATH): MissionCliAuthPolicy {
  const raw = parseYaml(readFileSync(path, 'utf8')) as { order?: unknown; agents?: Record<string, { native?: unknown; lease?: { item?: unknown; env?: unknown } }> } | null;
  const order = Array.isArray(raw?.order) ? raw.order.filter((s): s is 'native' | 'lease' => s === 'native' || s === 'lease') : [];
  if (!order.length) throw new Error('mission-cli-auth policy: order must list native and/or lease');
  const agent = (name: MissionCliAgent): AgentAuthPolicy => {
    const a = raw?.agents?.[name];
    const noLease = name === 'grok';
    if (!a?.lease && !noLease) throw new Error(`mission-cli-auth policy: agents.${name}.lease is required`);
    if (noLease && a?.lease) throw new Error('mission-cli-auth policy: agents.grok.lease must be absent (subscription only)');
    const native = (Array.isArray(a?.native) ? a.native : []).map((p: Record<string, unknown>, i: number) => ({
      dirEnv: str(p.dir_env, `agents.${name}.native[${i}].dir_env`),
      dirDefault: str(p.dir_default, `agents.${name}.native[${i}].dir_default`),
      file: str(p.file, `agents.${name}.native[${i}].file`),
      requireAny: Array.isArray(p.require_any) ? p.require_any.filter((k): k is string => typeof k === 'string') : [],
    }));
    return { native, lease: a?.lease ? { item: str(a.lease.item, `agents.${name}.lease.item`), env: str(a.lease.env, `agents.${name}.lease.env`) } : null };
  };
  return { order, agents: { codex: agent('codex'), claude: agent('claude'), grok: agent('grok') } };
}

function hasKey(value: unknown, dotted: string): boolean {
  // '*' = any top-level entry with a non-empty value (grok keys its login by auth-server origin · only presence is read)
  if (dotted === '*') return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value as Record<string, unknown>).some((v) => hasKey({ v }, 'v'));
  let cur: unknown = value;
  for (const part of dotted.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return false;
    cur = (cur as Record<string, unknown>)[part];
  }
  if (typeof cur === 'string') return cur.length > 0;
  if (cur && typeof cur === 'object') return Object.keys(cur).length > 0;
  return cur !== undefined && cur !== null && cur !== false;
}

/** The probe file that proves a native subscription login for this CLI, or undefined. */
export function findNativeCliLogin(agent: MissionCliAgent, env: Readonly<Record<string, string | undefined>>, policy = loadMissionCliAuthPolicy()): string | undefined {
  for (const probe of policy.agents[agent].native) {
    const dir = env[probe.dirEnv] || (env.HOME ? join(env.HOME, probe.dirDefault) : undefined);
    if (!dir) continue;
    const path = join(dir, probe.file);
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
      if (probe.requireAny.some((k) => hasKey(parsed, k))) return path;
    } catch { /* absent or unreadable = not this probe */ }
  }
  return undefined;
}

export type MissionCliAuth =
  | { kind: 'native'; probe: string }
  | { kind: 'lease'; envName: string; value: string; lease: ActiveStaticLease };

/** Native login → no key · else an active lease · else MissionLeaseMissingError (expired/revoked → StaticLeaseExpiredError). */
export function resolveMissionCliAuth(root: string, agent: MissionCliAgent, env: Readonly<Record<string, string | undefined>>, policy = loadMissionCliAuthPolicy()): MissionCliAuth {
  const leasePolicy = policy.agents[agent].lease;
  for (const step of policy.order) {
    if (step === 'native') {
      const probe = findNativeCliLogin(agent, env, policy);
      if (probe) return { kind: 'native', probe };
    } else if (leasePolicy) {
      const { item, env: envName } = leasePolicy;
      const cacheName = item.toLowerCase();
      const lease = resolveStaticLeaseCopy(cacheName, { roots: [root], cacheFilePath: staticLeaseCopyPath(root, cacheName) });
      if (lease) return { kind: 'lease', envName, ...lease };
    }
  }
  if (!leasePolicy) throw new MissionLeaseMissingError(`This host has no native ${agent} subscription login — run \`${agent} login\` on the host (${agent} missions never use an API key).`);
  throw new MissionLeaseMissingError(`Missing ${agent} credential lease. This host has no native ${agent} subscription login — run \`${agent} login\` on the host, or issue \`eln secret lease ${leasePolicy.item} --to <mission config-dir>\`.`);
}
