// LOOP-RUN-REMOTE-WORKER ② (contract slice) — the placement decision for one loop-run node: HQ · a remote worker · defer.
// Pure over its inputs: the policy (graphs/policies/loop-run-remote.yaml) and an injected host picker (live = the
// resource-facts router pickHost — no second ranking here). Remote execution and the outbox back into the HQ ledger
// are the next slice; this slice decides and records why.
//
// 세 얼굴 —
//  · 관측: every placement carries `why` (the router's reason · the defer reason · «kind stays on HQ»).
//  · 판단 근거: loop-run-remote.yaml remote.kinds · remote.route_purpose; the router's eligibility and spread.
//  · 수복과 인계: no eligible remote host → `defer` (the trigger keeps the window for its next tick) — never HQ instead.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { hasNodeKind } from '../graph-kinds/registry.js';
import { isRoutePurpose, type PickResult, type RoutePurpose } from '../kit/resource-facts/route.js';

export interface LoopRunRemotePolicy {
  readonly kinds: readonly string[];
  readonly routePurpose: RoutePurpose;
}

export type LoopNodePlacement =
  | { readonly place: 'hq'; readonly kind: string; readonly why: string }
  | { readonly place: 'remote'; readonly kind: string; readonly host: string; readonly why: string }
  | { readonly place: 'defer'; readonly kind: string; readonly why: string };

export type LoopHostPicker = (purpose: RoutePurpose) => Pick<PickResult, 'host' | 'why'>;

export const loopRunRemotePolicyPath = (root = join(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'loop-run-remote.yaml');

/** Parse loop-run-remote.yaml. Every problem is listed; an invalid file is no policy (never a guess). */
export function parseLoopRunRemotePolicy(text: string): { policy: LoopRunRemotePolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try { doc = parseYaml(text); } catch (error) { return { policy: null, errors: [`yaml: ${(error as Error).message}`] }; }
  const root = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc as Record<string, unknown> : {};
  if (root.version !== 1) errors.push('version: 1 is required');
  const remote = root.remote && typeof root.remote === 'object' && !Array.isArray(root.remote) ? root.remote as Record<string, unknown> : null;
  if (!remote) errors.push('remote: a mapping { kinds, hq_only, route_purpose } is required');
  const kinds = remote?.kinds;
  if (!Array.isArray(kinds) || !kinds.length) errors.push('remote.kinds: a non-empty list of node kinds is required');
  else kinds.forEach((k, i) => {
    // Each entry on its own — an empty entry and a misspelled kind are two reasons, both reported.
    if (typeof k !== 'string' || !k.trim()) errors.push(`remote.kinds[${i}]: an empty or non-text entry`);
    else if (!hasNodeKind('harness', k.trim())) errors.push(`remote.kinds[${i}]: «${k}» is not a harness node kind`);
  });
  // Judgment / ledger kinds are pinned to HQ by the same file: listing one as remote is a contradiction, refused with its name.
  const hqOnly = remote?.hq_only;
  if (!Array.isArray(hqOnly) || !hqOnly.length || hqOnly.some((k) => typeof k !== 'string' || !k.trim())) errors.push('remote.hq_only: a non-empty list of node kinds that never leave HQ is required');
  else if (Array.isArray(kinds)) for (const k of kinds) if (typeof k === 'string' && hqOnly.includes(k.trim())) errors.push(`remote.kinds: «${k.trim()}» is HQ-only (remote.hq_only) and cannot run on a remote worker`);
  const purpose = remote?.route_purpose;
  if (!isRoutePurpose(purpose)) errors.push('remote.route_purpose: one of the resource-facts route purposes is required');
  if (errors.length) return { policy: null, errors };
  return { policy: { kinds: (kinds as string[]).map((k) => k.trim()), routePurpose: purpose as RoutePurpose }, errors };
}

export function loadLoopRunRemotePolicy(path = loopRunRemotePolicyPath()): { policy: LoopRunRemotePolicy | null; errors: string[] } {
  if (!existsSync(path)) return { policy: null, errors: [`missing ${path}`] };
  try { return parseLoopRunRemotePolicy(readFileSync(path, 'utf8')); } catch (error) { return { policy: null, errors: [String(error)] }; }
}

/** Decide where one node of a loop graph run executes. A listed kind never falls back to HQ: no host = defer. */
export function placeLoopNode(kind: string, policy: LoopRunRemotePolicy | null, pick: LoopHostPicker): LoopNodePlacement {
  if (!policy) return { place: 'hq', kind, why: 'loop-run-remote policy invalid or absent — every node stays on HQ' };
  if (!policy.kinds.includes(kind)) return { place: 'hq', kind, why: `${kind} is not a remote kind (${policy.kinds.join(' · ')})` };
  let picked: Pick<PickResult, 'host' | 'why'>;
  try { picked = pick(policy.routePurpose); } catch (error) { return { place: 'defer', kind, why: `host picker failed: ${(error as Error).message}` }; }
  if (!picked.host) return { place: 'defer', kind, why: `no remote host for ${policy.routePurpose}: ${picked.why}` };
  return { place: 'remote', kind, host: picked.host, why: picked.why };
}
