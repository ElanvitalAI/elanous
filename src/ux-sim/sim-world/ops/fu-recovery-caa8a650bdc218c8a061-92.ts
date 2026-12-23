// FU-RECOVERY-CAA8A650BDC218C8A061-92 — Verify Main RED recovery and green main-status on main
import { catchTick } from '../../../kit/director-catch/live.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPORTED_REF = 'a31051b7e1630873f11cd3a06dccf74d1556992b';
const RECOVERED_HEAD = '8ddce0bcdeeaafd4253446695e4390172494dfd2';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-CAA8A650BDC218C8A061-92',
    title: 'Verify Main RED recovery and green main-status on main',
    async run(ctx) {
      const root = ctx.universeRoot;
      let tip = REPORTED_REF;
      let now = new Date('2026-12-21T12:40:00Z');
      const clock = () => now;
      const gate = mainRatchetGate(root, () => tip, async () => [], undefined, undefined, undefined, clock);
      const tick = () => catchTick(root, +now, {
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? tip : '25' }),
        hosts: () => ['left', 'right'],
        decisions: [],
        snapshot: { at: +now, count: 1 },
        door: () => ({ rc: 0, out: '' }),
      }).result.active;

      await refreshMain(root, {
        gate,
        clock,
        ready: () => true,
        async check(head) {
          ctx.recorder.event('main.check', { head, verdict: 'red' });
          return { rc: 1, out: 'FAIL' };
        },
      });
      const redStatus = mainStatus(root, now, tip);
      const redActive = tick();
      if (redStatus.status !== 'red' || !redActive.includes('Main RED:' + REPORTED_REF)) {
        return simWorldFailure(
          JSON.stringify({ status: redStatus.status, active: redActive }),
          'Expected Main RED to be reported for ' + REPORTED_REF,
        );
      }

      tip = RECOVERED_HEAD;
      now = new Date('2026-12-23T09:33:00Z');
      await refreshMain(root, {
        gate,
        clock,
        ready: () => true,
        async check(head) {
          ctx.recorder.event('main.check', { head, verdict: 'green' });
          return { rc: 0, out: '' };
        },
      });
      const greenStatus = mainStatus(root, now, tip);
      const greenActive = tick();
      if (greenStatus.status !== 'green' || greenActive.some(line => line.startsWith('Main RED:'))) {
        return simWorldFailure(
          JSON.stringify({ status: greenStatus.status, active: greenActive }),
          'Expected green main-status to clear Main RED on ' + RECOVERED_HEAD,
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2, timeMs: 10 });
      return { ok: true };
    },
  },
];
