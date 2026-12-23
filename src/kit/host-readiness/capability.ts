import { authChecks } from './auth-restore.js';
// HEAL owns measurements. GUARDIAN's grants bound the roles that fresh evidence can activate.
import { liveReadinessGate, readinessCurrent, type ReadinessRow } from './index.js';
import { workerMarket } from '../resource-facts/spot-fact.js';
import { loadReadinessContract, missingCapabilities, resourceKindOf } from './contract.js';

interface Measurement { ok: boolean; at: string; last_pass: string | null; probe: string; detail: string }
type Measurements = Record<string, Measurement>;
export interface Evidence {
  capability?: unknown; readiness?: ReadinessRow; registryHealthAt?: string; registryHealthRevision?: number;
}
const entries = (raw: unknown) => Object.entries((raw && typeof raw === 'object' ? raw : {}) as Measurements)
  .filter(([, v]) => v && typeof v.ok === 'boolean' && typeof v.at === 'string' && typeof v.probe === 'string');

export function healMeasurements(row: ReadinessRow, previous: unknown): Measurements {
  const prior = new Map(entries(previous));
  const contract = (() => { try { return loadReadinessContract(); } catch { return null; } })();
  if (!contract) throw new Error('HEAL cannot record measurements without the readiness contract');
  const probes = new Map<string, string>(contract.checks);
  for (const id of Object.keys(authChecks).filter(id => id.includes(':'))) probes.set(id, 'probeBrainLogin');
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

type Subject = Evidence & { roles: readonly string[]; tags?: readonly string[]; paid: boolean; preemptible?: boolean };
export function capabilityView(f: Subject, now = Date.now(), c = liveReadinessGate(now).contract, body?: string) {
  return evaluate(f, now, c, false, body).view;
}

// HEAL diagnoses storage health across markets. Placement still reserves root scratch for spots.
export function healBundleView(f: Subject, now: number, c = liveReadinessGate(now).contract) {
  const { view, gaps } = evaluate(f, now, c, true);
  return { tier: view.tier, grants: view.grants, bundles: view.bundles, gaps };
}

/** Pure: a measurement counts while it is no older than `ttl`. The reader may have taken its time before the measurement was written (12-23: a fleet pass
 *  asked at 06:28 about hosts measured at 06:30 and saw no host at all), so a newer one counts too. Only one further ahead than `ttl` is a wrong clock. */
const inTime = (ageS: number, ttl: number, max = ttl): boolean => ttl > 0 && ageS >= -ttl && ageS <= max;

function evaluate(f: Subject, now: number, c: ReturnType<typeof liveReadinessGate>['contract'], healing: boolean, body?: string) {
  const tier = workerMarket(f);
  const kind = resourceKindOf(tier === 'spot', tier === 'fixed');
  const ttl = c?.lifecycle?.get(kind)?.verdictMaxAgeS ?? 0;
  const current = readinessCurrent(f);
  const capability: Record<string, Measurement & { age_s: number; fresh: boolean }> = {};
  const capabilities: string[] = [];
  for (const [id, v] of entries(f.capability)) {
    if (v.probe !== (id === 'repo_fresh' || id === 'disk' ? 'probeHostBase' : (id.includes(':') && authChecks[id] ? 'probeBrainLogin' : c?.checks.get(id)))) continue;
    const age = (now - Date.parse(v.at)) / 1000;
    const fresh = current?.at === v.at && inTime(age, ttl, Math.min(ttl, c?.capabilityAge?.get(id) ?? ttl));
    capability[id] = { ...v, age_s: Math.max(0, Math.floor(age)), fresh };
    if (fresh && v.ok && v.last_pass === v.at) capabilities.push(id);
  }
  const scratch = c?.spotSubstitutions?.get('data_disk');
  const checks = healing && tier !== 'fixed' && scratch?.length && scratch.every(id => capabilities.includes(id))
    ? [...capabilities, 'data_disk'] : capabilities;
  const grants = [...new Set([...f.roles, ...(f.tags ?? []).filter(t => t.startsWith('role:')).map(t => t.slice(5))])];
  const bundles: string[] = [];
  const roles = new Set<string>();
  const bundleStatus: Record<string, { satisfied: boolean; enforced: boolean; missing: string[]; alternativeMissing: string[]; repoLagExceeded: boolean }> = {};
  const gaps = new Map<string, string[][]>();
  for (const [name, b] of c?.bundles ?? []) {
    const repoLagExceeded = b.maxRepoLagH !== undefined && !((current?.repoLagH ?? Infinity) <= b.maxRepoLagH);
    const missingOf = (ids: string[]) => missingCapabilities(ids, checks, tier, c, body);
    bundleStatus[name] = { satisfied: false, enforced: b.enforced, missing: missingOf(b.requires), alternativeMissing: missingOf(b.alternative), repoLagExceeded };
    if (!b.enforced) continue;
    // The review route lends the relay to spots only (index.ts readinessBlocks), so a fixed host's relay must not turn its bundle green.
    const paths = b.spotAlternativeOnly ? [tier === 'spot' ? b.alternative : b.requires]
      : [b.requires, b.alternative].filter(ids => ids.length);
    const missing = paths.map(missingOf);
    if (repoLagExceeded)
      for (const ids of missing) if (!ids.includes('repo_fresh')) ids.push('repo_fresh');
    if (!missing.some(ids => !ids.length)) { gaps.set(name, missing); continue; }
    bundleStatus[name].satisfied = true;
    bundles.push(name);
    for (const role of b.roles) if (grants.includes(role)) roles.add(role);
  }
  const parity = Object.entries(c?.placement?.actions ?? {}).flatMap(([action, profile]) => {
    if (!profile.bundle || !profile.owner_cell) return [];
    const missing = gaps.get(profile.bundle) ?? [];
    return [{ action, bundle: profile.bundle, ownerCell: profile.owner_cell, missing, ready: bundles.includes(profile.bundle) }];
  });
  const age = (now - Date.parse(f.readiness?.at ?? '')) / 1000;
  const readinessAgeS = Number.isFinite(age) && age >= -ttl ? Math.max(0, Math.floor(age)) : null;
  const readinessFresh = !!current && inTime(age, ttl);
  return { gaps, view: { tier, parity, grants, roles: [...roles], capabilities, bundles, bundleStatus,
    meta: { capability, readiness: f.readiness ?? null, readinessAgeS, readinessFresh } } };
}

/** Did the last sweep run a command in the host's sandbox? undefined = no sweep has asked yet. */
export const sandboxOf = (f: Subject): boolean | undefined => capabilityView(f).meta.capability.bwrap?.ok;

export function measuredTags(tags: readonly string[], passed: readonly string[]) {
  const probes = ['userns', 'gate_mirror', 'build_smoke', 'tsc_slot', 'disk', ...Object.keys(authChecks)];
  const tag = (id: string) => 'capability:' + id.replaceAll('_', '-');
  const managed = new Set([...probes.map(tag), 'capability:no-userns']);
  return [...tags.filter(t => !managed.has(t)), ...probes.filter(id => passed.includes(id)).map(tag)].sort();
}

export function describeCapabilities(v: ReturnType<typeof capabilityView>): string {
  const facts = Object.entries(v.meta.capability).map(([id, m]) =>
    `${id}=${m.ok ? 'pass' : 'fail'}/${m.fresh ? 'fresh' : 'stale'}(${m.age_s}s)`);
  const { readiness, readinessAgeS, readinessFresh } = v.meta;
  const age = readinessAgeS == null ? 'unknown age' : readinessAgeS + 's';
  const status = readiness ? `/${readinessFresh ? 'fresh' : 'stale'}(${age})` : '';
  return `tier=${v.tier} readiness=${v.meta.readiness?.verdict ?? 'unmeasured'}${status} roles=${v.roles.join(',') || '-'} bundles=${v.bundles.join(',') || '-'} capabilities=${facts.join(' ') || '-'}`;
}
