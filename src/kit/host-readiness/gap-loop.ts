// HEAL compares GUARDIAN grants with measured bundles; it never changes supply or role grants.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValues } from '../ops-values/reader.js';
import { capabilityView } from './capability.js';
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
  const view = capabilityView(h, now);
  const out: CapabilityGap[] = [];
  for (const [bundle, b] of loadReadinessContract().bundles ?? []) {
    const grants = b.roles.filter(role => view.grants.includes(role));
    if (!b.enforced || !grants.length || view.bundles.includes(bundle)) continue;
    const missing = (ids: string[]) => ids.filter(id => !view.capabilities.includes(id));
    let ids = missing(b.requires);
    const alt = missing(b.alternative);
    if (b.alternative.length && alt.length < ids.length) ids = alt;
    if (b.maxRepoLagH !== undefined && !((h.readiness?.repoLagH ?? Infinity) <= b.maxRepoLagH)
      && !ids.includes('repo_fresh')) ids.push('repo_fresh');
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
  for (const gap of gaps) recordFailure(message(gap.bundle),
    { kind: 'host', ref: 'fleet-capacity', by: 'HEAL', evidence: JSON.stringify(gap) }, root, now);
  for (const row of failures(root)) {
    if (row.closed !== undefined || row.by !== 'HEAL' || row.ref !== 'fleet-capacity') continue;
    const bundle = restored.find(id => row.line === message(id));
    if (bundle) await closeFailure(row.id, `host ready ${host}/${bundle} measured ${new Date(now).toISOString()}`, root, now);
  }
}
