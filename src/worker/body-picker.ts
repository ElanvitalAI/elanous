// ELAN-BODY-PICKER-CAPSULE-CAPABILITY: one capability-aware decision boundary.
// Observation: the returned reason row; judgment: current advertisements + policy;
// recovery: refuse missing facts, or promote above the failed ladder level.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import type { WorkerFleetPolicy } from './fleet-policy.js';

export interface BodyHost {
  host: string; os: string; spot: boolean; available: boolean;
  brains: readonly string[]; tools: readonly string[]; expiresAt: number;
}
export interface BodyCapability {
  verbs: readonly string[]; levels: readonly number[];
  maxRuntimeMs: number; idleTimeoutMs: number | null;
  checkpoint: boolean; resume: boolean; relay: boolean;
  brains: readonly string[]; hosts: readonly BodyHost[];
  /** Paths the body can write, relative to the work root. Empty = no writes. */
  paths: readonly string[];
}
export interface BodyModule {
  id: string;
  /** Read at pick time, not cached: body implementations own these facts. */
  capabilities?: () => BodyCapability;
}
export interface BodyMetric {
  body: string; verb: string; brain: string; ok: boolean; lostMinutes: number;
}
export interface BodyManifestRow {
  body: string; rank: number; memoryMb: number | null;
  operations: readonly string[]; capability: BodyCapability | null;
  measured: { verb: string; brain: string; successes: number; attempts: number; lostMinutes: number }[];
}
export function bodyManifest(policy: WorkerFleetPolicy, modules: readonly BodyModule[], metrics: readonly BodyMetric[] = []): BodyManifestRow[] {
  const registry = new Map(modules.map(m => [m.id, m]));
  if (registry.size !== modules.length) throw new Error('Duplicate body module');
  return policy.ladder.map((body, rank) => {
    const measured: BodyManifestRow['measured'] = [];
    for (const m of metrics.filter(m => m.body === body)) {
      if (!Number.isFinite(m.lostMinutes) || m.lostMinutes < 0) throw new Error('Invalid body metric');
      let row = measured.find(r => r.verb === m.verb && r.brain === m.brain);
      if (!row) { row = { verb: m.verb, brain: m.brain, successes: 0, attempts: 0, lostMinutes: 0 }; measured.push(row); }
      row.attempts++; row.successes += Number(m.ok); row.lostMinutes += m.lostMinutes;
    }
    const driver = policy.drivers[body];
    if (!driver) throw new Error(`Missing body policy: ${body}`);
    return { body, rank, memoryMb: driver.cost.rssMb, operations: driver.operations,
      capability: registry.get(body)?.capabilities?.() ?? null, measured };
  });
}

/** Preserve the established measured-cost rule: an unknown measurement never means zero. */
export function lightestBody(rows: readonly BodyManifestRow[]): BodyManifestRow | null {
  let best: BodyManifestRow | null = null;
  for (const row of [...rows].sort((a, b) => a.rank - b.rank)) {
    if (!best || (best.memoryMb !== null && row.memoryMb !== null && row.memoryMb < best.memoryMb)) best = row;
  }
  return best;
}
export interface BodyNeeds {
  verbs: readonly string[]; tools: readonly string[]; paths: readonly string[];
  risk: string; expectedMs: number; os?: string;
  checkpoint?: boolean; resume?: boolean; relay?: boolean;
  failedLevel?: number; heavy?: boolean;
}
export interface BodyPickPolicy {
  trialShare: number; capsuleBodies: readonly string[];
  riskLevels: Readonly<Record<string, number>>;
}
export function loadBodyPickPolicy(): BodyPickPolicy {
  const p = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/body-picker.yaml'), 'utf8'));
  if (!Number.isFinite(p.trial_share) || !Array.isArray(p.capsule_bodies) || !p.capsule_bodies.every((x: unknown) => typeof x === 'string') ||
      !p.risk_levels || Object.values(p.risk_levels).some(n => !Number.isInteger(n) || Number(n) < 1)) throw new Error('Invalid body-picker policy');
  return { trialShare: Math.max(0, Math.min(1, p.trial_share)), capsuleBodies: p.capsule_bodies, riskLevels: p.risk_levels };
}
export interface BodyPickRow {
  at: number; body: string; brain: string; host: string; level: number; relay: boolean; heavy: boolean; reason: string;
}
const inside = (path: string, root: string) => path === root || path.startsWith(`${root}/`) || root === '.';
export const safePath = (p: string) => !!p && !p.startsWith('/') && !p.includes('\\') && !p.includes('\0') && !/^[A-Za-z]:/.test(p) && !p.split('/').includes('..');

