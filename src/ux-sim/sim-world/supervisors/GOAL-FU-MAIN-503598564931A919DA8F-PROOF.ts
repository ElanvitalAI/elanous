import { runChildHarnessPregateScene } from '../land/child-harness-pregate-from-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-503598564931A919DA8F-PROOF',
  title: 'Failed worker transfer must not count origin preflight as worker invocation',
  async run(ctx) {
    const result = await runChildHarnessPregateScene({ ...ctx, failScp: true });
    if (!result.observation) {
      const detail = result.ok ? 'unknown' : result.diff ?? result.reason ?? 'unknown';
      ctx.recorder.event('failed-worker-transfer-unmeasured', { diff: detail });
      return { ok: false, reason: 'failed worker transfer was not reached', diff: `failed worker transfer was not reached: ${detail}` };
    }
    const failure = result.observation.sshFailure;
    const observed = {
      ok: result.ok,
      gateStatus: failure?.gateStatus,
      workerInvoked: failure?.workerInvoked,
      greenReceiptExists: failure?.greenReceiptExists,
      state: failure?.outcome.state,
      prDraftAfter: failure?.prDraftAfter,
    };
    const expected = {
      ok: true,
      gateStatus: 'RECEIPT_SYNC_RED',
      workerInvoked: false,
      greenReceiptExists: false,
      state: 'draft',
      prDraftAfter: true,
    };
    ctx.recorder.event('failed-worker-transfer', { observed, expected, diff: result.ok ? null : result.diff ?? result.reason });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return { ok: false, diff: `failed worker transfer: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}; ${result.ok ? '' : result.diff ?? result.reason}` };
    }
    return { ok: true };
  },
}];
