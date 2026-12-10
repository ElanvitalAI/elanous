// LIVE-OUTCOME-DONE-WHEN-1 — A simulation receipt cannot establish a live done-when outcome.
// Drives real `resolveLiveDoneWhenOutcome`, `resolveRunOutcome`, and `verifyLiveDoneWhenReceipt` across four concrete
// receipts (simulation-only, non-zero hints, PR head mismatch, valid real-host zero-hint matching PR head).
import { resolveLiveDoneWhenOutcome, resolveRunOutcome, verifyLiveDoneWhenReceipt } from '../../../self-implement/run-outcome.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const PR_HEAD = '11223344556677889900aabbccddeeff00112233';
const STALE_HEAD = '9999999999999999999999999999999999999999';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LIVE-OUTCOME-DONE-WHEN-1',
    title: 'A simulation receipt cannot establish a live done-when outcome',
    async run(ctx) {
      const simOnly = resolveLiveDoneWhenOutcome({
        hostKind: 'simulation',
        host: 'sim-universe',
        hints: 0,
        prHead: PR_HEAD,
        expectedPrHead: PR_HEAD,
        doneWhenPassed: true,
        simulationOnly: true,
      });

      const hinted = resolveLiveDoneWhenOutcome({
        hostKind: 'real-host',
        host: 'fixture-exec-host-1',
        hints: 1,
        prHead: PR_HEAD,
        expectedPrHead: PR_HEAD,
        doneWhenPassed: true,
      });

      const wrongHead = resolveLiveDoneWhenOutcome({
        hostKind: 'real-host',
        host: 'fixture-exec-host-1',
        hints: 0,
        prHead: STALE_HEAD,
        expectedPrHead: PR_HEAD,
        doneWhenPassed: true,
      });

      const liveReceipt = {
        hostKind: 'real-host' as const,
        host: 'fixture-exec-host-1',
        hints: 0,
        prHead: PR_HEAD,
        expectedPrHead: PR_HEAD,
        doneWhenPassed: true,
      };
      const liveCheck = verifyLiveDoneWhenReceipt(liveReceipt);
      const liveResolved = resolveRunOutcome({
        termination: 'completed',
        requireLiveDoneWhen: true,
        liveDoneWhenReceipt: liveReceipt,
      });

      ctx.recorder.event('run-outcome.simulation-rejected', simOnly);
      ctx.recorder.event('run-outcome.hinted-rejected', hinted);
      ctx.recorder.event('run-outcome.head-mismatch-rejected', wrongHead);
      ctx.recorder.event('run-outcome.live-verified', { liveCheck, liveResolved });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: 4,
        costUsd: 0,
        timeMs: 1,
      });

      const errors: string[] = [];
      if (simOnly.outcome !== 'abandoned' || !simOnly.rejectionReasons?.includes('simulation-only-receipt')) {
        errors.push(`simulation-only receipt was not rejected cleanly: ${JSON.stringify(simOnly)}`);
      }
      if (hinted.outcome !== 'abandoned' || !hinted.rejectionReasons?.includes('non-zero-hints')) {
        errors.push(`non-zero hints receipt was not rejected cleanly: ${JSON.stringify(hinted)}`);
      }
      if (wrongHead.outcome !== 'abandoned' || !wrongHead.rejectionReasons?.includes('pr-head-mismatch')) {
        errors.push(`PR head mismatch receipt was not rejected cleanly: ${JSON.stringify(wrongHead)}`);
      }
      if (!liveCheck.ok || liveResolved.outcome !== 'completed' || !liveResolved.verifiedLiveDoneWhen) {
        errors.push(`valid live receipt failed: ${JSON.stringify({ liveCheck, liveResolved })}`);
      }

      if (errors.length > 0) {
        const msg = errors.join('; ');
        return { ok: false, diff: msg, reason: msg };
      }
      return { ok: true, diff: null, reason: 'simulation-only receipt rejected while real-host zero-hint PR-head receipt passes' };
    },
  },
];