/** Policy A. The caller persists the reason row before launching; its ledger controls the trial share. */
export function pickBody(manifest: readonly BodyManifestRow[], needs: BodyNeeds, policy: BodyPickPolicy,
  ledger: readonly BodyPickRow[], now: number): BodyPickRow {
  const minimum = policy.riskLevels[needs.risk];
  if (!Number.isInteger(minimum) || !Number.isFinite(needs.expectedMs) || needs.expectedMs < 0 || !needs.verbs.length ||
      !needs.paths.every(safePath) || !Number.isFinite(now) ||
      (needs.failedLevel !== undefined && (!Number.isInteger(needs.failedLevel) || needs.failedLevel < 1))) throw new Error('Invalid body needs');
  const minLevel = Math.max(minimum!, (needs.failedLevel ?? 0) + 1);
  const fits: { row: BodyManifestRow; host: BodyHost; brain: string; level: number }[] = [];
  for (const row of manifest) {
    const c = row.capability;
    if (!c || !Number.isFinite(c.maxRuntimeMs) || c.maxRuntimeMs < needs.expectedMs ||
        !needs.verbs.every(v => c.verbs.includes(v)) || !needs.paths.every(p => c.paths.some(r => safePath(r) && inside(p, r))) ||
        (needs.checkpoint && !c.checkpoint) || (needs.resume && !c.resume) || (needs.relay && !c.relay)) continue;
    const level = [...c.levels].filter(l => Number.isInteger(l) && l >= minLevel).sort((a, b) => a - b)[0];
    if (level === undefined) continue;
    for (const host of c.hosts) {
      if (!host.available || !Number.isFinite(host.expiresAt) || host.expiresAt <= now || (needs.os && needs.os !== host.os) ||
          (host.spot && (!c.checkpoint || !c.resume || !c.relay)) || !needs.tools.every(t => host.tools.includes(t))) continue;
      const brain = c.brains.find(b => host.brains.includes(b));
      if (brain) fits.push({ row, host, brain, level });
    }
  }
  const history = ledger.filter(r => r.heavy && r.at <= now);
  const capsules = history.filter(r => policy.capsuleBodies.includes(r.body)).length;
  const trial = !!needs.heavy && capsules < (history.length + 1) * Math.max(0, Math.min(1, policy.trialShare));
  const preferred = needs.heavy ? fits.filter(f => policy.capsuleBodies.includes(f.row.body) === trial) : fits;
  const eligible = preferred.length ? preferred : fits;
  const best = lightestBody(eligible.map(f => f.row));
  const choice = eligible.find(f => f.row === best);
  if (!choice) throw new Error(`No capable body: ${needs.verbs.join(',')} at L${minLevel}`);
  return { at: now, body: choice.row.body, brain: choice.brain, host: choice.host.host, level: choice.level,
    relay: choice.row.capability!.relay, heavy: !!needs.heavy,
    reason: `${needs.failedLevel ? 'promote' : trial ? 'capsule-trial' : 'lightest-capable'}: ${choice.row.body} L${choice.level}; risk=${needs.risk}; verbs=${needs.verbs.join(',')}` };
}

export function bodyPickKpi(rows: readonly BodyPickRow[], now: number, policy: BodyPickPolicy) {
  const recent = rows.filter(r => r.at > now - 3_600_000 && r.at <= now);
  const byBody: Record<string, number> = {};
  for (const row of recent) byBody[row.body] = (byBody[row.body] ?? 0) + 1;
  return { picksPerHour: byBody, capsuleShare: recent.length ? recent.filter(r => policy.capsuleBodies.includes(r.body)).length / recent.length : null };
}
