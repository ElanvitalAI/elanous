// NOT-SEEN-PR-COUNTS-TWICE — A PR the decide pass had no time for twice counts as twice
import { rmSync } from 'node:fs';
import { orderPinPlan } from '../../../kit/elan-organ/self-levers-train.js';
import { readLedger, tickLand } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { TrainWorld } from './train-desk.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NOT-SEEN-PR-COUNTS-TWICE',
    title: 'A PR the decide pass had no time for twice counts as twice',
    async run(ctx) {
      const w = new TrainWorld(() => ({ mins: 30, end: 'merge' }), 20);
      try {
        w.addPr(81201, { files: ['src/other-1.ts'] });
        w.addPr(81202, { files: ['src/shared-twice.ts'] });

        const pass = async () => {
          let ms = 0;
          const base = w.deps({ desk: true, clock: () => ms });
          return tickLand({ ...base, decideBudgetSec: 1, receipt: (n, h) => { ms += 2000; return base.receipt(n, h); } });
        };

        await pass();
        const twiceAfterFirst = readLedger(w.stateRoot).filter(r => r.pr === 81202 && r.event === 'not-seen');
        if (twiceAfterFirst.length !== 1) {
          return simWorldFailure(JSON.stringify({ count: twiceAfterFirst.length, expected: 1 }), 'expected 1 not-seen row after first pass');
        }

        w.now += 10 * 60_000;
        const target = w.prs.get(81202)!;
        w.prs.delete(81202);
        w.addPr(81200, { files: ['src/other-0.ts'] });
        w.prs.set(81202, target);
        w.addPr(81203, { files: ['src/shared-once.ts'] });

        await pass();
        const ledger = readLedger(w.stateRoot);
        const twiceRows = ledger.filter(r => r.pr === 81202 && r.event === 'not-seen');
        const onceRows = ledger.filter(r => r.pr === 81203 && r.event === 'not-seen');
        if (twiceRows.length !== 2) {
          return simWorldFailure(JSON.stringify({ twiceCount: twiceRows.length, expected: 2 }), 'twice-skipped PR must record 2 not-seen rows even when text is unchanged');
        }
        if (twiceRows[0]!.why !== twiceRows[1]!.why) {
          return simWorldFailure(JSON.stringify({ first: twiceRows[0]!.why, second: twiceRows[1]!.why }), 'expected unchanged not-seen text across both passes');
        }
        if (onceRows.length !== 1) {
          return simWorldFailure(JSON.stringify({ onceCount: onceRows.length, expected: 1 }), 'once-skipped PR must record 1 not-seen row');
        }

        // Add peer PRs on each shared file so orderPinPlan can form a lane for any classified victim.
        w.addPr(81204, { files: ['src/shared-twice.ts'] });
        w.addPr(81205, { files: ['src/shared-once.ts'] });
        const plan = orderPinPlan({
          ledger,
          prs: [...w.prs.values()],
          pinned: new Set(),
          room: 4,
        }, w.now + 60_000);

        const twiceIsVictim = plan.victims.includes(81202);
        const twiceHasLane = plan.pins.some(p => p.file === 'src/shared-twice.ts' && p.prs[0] === 81202 && p.prs.includes(81204));
        const onceIsVictim = plan.victims.includes(81203);
        const onceHasLane = plan.pins.some(p => p.file === 'src/shared-once.ts');

        ctx.recorder.event('not-seen-victim-check', {
          twiceCount: twiceRows.length,
          onceCount: onceRows.length,
          twiceIsVictim,
          twiceHasLane,
          onceIsVictim,
          onceHasLane,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: Number(twiceIsVictim && twiceHasLane) + Number(!onceIsVictim && !onceHasLane) });

        if (!twiceIsVictim || !twiceHasLane) {
          return simWorldFailure(JSON.stringify({ victims: plan.victims, pins: plan.pins }), 'twice-skipped PR must be a decide-budget victim eligible for a train lane');
        }
        if (onceIsVictim || onceHasLane) {
          return simWorldFailure(JSON.stringify({ victims: plan.victims, pins: plan.pins }), 'once-skipped PR must not be a decide-budget victim');
        }

        return { ok: true };
      } finally {
        rmSync(w.dir, { recursive: true, force: true });
      }
    },
  },
];
