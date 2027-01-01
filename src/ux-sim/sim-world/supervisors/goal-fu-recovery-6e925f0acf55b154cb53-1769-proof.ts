import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { hostScheduleRun } from '../../../loops/host-schedule-run.js';
import type { SimWorldScenario } from '../types.js';

const GRAPH_ID = 'cron-hq-retire-old-daily';
const WINDOW = '2026-12-13T18:49:12.705Z';
const EXPECTED_OUTCOME = 'ok';
const EXPECTED_EXIT_CODE = 0;
const EXPECTED_STDERR = '';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-6E925F0ACF55B154CB53-1769-PROOF',
  title: 'cron hq retire old daily runs with runtime root',
  async run(ctx) {
    const runtimeRoot = resolve(import.meta.dir, '../../../..');
    const stateRoot = join(ctx.universeRoot, 'state');
    const seatState = join(ctx.universeRoot, 'seat-state');
    mkdirSync(seatState, { recursive: true });
    const env = { ...process.env };
    delete env.ELANOUS_RUNTIME_ROOT;
    delete env.ELANOUS_GRAPH_CONTEXT;

    const result = await hostScheduleRun({
      graphId: GRAPH_ID,
      runId: 'sim-runtime-root-0',
      input: {
        window: WINDOW,
        stage: 'live',
        vars: { stateRoot, seatState },
      },
      nodeInput: {
        command: 'bun "$ELANOUS_RUNTIME_ROOT/src/loops/host-schedule-run.ts" --dry-run',
        timeout_sec: 30, // Source: R-TST17; fixture allowance above the 1.85s run recorded in evidence/FU-RECOVERY-6E925F0ACF55B154CB53-1769.md, not a production limit.
      },
    }, { home: ctx.universeRoot, runtimeRoot, env });

    ctx.recorder.event('host-schedule.runtime-root-fixture', {
      outcome: result.outcome,
      exitCode: result.exitCode,
      stderr: result.stderrTail,
    });

    if (result.outcome !== EXPECTED_OUTCOME) return { ok: false, diff: `expected outcome ${EXPECTED_OUTCOME}, got ${result.outcome}` };
    if (result.exitCode !== EXPECTED_EXIT_CODE) return { ok: false, diff: `expected exit ${EXPECTED_EXIT_CODE}, got ${String(result.exitCode)}` };
    if (result.stderrTail !== EXPECTED_STDERR) return { ok: false, diff: `expected empty stderr, got ${result.stderrTail}` };
    return { ok: false, diff: 'actual deployed trigger command and failure evidence unavailable; fixture alone cannot prove recovery' };
  },
}];
