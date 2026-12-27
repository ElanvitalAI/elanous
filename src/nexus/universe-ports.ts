// NEXUS-PORT-POLICY — the per-universe Nexus port table (graphs/policies/nexus-ports.yaml) and the boot check.
// 세 얼굴: 관측 = debug `nexus.port-policy` (ok · mismatch · policy-unreadable) ⊕ boot banner ·
// 판단 근거 = the policy row for the production universe · 수복과 인계 = warn (or refuse) at boot; the plist
// generator / literal lint / guardian door probe are follow-up cells named in the policy.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sameInstanceRoot } from '../instance/resolve.js';

export interface NexusPortPolicy {
  production: { nexus: number; tailnet_gate: number; state_roots: string[]; retired: number[] };
  on_mismatch: 'warn' | 'refuse';
}

export const nexusPortPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'nexus-ports.yaml');

const isPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 65536;

export function parseNexusPortPolicy(text: string): NexusPortPolicy {
  const doc = (parse(text) ?? {}) as Record<string, unknown>;
  const prod = (doc.production ?? {}) as Record<string, unknown>;
  const roots = prod.state_roots;
  const retired = prod.retired ?? [];
  const band = (v: unknown): boolean => {
    const b = v as { start?: unknown; end?: unknown } | null;
    return isPort(b?.start) && isPort(b?.end) && (b!.start as number) <= (b!.end as number);
  };
  const inBand = (port: number, v: unknown): boolean => {
    const b = v as { start: number; end: number };
    return port >= b.start && port <= b.end;
  };
  const test = (doc.test ?? {}) as Record<string, unknown>;
  const bands = [test.band, (doc.isolated_build as Record<string, unknown> | undefined)?.band,
    (doc.offline as Record<string, unknown> | undefined)?.band];
  if (!isPort(test.fallback_start) || !bands.every(band) ||
      bands.some(b => inBand(prod.nexus as number, b) || inBand(prod.tailnet_gate as number, b)) ||
      test.fallback_start === prod.nexus || test.fallback_start === prod.tailnet_gate) {
    throw new Error('nexus-ports policy: invalid');
  }
  if (doc.version !== 1 || !isPort(prod.nexus) || !isPort(prod.tailnet_gate) || prod.nexus === prod.tailnet_gate ||
      !Array.isArray(roots) || !roots.length || !roots.every(r => typeof r === 'string' && r.trim()) ||
      !Array.isArray(retired) || !retired.every(isPort) || retired.includes(prod.nexus) ||
      (doc.on_mismatch !== 'warn' && doc.on_mismatch !== 'refuse')) {
    throw new Error('nexus-ports policy: invalid');
  }
  return {
    production: { nexus: prod.nexus, tailnet_gate: prod.tailnet_gate, state_roots: roots as string[], retired: retired as number[] },
    on_mismatch: doc.on_mismatch,
  };
}

export function loadNexusPortPolicy(path = nexusPortPolicyPath()): NexusPortPolicy {
  return parseNexusPortPolicy(readFileSync(path, 'utf8'));
}

const expandHome = (p: string, home: string): string => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);

export type NexusPortVerdict =
  | { kind: 'not-production' }
  | { kind: 'ok'; port: number }
  | { kind: 'mismatch'; port: number; expected: number; retired: boolean; action: 'warn' | 'refuse' };

/** Is this boot the production universe (a production state root, not a test instance), and is its port the table's? */
export function checkNexusPort(
  input: { stateDir: string; port: number; isTest: boolean },
  policy: NexusPortPolicy,
  home = homedir(),
): NexusPortVerdict {
  if (input.isTest) return { kind: 'not-production' };
  const dir = resolve(input.stateDir);
  // A test-state suffix is never a production universe, even if a caller loses the explicit test flag.
  if (input.isTest || basename(dir) === '.elanous-test') return { kind: 'not-production' };
  const production = policy.production.state_roots.some(root => sameInstanceRoot(resolve(expandHome(root, home)), dir));
  if (!production) return { kind: 'not-production' };
  if (input.port === policy.production.nexus) return { kind: 'ok', port: input.port };
  return {
    kind: 'mismatch', port: input.port, expected: policy.production.nexus,
    retired: policy.production.retired.includes(input.port), action: policy.on_mismatch,
  };
}
