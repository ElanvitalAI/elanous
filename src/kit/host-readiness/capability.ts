// HEAL owns measurements. GUARDIAN's grants bound the roles that fresh evidence can activate.
import { liveReadinessGate, readinessCurrent, type ReadinessRow } from './index.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { resourceKindOf } from './contract.js';

interface Measurement { ok: boolean; at: string; last_pass: string | null; probe: string; detail: string }
type Measurements = Record<string, Measurement>;
export interface Evidence {
  capability?: unknown; readiness?: ReadinessRow; registryHealthAt?: string; registryHealthRevision?: number;
}
const entries = (raw: unknown) => Object.entries((raw && typeof raw === 'object' ? raw : {}) as Measurements)
  .filter(([, v]) => v && typeof v.ok === 'boolean' && typeof v.at === 'string' && typeof v.probe === 'string');

export function healMeasurements(row: ReadinessRow, previous: unknown): Measurements {
  const prior = new Map(entries(previous));
  const contract = liveReadinessGate().contract;
  if (!contract) throw new Error('HEAL cannot record measurements without the readiness contract');
  const probes = new Map(contract.checks);
  probes.set('disk', 'probeHostBase');
  probes.set('repo_fresh', 'probeHostBase');
  const passed = new Set(row.passed);
  const result: Measurements = {};
  for (const [id, probe] of probes) {
    // Registry role checks and holds are policy inputs, never machine abilities.
    if (['impl_role', 'gate_role', 'unheld'].includes(id)) continue;
    const ok = id === 'base' ? row.verdict === 'ready' : passed.has(id);
    result[id] = { ok, probe, at: row.at, last_pass: ok ? row.at : prior.get(id)?.last_pass ?? null,
      detail: ok ? 'passed' : id === 'base' ? row.failed.join(', ') : 'failed or unmeasured' };
  }
  return result;
}

export function capabilityView(f: Evidence & { roles: readonly string[]; tags?: readonly string[]; paid: boolean; preemptible?: boolean }, now = Date.now(), c = liveReadinessGate(now).contract) {
  const tier = workerMarket(f);
  const kind = resourceKindOf(tier === 'spot', tier === 'fixed');
  const ttl = c?.lifecycle?.get(kind)?.verdictMaxAgeS ?? 0;
  const current = readinessCurrent(f);
  const capability: Record<string, Measurement & { age_s: number; fresh: boolean }> = {};
  const capabilities: string[] = [];
  for (const [id, v] of entries(f.capability)) {
    if (v.probe !== (id === 'repo_fresh' || id === 'disk' ? 'probeHostBase' : c?.checks.get(id))) continue;
    const age = (now - Date.parse(v.at)) / 1000;
    const fresh = current?.at === v.at && age >= 0 && ttl > 0 && age <= Math.min(ttl, c?.capabilityAge?.get(id) ?? ttl);
    capability[id] = { ...v, age_s: Math.floor(age), fresh };
    if (fresh && v.ok && v.last_pass === v.at) capabilities.push(id);
  }
  const grants = [...new Set([...f.roles, ...(f.tags ?? []).filter(t => t.startsWith('role:')).map(t => t.slice(5))])];
  const bundles: string[] = [];
  const roles = new Set<string>();
  const gaps = new Map<string, string[][]>();
  for (const [name, b] of c?.bundles ?? []) {
    if (!b.enforced) continue;
    const paths = tier === 'spot' && b.spotAlternativeOnly ? [b.alternative]
      : [b.requires, b.alternative].filter(ids => ids.length);
    const missing = paths.map(ids => ids.filter(id => !capabilities.includes(id)));
    if (b.maxRepoLagH !== undefined && !((current?.repoLagH ?? Infinity) <= b.maxRepoLagH))
      for (const ids of missing) if (!ids.includes('repo_fresh')) ids.push('repo_fresh');
    if (!missing.some(ids => !ids.length)) { gaps.set(name, missing); continue; }
    bundles.push(name);
    for (const role of b.roles) if (grants.includes(role)) roles.add(role);
  }
  const parity = Object.entries(c?.placement?.actions ?? {}).flatMap(([action, profile]) => {
    if (!profile.bundle || !profile.owner_cell) return [];
    const missing = gaps.get(profile.bundle) ?? [];
    return [{ action, bundle: profile.bundle, ownerCell: profile.owner_cell, missing, ready: bundles.includes(profile.bundle) }];
  });
  return { tier, parity, grants, roles: [...roles], capabilities, bundles, meta: { capability, readiness: f.readiness ?? null } };
}

export function measuredTags(tags: readonly string[], passed: readonly string[]) {
  const probes = ['userns', 'gate_mirror', 'build_smoke', 'tsc_slot', 'disk'];
  const tag = (id: string) => 'capability:' + id.replaceAll('_', '-');
  const managed = new Set([...probes.map(tag), 'capability:no-userns']);
  return [...tags.filter(t => !managed.has(t)), ...probes.filter(id => passed.includes(id)).map(tag)].sort();
}

export function describeCapabilities(v: ReturnType<typeof capabilityView>): string {
  const facts = Object.entries(v.meta.capability).map(([id, m]) =>
    `${id}=${m.ok ? 'pass' : 'fail'}/${m.fresh ? 'fresh' : 'stale'}(${m.age_s}s)`);
  return `tier=${v.tier} readiness=${v.meta.readiness?.verdict ?? 'unmeasured'} roles=${v.roles.join(',') || '-'} bundles=${v.bundles.join(',') || '-'} capabilities=${facts.join(' ') || '-'}`;
}
