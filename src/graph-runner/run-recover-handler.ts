// HARNESS-GRAPH-SLICE-2C — `handler:run-recover-decide` for graphs/units/run-recover.yaml (the harness graph's recovery
// node). The decision is the run supervisor's own decideNextRun (src/self-dev/run-supervisor.ts), unchanged: this handler
// only maps its action to the unit's exits. Lazily imported — the run supervisor module is heavy and the runner registry
// must not load it at start.
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const runRecoverHandler: InProcessHandler = async (context: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
  const envelope = isObj(context.input) ? context.input : {};
  const ctx = isObj(envelope.context) ? envelope.context : {};
  const evidence = (extra: Record<string, unknown>) => ({ handler: 'run-recover-decide', ...extra });
  if (!Array.isArray(ctx.results) || ctx.results.length === 0 || !ctx.results.every(isObj)) {
    return { ok: true, outcome: 'failed', result: { reason: 'no-run-results' }, evidence: evidence({ source: 'none' }) };
  }
  const { decideNextRun } = await import('../self-dev/run-supervisor.js');
  type Input = Parameters<typeof decideNextRun>[0];
  const decision = decideNextRun({
    results: ctx.results as unknown as Input['results'],
    ...(Array.isArray(ctx.history) ? { history: ctx.history as unknown as Input['history'] } : {}),
    ...(isObj(ctx.limits) ? { limits: ctx.limits as unknown as Input['limits'] } : {}),
  });
  const outcome = decision.action === 'relaunch' ? 'rerun' : decision.action === 'add-repair-task' ? 'repair' : 'needs-human';
  return {
    ok: true,
    outcome,
    result: {
      action: decision.action, ...(decision.stopReason ? { stopReason: decision.stopReason } : {}), why: decision.why, round: decision.round,
      rerunnable: decision.rerunnable, reworkable: decision.reworkable, decomposable: decision.decomposable,
      repairable: decision.repairable, relaunchOnMain: decision.relaunchOnMain, needsHuman: decision.needsHuman,
    },
    evidence: evidence({ source: 'decideNextRun' }),
  };
};
