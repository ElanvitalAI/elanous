// Read-only evidence port for CAPSULE-HARVEST-OUTCOME-ROW / CAPSULE-ISOLATION-LADDER.
// Observe: three fed KPI rows. Judge: terminal job evidence and YAML target.
// Handoff: missing/invalid evidence stays n/a; the producer must supply the complete cohort.
import policy from '../../graphs/policies/capsule-kpi.yaml';
import { BODY_KINDS, type BodyKind } from '../worker/fleet-pool.js';
import type { Fact } from './ledger.js';

export const LEVELS = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
type Level = typeof LEVELS[number];
/** One terminal row per globally unique job ref, including failed jobs. Retries reuse ref.
 * levels = actual visited levels, strictly increasing; requiredLevel = retrospective
 * minimum justified by execution evidence, not a guess from the verb. */
export interface CapsuleKpiEvidence {
  contract: 'capsule-kpi@1';
  body: BodyKind;
  levels?: readonly Level[];
  requiredLevel?: Level;
}
export function shareTarget(raw: unknown = policy.subagent_share_target_pct): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error('Invalid capsule KPI target');
  return Math.max(0, Math.min(100, raw));
}
const ratio = (n: number, d: number): number | null => d ? Math.round(n / d * 1000) / 10 : null;
const pct = (n: number | null): string => n === null ? 'n/a' : `${n}%`;
const validLevels = (v: unknown): v is readonly Level[] => Array.isArray(v) && v.length > 0
  && v.every((x, i) => LEVELS.includes(x) && (!i || LEVELS.indexOf(x) > LEVELS.indexOf(v[i - 1])));

export function capsuleKpi(facts: readonly Fact[]) {
  const jobs = new Map<string, Fact>();
  for (const f of facts) {
    if (f.type !== 'work' || f.state !== 'capsule-outcome' || !f.ref || f.capsule?.contract !== 'capsule-kpi@1') continue;
    const prev = jobs.get(f.ref);
    if (!prev || Date.parse(f.ts) >= Date.parse(prev.ts)) jobs.set(f.ref, f);
  }
  const rows = [...jobs.values()].map(f => f.capsule!);
  const bodiesKnown = rows.every(r => BODY_KINDS.includes(r.body));
  const subagents = rows.filter(r => r.body === 'in-process').length;
  const pathsKnown = rows.every(r => validLevels(r.levels));
  const promotions = LEVELS.slice(0, -1).map(level => {
    const visits = rows.filter(r => validLevels(r.levels) && r.levels.includes(level));
    const promoted = visits.filter(r => r.levels!.at(-1) !== level).length;
    return { level, promoted, jobs: visits.length, pct: pathsKnown ? ratio(promoted, visits.length) : null };
  });
  const l3 = rows.filter(r => validLevels(r.levels) && r.levels.at(-1) === 'L3');
  const requiredKnown = l3.every(r => LEVELS.includes(r.requiredLevel!));
  const over = l3.filter(r => r.requiredLevel && r.requiredLevel !== 'L3').length;
  const share = bodiesKnown ? ratio(subagents, rows.length) : null;
  const target = shareTarget();
  return { jobs: rows.length, subagents, share, target,
    status: share === null ? 'UNMEASURED' : subagents / rows.length * 100 < target ? 'WARN' : 'OK',
    promotions, l3Jobs: l3.length, over,
    overIsolation: pathsKnown && requiredKnown ? ratio(over, l3.length) : null };
}
export function capsuleKpiLines(k: ReturnType<typeof capsuleKpi>): string[] {
  return [
    `Subagent share: ${pct(k.share)} (${k.subagents}/${k.jobs} capsule jobs) · target ≥${k.target}% · ${k.status}`,
    `Promotion rate by source level: ${k.promotions.map(p => `${p.level} ${pct(p.pct)} (${p.promoted}/${p.jobs})`).join(' · ')}`,
    `Over-isolation rate: ${pct(k.overIsolation)} (${k.over}/${k.l3Jobs} L3 jobs)`,
  ];
}
