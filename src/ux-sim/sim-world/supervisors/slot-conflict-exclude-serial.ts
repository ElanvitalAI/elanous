// SIM-WORLD supervisors · SLOT-CONFLICT-EXCLUDE-SERIAL (0.4.3 P1 · GUARDIAN):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   - 10 intentional hot-file serialization waits (main-moved-overlap) + 0 genuine conflicts -> slot cap preserved (12 -> 12)
//   - 40% genuine conflicts (merge-conflict + stale-base-revert) -> slot cap steps down (< 12)
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  landSignalOf,
  parseStageSlotsPolicy,
  planStageCap,
  stageSignals,
} from '../../../kit/stage-slots/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSlotConflictExcludeSerial(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const raw = parseYaml(readFileSync(join(REPO_ROOT, 'graphs/policies/stage-slots.yaml'), 'utf8'));
  const policy = parseStageSlotsPolicy(raw).stages.land;
  if (!policy) return fail('land-policy-missing', 'graphs/policies/stage-slots.yaml');

  if (policy.conflictClasses.includes('main-moved-overlap')) {
    return fail('main-moved-overlap-still-in-policy', policy.conflictClasses);
  }

  const nowMs = Date.UTC(2026, 11, 1, 10 + ctx.seed, 0, 0);
  const atIso = new Date(nowMs).toISOString();

  // 1. Live tick with 10 main-moved-overlap serialization waits + 0 genuine conflicts
  const rows = Array.from({ length: 10 }, (_, idx) => [
    { at: atIso, event: 'landing', pr: 43000 + ctx.seed * 100 + idx },
    { at: atIso, event: 'refused', cls: 'main-moved-overlap', pr: 43000 + ctx.seed * 100 + idx },
  ]).flat();
  const sigObj = landSignalOf({ landed: [43901, 43902, 43903, 43904, 43905, 43906], decisions: [] }, rows, 12, new Date(nowMs), new Date(nowMs));
  const serialSignals = stageSignals([
    { ...sigObj, refused: { ...((sigObj.refused as Record<string, number>) ?? {}), 'main-moved-overlap': 10 } },
  ], 'land');
  const kept = planStageCap({
    now: nowMs,
    stage: 'land',
    policy,
    signals: serialSignals,
    current: 12,
    lastChangeAt: null,
    laneRoom: 16,
    ghShareLeft: 0.8,
  });
  if (kept.cap !== 12 || kept.conflictRate !== 0) {
    return fail('serial-waits-shrunk-slots', kept);
  }

  // 2. 40% genuine conflicts (4 unmerged-conflict vs 6 landed, 10 serial waits excluded) -> cap steps down
  const genuineSignals = stageSignals(
    [{ at: atIso, stage: 'land', waiting: 2, cap: 12, done: 6, refused: { 'unmerged-conflict': 4, 'main-moved-overlap': 10 } }], // 출처: 내부 문서 `CONDUCTOR`
    'land',
  );
  const reduced = planStageCap({
    now: nowMs,
    stage: 'land',
    policy,
    signals: genuineSignals,
    current: 12,
    lastChangeAt: null,
    laneRoom: 16,
    ghShareLeft: 0.8,
  });
  if (reduced.conflictRate === null || Math.abs(reduced.conflictRate - 0.4) > 0.001 || reduced.cap >= 12) {
    return fail('genuine-40pct-did-not-step-down', reduced);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SLOT-CONFLICT-EXCLUDE-SERIAL',
    title: 'Land slot conflict rate excludes intentional hot-file serialization waits (main-moved-overlap): 10 serial waits + 0 real conflicts keeps cap 12; 40% genuine conflicts steps down',
    run: runSlotConflictExcludeSerial,
  },
];
