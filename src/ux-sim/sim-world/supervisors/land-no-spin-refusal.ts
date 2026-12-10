// LAND-NO-SPIN-1 — baseline-failing-focused refusal is baseline-debt and carries next.
import { resolvePrLandRefusal, observeDirectPrLandRefusal } from '../../../cli/pr-land-refusal.js';
import { debug } from '../../../debug/log.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-NO-SPIN-REFUSAL',
    title: 'baseline-failing-focused refusal is baseline-debt and carries next',
    async run(ctx) {
      const injected = '✗ pregate: baseline-failing-focused (2 fail on head, same 2 fail on main)';
      const baselineVerdict = resolvePrLandRefusal(injected);
      const draftVerdict = resolvePrLandRefusal('✗ expected-head: PR OPEN non-draft, matching local HEAD and clean worktree required', { isDraft: true });
      const unknownVerdict = resolvePrLandRefusal('✗ unexpected: unrecognized refusal line');

      const observed: Array<Record<string, unknown>> = [];
      const off = debug.registerSink({
        name: `sim-land-no-spin-refusal-${ctx.seed}`,
        emit: (row) => {
          if (row.event === 'graph-edge-taken' && row.data) observed.push(row.data as Record<string, unknown>);
        },
      });
      try {
        observeDirectPrLandRefusal(injected);
      } finally {
        off();
      }

      const row = observed[0];
      ctx.recorder.event('land.no-spin.refusal', {
        baselineVerdict,
        draftVerdict,
        unknownVerdict,
        observedCount: observed.length,
        observedRow: row ?? null,
      });

      const ok =
        baselineVerdict.class === 'baseline-debt'
        && baselineVerdict.prFault === false
        && baselineVerdict.next.trim().length > 0
        && baselineVerdict.owner === 'RUN-DOCTOR'
        && draftVerdict.class === 'draft'
        && draftVerdict.prFault === true
        && draftVerdict.next.trim().length > 0
        && unknownVerdict.class === 'other'
        && unknownVerdict.next.trim().length > 0
        && observed.length === 1
        && row?.refusalClass === 'baseline-debt'
        && row?.prFault === false
        && typeof row?.next === 'string'
        && row.next.trim().length > 0;

      if (!ok) {
        return {
          ok: false,
          reason: 'refusal-verdict-mismatch',
          diff: JSON.stringify({ baselineVerdict, draftVerdict, unknownVerdict, row }),
        };
      }
      return { ok: true };
    },
  },
];
