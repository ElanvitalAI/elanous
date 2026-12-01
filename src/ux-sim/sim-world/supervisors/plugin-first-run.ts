// SIM-WORLD supervisors · PLUGIN-FIRST-RUN (0.4.9 P1):
// Verifies the 3-step `eln plugin try guardian` first-run flow (simulate -> install -> live)
// in an isolated test universe with English user-facing output across seeds 1-5 on legacy & graph.
import { join } from 'node:path';
import {
  capturePluginTrySnapshot,
  formatPluginTryReport,
  tryPluginFirstRun,
} from '../../../plugins/install/plugin-try.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runPluginFirstRunScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const sandbox = join(ctx.universeRoot, `try-guardian-${ctx.engine}-${ctx.seed}`);
  const result = await tryPluginFirstRun('guardian', { stateRoot: sandbox, seed: ctx.seed });

  if (!result.ok) return fail('plugin-try-failed', result);
  if (result.triggerStage !== 'live') return fail('trigger-not-live', result);
  if (result.steps.length !== 3 || !result.steps.every((s) => s.status === 'pass')) {
    return fail('steps-incomplete', result.steps);
  }

  const report = formatPluginTryReport(result);
  if (/[\uAC00-\uD7A3]/.test(report)) return fail('non-english-user-copy', report);
  if (!report.includes('Step 1/3 [PASS]') || !report.includes('Step 3/3 [PASS]')) {
    return fail('missing-step-markers', report);
  }

  const snapshot = capturePluginTrySnapshot(result);
  if (!snapshot.includes('Ready & live in isolated sandbox')) {
    return fail('snapshot-missing-status', snapshot);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PLUGIN-FIRST-RUN-GUARDIAN-TRY',
    title: 'PLUGIN-FIRST-RUN runs `eln plugin try guardian` (simulate -> install -> live) in an empty sandbox with plain-English output and snapshot',
    run: runPluginFirstRunScenario,
  },
];
