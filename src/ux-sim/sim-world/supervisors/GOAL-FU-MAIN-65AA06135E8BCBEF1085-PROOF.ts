// Pin the real train-solo-tsc-any-code-error entry point changed by 9f7228066efa28c5235e359867be49cc6bada88c (#53408):
// solo TS7053/TS18004 ripple blames culprit once with train.main-probe trace; probe failures, lost hold rows, and re-offered culprit heads are never read as success.
import { simWorldScenarios as trainSoloScenarios } from '../land/train-solo-tsc-any-code-error.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-65AA06135E8BCBEF1085-PROOF',
    title: 'Solo TS7053/TS18004 ripple blames culprit once; probe failures, lost hold rows, and re-offered culprit heads are never read as success',
    async run(ctx) {
      const target = trainSoloScenarios.find(s => s.id === 'TRAIN-SOLO-TSC-ANY-CODE-ERROR');
      if (!target) {
        return { ok: false, reason: 'TRAIN-SOLO-TSC-ANY-CODE-ERROR missing', diff: 'land entry point TRAIN-SOLO-TSC-ANY-CODE-ERROR was not found' };
      }
      let observed: Record<string, Record<string, unknown>> | undefined;
      const doneChecks: Record<string, unknown>[] = [];
      const recorder = {
        ...ctx.recorder,
        event(kind: string, data?: Readonly<Record<string, unknown>>) {
          ctx.recorder.event(kind, data);
          if (kind === 'observed' && data) observed = data as Record<string, Record<string, unknown>>;
          if (kind === 'done-when' && data) doneChecks.push(data as Record<string, unknown>);
        },
      };
      const outcome = await target.run({ ...ctx, recorder });
      const head = '0bd17f10c304';
      const literalChecks = [
        {
          name: 'ts7',
          got: observed?.ts7 && [observed.ts7.builds, observed.ts7.mainProbes, observed.ts7.trace, observed.ts7.culprits, observed.ts7.culpritRows, observed.ts7.culpritHeads, observed.ts7.holds, observed.ts7.status],
          want: [1, 1, ['green', 'train.check', 'train.culprit'], [46892], 1, [[46892, head]], 0, 'done'],
        },
        {
          name: 'ts18',
          got: observed?.ts18 && [observed.ts18.builds, observed.ts18.mainProbes, observed.ts18.trace, observed.ts18.culprits, observed.ts18.culpritRows, observed.ts18.culpritHeads, observed.ts18.holds, observed.ts18.status],
          want: [1, 1, ['green', 'train.check', 'train.culprit'], [46892], 1, [[46892, head]], 0, 'done'],
        },
        {
          name: 'ts5',
          got: observed?.ts5 && [observed.ts5.status, observed.ts5.culprits],
          want: ['done', []],
        },
        {
          name: 'shared',
          got: observed?.shared && [observed.shared.trace, observed.shared.culprits, observed.shared.status],
          want: [['red', 'train.check'], [], 'done'],
        },
        {
          name: 'probeThrow',
          got: observed?.probeThrow && [observed.probeThrow.mainProbes, observed.probeThrow.culprits, observed.probeThrow.status === 'done'],
          want: [1, [], false],
        },
        {
          name: 'probeUnmeasured',
          got: observed?.probeUnmeasured && [observed.probeUnmeasured.trace, observed.probeUnmeasured.culprits, observed.probeUnmeasured.holds, observed.probeUnmeasured.classifyHolds, observed.probeUnmeasured.status],
          want: [['unmeasured', 'train.check'], [], 1, 1, 'done'],
        },
        {
          name: 'holdLost',
          got: observed?.holdLost && [observed.holdLost.holdAttempts, observed.holdLost.status, observed.holdLost.holds, observed.holdLost.culprits],
          want: [1, 'failed', 0, []],
        },
        {
          name: 'reride',
          got: observed?.reride,
          want: { concurrent: [true, true], restarted: true, newHead: false, rides: 0 },
        },
      ];
      const failed = literalChecks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
      const ok = outcome.ok && doneChecks.length === 8 && doneChecks.every(d => d.pass === true) && !failed;
      ctx.recorder.event('fu-main-65aa06135e8bcbef1085-proof', {
        ok,
        outcome,
        doneCount: doneChecks.length,
        failed: failed ?? null,
      });
      return ok
        ? { ok: true }
        : { ok: false, reason: failed?.name ?? (outcome.ok ? undefined : outcome.reason) ?? 'FU-MAIN-65AA06135E8BCBEF1085 proof mismatch', diff: JSON.stringify({ outcome, failed: failed ?? null, doneCount: doneChecks.length }) };
    },
  },
];
