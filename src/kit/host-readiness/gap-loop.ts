// HEAL compares GUARDIAN grants with measured bundles; it never changes supply or role grants.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValues } from '../ops-values/reader.js';
import { healBundleView } from './capability.js';
import { loadReadinessContract } from './contract.js';
import type { HostFact } from '../resource-facts/types.js';

interface Recipe { checks: string[]; eta_min: number; next: string }
export interface GapPolicy { recipes: Record<string, Recipe> }
const file = 'heal-gap-loop.yaml';
export function loadGapPolicy(stateRoot?: string): GapPolicy {
  const raw = parse(readFileSync(new URL('../../../graphs/policies/' + file, import.meta.url), 'utf8'));
  const p = withOpsValues(file, raw, { stateRoot }) as GapPolicy;
  for (const r of Object.values(p.recipes)) {
    if (!Array.isArray(r.checks) || !r.checks.every(c => typeof c === 'string') || !r.next)
      throw Error('Invalid HEAL gap recipe');
    r.eta_min = clampOpsNumber(file + '#recipes.*.eta_min', r.eta_min);
  }
  return p;
}
export interface CapabilityGap {
  host: string; tier: string; bundle: string; grants: string[]; missing: string[];
  recipes: { id: string; checks: string[]; eta_min: number; next: string }[];
  unassigned: string[];
}
/** Missing/stale/failed evidence never becomes capacity. Pending probes are not promised abilities. */
export function capabilityGaps(h: HostFact, now: number, policy: GapPolicy): CapabilityGap[] {
  const contract = loadReadinessContract();
  const view = healBundleView(h, now, contract);
  const out: CapabilityGap[] = [];
  for (const [bundle, b] of contract.bundles ?? []) {
    const grants = b.roles.filter(role => view.grants.includes(role));
    const paths = view.gaps.get(bundle);
    if (!grants.length || !paths?.length) continue;
    const ids = paths.reduce((best, path) => path.length < best.length ? path : best);
    const recipes = Object.entries(policy.recipes).flatMap(([id, r]) => {
      const checks = ids.filter(check => r.checks.includes(check));
      return checks.length ? [{ id, checks, eta_min: r.eta_min, next: r.next }] : [];
    });
    out.push({ host: h.host, tier: view.tier, bundle, grants, missing: ids, recipes,
      unassigned: ids.filter(id => !recipes.some(r => r.checks.includes(id))) });
  }
  return out;
}

/** Reuse the fleet-capacity route: GUARDIAN receives the handoff and HEAL owns restoration. */
export async function handoffGaps(root: string, host: string, gaps: CapabilityGap[], restored: string[], now: number) {
  const { recordFailure, failures, closeFailure } = await import('../failure-inbox/index.js');
  const message = (bundle: string) => `Capability gap ${host}/${bundle}: restore granted abilities and remeasure.`;
  const open = failures(root).filter(row => row.closed === undefined && row.by === 'HEAL' && row.ref === 'fleet-capacity');
  for (const gap of gaps) {
    const line = message(gap.bundle);
    const evidence = JSON.stringify(gap);
    // Gaps with recipes stay in 'observe' mode (count stays 1, observationRevision advances);
    // recipe-less gaps record occurrences so repeated sweeps promote one structural recovery.
    recordFailure(line, { kind: 'host', ref: 'fleet-capacity', by: 'HEAL', evidence }, root, now,
      gap.recipes.length ? 'observe' : 'occurrence');
  }
  for (const row of open) {
    const bundle = restored.find(id => row.line === message(id));
    if (bundle) await closeFailure(row.id, `host ready ${host}/${bundle} measured ${new Date(now).toISOString()}`, root, now);
  }
}
