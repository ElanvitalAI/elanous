import { loadSeatQuietPolicy, parseSeatQuietPolicy, seatGoalContinueEnabled } from '../../../seat/seat-quiet-policy.js';
import { createGoalContinue } from '../../../tui/input/goal-continue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-52448-PROOF',
  title: 'Verify seat continuation isolation under both policies',
  async run(ctx) {
    const shipped = loadSeatQuietPolicy({ overlay: doc => doc });
    const opOnly = parseSeatQuietPolicy({ goal_continue: {
      default: shipped.goalContinue.default, seats: { ...shipped.goalContinue.seats, OP: true },
    } });
    const peerDefault = parseSeatQuietPolicy({ goal_continue: { default: true, seats: { OP: false } } });
    const capped = { lines: ['Continue working.'], stopReason: 'max_turns' } as const;
    const exercise = (policy: typeof opOnly) => {
      const calls: string[] = [];
      const controller = (seat: string) => createGoalContinue({
        seat, isEnabled: () => seatGoalContinueEnabled(policy, seat),
        startTurnIfIdle(_text, opts) {
          calls.push(`${seat}:${opts.origin}`);
          return { opened: true, turnId: ctx.scenarioId };
        },
        log: () => {},
      });
      const op = controller('OP');
      const tc = controller('TC');
      op.noteTurnEnded(capped);
      tc.noteTurnEnded(capped);
      return { op: op.check(), tc: tc.check(), calls };
    };
    const isolated = exercise(opOnly);
    const activePeer = exercise(peerDefault);
    ctx.recorder.event('seat.continuation-isolation', { isolated, activePeer });
    if (!isolated.op.opened || isolated.tc.opened || isolated.tc.reason !== 'not-armed'
      || isolated.calls.join() !== 'OP:goal-continue') {
      return { ok: false, diff: `OP-only isolation: ${JSON.stringify(isolated)}` };
    }
    if (activePeer.op.opened || activePeer.op.reason !== 'not-armed' || !activePeer.tc.opened
      || activePeer.calls.join() !== 'TC:goal-continue') {
      return { ok: false, diff: `Default-active peer: ${JSON.stringify(activePeer)}` };
    }
    return { ok: true };
  },
}];
