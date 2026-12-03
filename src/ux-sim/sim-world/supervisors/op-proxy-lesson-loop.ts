// SIM-WORLD supervisors · OP-PROXY-LESSON-LOOP (0.4.2 P0).
// Drives the real synthetic lesson-loop receipt (src/loops/op-proxy-lesson-receipt.ts) across all 7 done-when
// scenarios (incident -> card -> next retro readback -> required items -> op-eval first line -> KPI before/after/fall;
// actionless retro incomplete; duplicate + concurrent one card; card-write failure visible; readback failure visible;
// restart durability; large-incident edge) in a fresh throwaway test universe per seed/engine.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLessonLoopReceipt } from '../../../loops/op-proxy-lesson-receipt.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const EXPECTED_SCENARIO_IDS = [
  'incident-card-retro-kpi',
  'actionless-retro-incomplete',
  'duplicate-and-concurrent-one-card',
  'card-write-failure-visible',
  'readback-failure-visible',
  'restart-keeps-card-and-retro',
  'large-incident-edge',
] as const;

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runOpProxyLessonLoop(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-op-proxy-s${ctx.seed}-`));
  try {
    const receipt = await runLessonLoopReceipt({ root });
    const ids = receipt.scenarios.map(s => s.id);
    if (ids.join(',') !== EXPECTED_SCENARIO_IDS.join(',')) {
      return fail('scenario-list-mismatch', { expected: EXPECTED_SCENARIO_IDS, got: ids });
    }
    const failed = receipt.scenarios.filter(s => !s.pass);
    if (!receipt.pass || failed.length !== 0) {
      return fail('scenario-failed', failed);
    }

    const main = receipt.scenarios[0]!.observed;
    if (
      main.cards !== 1
      || main.readback !== true
      || main.opEvalFirstLine !== true
      || main.requiredItems !== true
      || main.filledComplete !== true
      || main.kpiBefore !== 0
      || main.kpiAfter !== 1
      || main.kpiLater !== 0
    ) {
      return fail('main-scenario-invariant', main);
    }

    // Record only deterministic per-scenario metrics so legacy and graph engines replay identically.
    ctx.recorder.event('op-proxy-lesson-loop.receipt', {
      seed: ctx.seed,
      universe: receipt.universe,
      pass: receipt.pass,
      scenarios: receipt.scenarios.map(s => ({
        id: s.id,
        required: s.required,
        pass: s.pass,
      })),
      kpi: {
        before: main.kpiBefore,
        after: main.kpiAfter,
        later: main.kpiLater,
      },
      cards: main.cards,
      readback: main.readback,
      opEvalFirstLine: main.opEvalFirstLine,
      requiredItems: main.requiredItems,
      filledComplete: main.filledComplete,
    });

    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-OP-PROXY-LESSON-LOOP',
    title: 'OP-PROXY-LESSON-LOOP: Claude OP proxy incident -> card -> next retro readback + KPI + 5 failure/edge paths',
    run: runOpProxyLessonLoop,
  },
];
