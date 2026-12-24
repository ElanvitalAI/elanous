// SUBAGENT-FLEET-MEMORY-ADMIT: host facts in, admission evidence out. No second scheduler.
import type { BodyFact, FleetPoolPolicy, PoolEnvelope } from './fleet-pool.js';

export const MEMORY_LEVELS = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
export type MemoryLevel = typeof MEMORY_LEVELS[number];
export interface RssSample { readonly rssMb: number; readonly at: number }
export interface SubagentMemoryPolicy {
  readonly headroomRatio: number;
  readonly sampleMaxAgeMs: number;
  readonly missingRssMb: Readonly<Record<MemoryLevel, number>>;
}
export interface MemoryAdmission {
  readonly level: MemoryLevel;
  readonly measuredRssMb: number | null;
  readonly reservedRssMb: number;
  readonly budgetMb: number;
  readonly heldMb: number;
  readonly admitted: boolean;
}

export function parseSubagentMemoryPolicy(raw: unknown): SubagentMemoryPolicy {
  const r = raw as Record<string, unknown> | undefined;
  const finite = (v: unknown): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('subagent_memory: finite policy values required');
    return v;
  };
  const defaults = r?.missing_rss_mb as Record<string, unknown> | undefined;
  return {
    headroomRatio: Math.max(0, Math.min(1, finite(r?.headroom_ratio))),
    sampleMaxAgeMs: Math.max(0, finite(r?.sample_max_age_s)) * 1000,
    missingRssMb: Object.fromEntries(MEMORY_LEVELS.map(l => [l, Math.max(1, finite(defaults?.[l]))])) as Record<MemoryLevel, number>,
  };
}

export function memoryLevel(env: PoolEnvelope): MemoryLevel {
  return env.isolationLevel === undefined ? 'L0' : MEMORY_LEVELS.includes(env.isolationLevel) ? env.isolationLevel : 'L3';
}

/** Credit only held memory that can already be visible in the free-memory reading. */
export function accountedFreeMemory(free: number | undefined, heldMb: number, baselineFreeMb?: number): number | undefined {
  return free === undefined || baselineFreeMb === undefined ? free
    : free + Math.min(heldMb, Math.max(0, baselineFreeMb - free));
}

/** Per-level incremental RSS, never the entire shared parent's RSS attributed to every child.
 * Missing/stale/invalid measurements use the YAML reservation. Missing host capacity refuses admission. */
export function subagentMemory(body: BodyFact, env: PoolEnvelope, heldMb: number, policy: FleetPoolPolicy, now: number, baselineFreeMb?: number): MemoryAdmission {
  const level = memoryLevel(env);
  const p = policy.subagentMemory;
  const sample = body.rssByLevel?.[level];
  const measuredRssMb = sample && Number.isFinite(sample.rssMb) && sample.rssMb > 0
    && Number.isFinite(sample.at) && now >= sample.at && now - sample.at <= p.sampleMaxAgeMs ? sample.rssMb : null;
  const reservedRssMb = Math.max(policy.bodies['in-process'].rssMb, measuredRssMb ?? p.missingRssMb[level]);
  // Credit at most the reservations already visible as a decline from the host's pre-launch free baseline.
  const accountedFree = accountedFreeMemory(body.ramFreeMb, heldMb, baselineFreeMb);
  const capacity = [body.ramTotalMb === undefined ? undefined : body.ramTotalMb - policy.osReserveMb, accountedFree]
    .filter((v): v is number => v !== undefined);
  const budgetMb = capacity.length && capacity.every(v => Number.isFinite(v) && v >= 0)
    ? Math.min(...capacity) * (1 - p.headroomRatio) : 0;
  return { level, measuredRssMb, reservedRssMb, budgetMb, heldMb, admitted: heldMb + reservedRssMb <= budgetMb };
}
