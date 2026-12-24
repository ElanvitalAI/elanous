import { parseSeatQuietPolicy, seatGoalContinueEnabled, type SeatQuietPolicy } from '../../../seat/seat-quiet-policy.js';
import { createGoalContinue, isGoalContinueEnabledByEnv } from '../../../tui/input/goal-continue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-SEAT-GOAL-CONTINUE-SWITCH-ISOLATION',
  title: 'Disabling OP preserves continuation for each other seat',
  async run(ctx) {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
    const on = parseSeatQuietPolicy({ goal_continue: { default: true, seats: {} } });
    const off = parseSeatQuietPolicy({ goal_continue: { default: true, seats: { OP: false } } });
    const turn = (policy: SeatQuietPolicy, seat: string) => {
      const calls: string[] = [];
      const controller = createGoalContinue({
        seat,
        isEnabled: () => isGoalContinueEnabledByEnv(env) && seatGoalContinueEnabled(policy, seat),
        startTurnIfIdle: (_text, opts) => { calls.push(opts.origin); return { opened: true, turnId: seat }; },
        defer: () => {}, notify: () => {}, log: () => {},
      });
      controller.noteTurnEnded({ lines: ['Step 1 complete. Remaining work is unfinished.'] });
      const result = controller.check();
      return { calls, opened: result.opened };
    };
    const before = Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map(seat => [seat, turn(on, seat)]));
    const after = Object.fromEntries(['OP', 'TC', 'MK', 'UX'].map(seat => [seat, turn(off, seat)]));
    ctx.recorder.event('seat.goal-continue-isolation', { before, after });
    if (!before.OP?.opened || before.OP.calls.join() !== 'goal-continue') return { ok: false, diff: `OP baseline did not continue: ${JSON.stringify(before)}` };
    if (after.OP?.opened || after.OP?.calls.length !== 0) return { ok: false, diff: `OP continued after disabling: ${JSON.stringify(after)}` };
    for (const seat of ['TC', 'MK', 'UX']) {
      if (!before[seat]?.opened || before[seat]?.calls.join() !== 'goal-continue' || JSON.stringify(after[seat]) !== JSON.stringify(before[seat])) {
        return { ok: false, diff: `${seat} changed when OP was disabled: ${JSON.stringify({ before, after })}` };
      }
    }
    return { ok: true };
  },
}];
