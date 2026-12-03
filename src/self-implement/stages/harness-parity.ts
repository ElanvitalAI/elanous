// HARNESS-TO-GRAPH-COMPLETE slice 3 — the seeded parity table: same goal, old path (legacy stage chain) vs runGraph.
// graphs/sim/harness-parity-goals.yaml holds the goals and what a seed may vary; this module turns (goal, seed) into one
// deterministic SiScenarioPlan (parity.ts) so both engines walk the same fake world.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { SiReviewPlan, SiScenarioPlan } from './parity.js';

export interface HarnessParityGoal {
  readonly id: string;
  readonly base: SiScenarioPlan;
  readonly vary: {
    readonly gateFailMax: number;
    readonly reviewFailMax: number;
    readonly regateFailMax: number;
    readonly mainSync: readonly NonNullable<SiScenarioPlan['mainSync']>[];
  };
}

export interface HarnessParityTable { readonly seeds: readonly number[]; readonly goals: readonly HarnessParityGoal[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown, at: string, errors: string[]): number => {
  if (v === undefined) return 0;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  errors.push(`${at}: a whole number ≥ 0`);
  return 0;
};

export function defaultHarnessParityPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'graphs', 'sim', 'harness-parity-goals.yaml');
}

export function loadHarnessParityTable(path: string = defaultHarnessParityPath()): { table: HarnessParityTable | null; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try { doc = parseYaml(readFileSync(path, 'utf8')); } catch (e) {
    return { table: null, errors: [`harness parity table unreadable: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!isObj(doc) || doc.version !== 1) return { table: null, errors: ['harness parity table: version: 1 mapping required'] };
  const seeds = Array.isArray(doc.seeds) && doc.seeds.every((s) => Number.isInteger(s) && (s as number) > 0) ? doc.seeds as number[] : [];
  if (!seeds.length) errors.push('seeds: a list of positive whole numbers');
  const ids = new Set<string>();
  const goals: HarnessParityGoal[] = [];
  (Array.isArray(doc.goals) ? doc.goals : []).forEach((raw, i) => {
    const g = isObj(raw) ? raw : {};
    const id = typeof g.id === 'string' ? g.id : '';
    if (!/^[a-z][a-z0-9-]*$/u.test(id) || ids.has(id)) { errors.push(`goals[${i}].id: a unique name`); return; }
    ids.add(id);
    const vary = isObj(g.vary) ? g.vary : {};
    const mainSync = Array.isArray(vary.main_sync) ? vary.main_sync.filter((x): x is string => typeof x === 'string') : [];
    goals.push({
      id,
      base: (isObj(g.base) ? g.base : {}) as SiScenarioPlan,
      vary: {
        gateFailMax: count(vary.gate_fail_max, `${id}.vary.gate_fail_max`, errors),
        reviewFailMax: count(vary.review_fail_max, `${id}.vary.review_fail_max`, errors),
        regateFailMax: count(vary.regate_fail_max, `${id}.vary.regate_fail_max`, errors),
        mainSync: mainSync as NonNullable<SiScenarioPlan['mainSync']>[],
      },
    });
  });
  if (!goals.length) errors.push('goals: at least one goal');
  if (errors.length) return { table: null, errors };
  return { table: { seeds, goals }, errors };
}

/** mulberry32 — a tiny deterministic PRNG; the seed fully decides the plan. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stringHash = (s: string): number => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** One goal × one seed → one plan (same inputs → same plan, on every engine). */
export function planFor(goal: HarnessParityGoal, seed: number): SiScenarioPlan {
  const next = prng((stringHash(goal.id) ^ Math.imul(seed, 0x9e3779b1)) >>> 0);
  const upTo = (max: number): number => (max > 0 ? Math.floor(next() * (max + 1)) : 0);
  const gateFails = upTo(goal.vary.gateFailMax);
  const reviewFails = upTo(goal.vary.reviewFailMax);
  const regateFails = upTo(goal.vary.regateFailMax);
  const mainSync = goal.vary.mainSync.length ? goal.vary.mainSync[Math.floor(next() * goal.vary.mainSync.length)] : undefined;
  const reviews: SiReviewPlan[] = [...Array.from({ length: reviewFails }, () => ({ verdict: 'fail' as const })), { verdict: 'pass' }];
  return {
    ...goal.base,
    ...(gateFails ? { gateResults: [...Array.from({ length: gateFails }, () => false), true] } : {}),
    ...(reviewFails ? { reviews } : {}),
    ...(mainSync ? { mainSync } : {}),
    ...(regateFails ? { regateResults: [...Array.from({ length: regateFails }, () => false), true] } : {}),
  };
}
