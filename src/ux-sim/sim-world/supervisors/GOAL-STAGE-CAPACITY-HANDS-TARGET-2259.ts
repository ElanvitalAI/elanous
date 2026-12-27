// STAGE-CAPACITY-HANDS-TARGET-2259 — the scene for #48249 (hands target expansion cap).
// U1: at the real fold the hands stage target is the reachable ceiling min(back-solved demand, live hands + cap) —
// demand 38 with live 29 + cap 2 → 31, kept on the info line «정보: hands 목표 31 > 살아 있는 손 29» while the
// verdict itself judges against the live ceiling (never redder than the hands alive can reach).
// E1: live hands all working (29/29) → the hands stage is NOT below (judged against 29) · E2: live unmeasured → the
// hands target is null and the unmet demand stays visible in aux (never a guess) · E3: live 0 → the bootstrap step
// hands = cap (2) is permitted. Mutant (cap removed) → the ceiling collapses to live, the U1 target changes → RED.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { foldStageTable, parseStageCapacityPolicy, type StageReadings } from '../../../kit/stage-capacity/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-18T04:00:00.000Z');
const REPO = resolve(import.meta.dir, '../../../..');

function loadPolicy(modify?: (raw: Record<string, unknown>) => unknown) {
  const raw = parse(readFileSync(join(REPO, 'graphs/policies/stage-capacity.yaml'), 'utf8')) as Record<string, unknown>;
  return parseStageCapacityPolicy(modify ? (modify(raw) as typeof raw) : raw, () => 'TC').policy!;
}

const base = (o: Partial<StageReadings> = {}): StageReadings => ({
  claimable: 200, handsWorking: 20, handsLive: 29, idleWithWork: 0, submitsPerHour: 60, pregateGreensPerHour: 40, pregateRedsPerHour: 10,
  flow: { pregate: { running: 0 } }, pregateWaiting: 2, pregateRoom: 3, reviewRequestsPerHour: 40, reviewResultsPerHour: 40, trainTakenPerHour: 35, landsPerHour: 32,
  window: { taken: 200, landed: 160, reviewResults: 240, reviewPassed: 60, pregateDone: 300, pregateGreen: 180, prsEnded: 100, prsLanded: 85, submits: 360, handsWorkingMean: 18 },
  reviewers: [{ reviewer: 'terra', assigned: 5, lastResultAt: NOW - 5 * 60_000 }], ...o,
});

const handsRow = (t: ReturnType<typeof foldStageTable>) => t.stages.find(s => s.id === 'hands')!;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadPolicy();
  // U1 — reachable ceiling wins over back-solved demand, info line keeps the unmet demand visible
  const u1 = foldStageTable(base(), 30, policy, NOW);
  const u1hands = handsRow(u1);
  const actual = {
    u1: { target: u1hands.target, unreachable: u1hands.unreachable ?? null, line: u1.verdict.line, auxDemand: u1.aux.hands_demand, ceiling: u1.aux.hands_expansion_ceiling },
    e1: (() => { const t = foldStageTable(base({ handsWorking: 29 }), 30, policy, NOW); const h = handsRow(t); return { target: h.target, below: h.below, red: h.red }; })(),
    e2: (() => { const t = foldStageTable(base({ handsLive: null }), 30, policy, NOW); const h = handsRow(t); return { target: h.target, demand: t.aux.hands_demand }; })(),
    e3: (() => { const t = foldStageTable(base({ handsLive: 0, handsWorking: 0 }), 30, policy, NOW); const h = handsRow(t); return { target: h.target, below: h.below, unreachable: h.unreachable ?? null }; })(),
    mutant: (() => { const t = foldStageTable(base(), 30, loadPolicy(r => ({ ...r, rates: { ...(r.rates as Record<string, unknown>), headcount_expansion_cap: 0 } })), NOW); return { target: handsRow(t).target }; })(),
  };
  ctx.recorder.event('hands-target-expansion-cap', actual);
  const u1ok = actual.u1.target === 31 && actual.u1.ceiling === 31 && actual.u1.auxDemand === 38
    && (actual.u1.unreachable ?? '').includes('목표 31 > 살아 있는 손 29') && actual.u1.line.includes('정보: hands 목표 31 > 살아 있는 손 29');
  const e1ok = actual.e1.target === 31 && actual.e1.below === false && actual.e1.red === false;
  const e2ok = actual.e2.target === null && actual.e2.demand === 38;
  const e3ok = actual.e3.target === 2 && actual.e3.below === false && (actual.e3.unreachable ?? '').includes('목표 2 > 살아 있는 손 0');
  if (!(u1ok && e1ok && e2ok && e3ok)) return fail('hands target expansion', { actual, u1ok, e1ok, e2ok, e3ok });
  // mutant probe: removing the cap must change the U1 target (the scene dies if the gate is cut)
  if (actual.mutant.target !== 29) return fail('mutant: cap removal must collapse the ceiling to live hands', actual.mutant);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-STAGE-CAPACITY-HANDS-TARGET-2259-PROOF', title: 'STAGE-CAPACITY-HANDS-TARGET-2259: the hands target is the reachable ceiling min(demand, live + cap) — demand stays visible, live 0 bootstraps, no cap no scene', run },
];
