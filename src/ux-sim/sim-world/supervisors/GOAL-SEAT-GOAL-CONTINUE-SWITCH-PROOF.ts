import { loadSeatQuietPolicy, parseSeatQuietPolicy, seatGoalContinueEnabled } from '../../../seat/seat-quiet-policy.js';
import { createGoalContinue } from '../../../tui/input/goal-continue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-SEAT-GOAL-CONTINUE-SWITCH-PROOF',
  title: 'SEAT-GOAL-CONTINUE-SWITCH — cancel a pending continuation when OP switches off',
  async run(ctx) {
    // Read the shipped defaults without a live ledger. Only OP opts in.
    const off = loadSeatQuietPolicy({ overlay: doc => doc });
    const on = parseSeatQuietPolicy({ goal_continue: {
      default: off.goalContinue.default, seats: { ...off.goalContinue.seats, OP: true },
    } });
    let policy = off;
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
    const capped = { lines: ['작업을 이어가겠습니다.'], stopReason: 'max_turns' } as const;
    op.noteTurnEnded(capped);
    const initial = op.check();
    policy = on;
    tc.noteTurnEnded(capped);
    const other = tc.check();
    op.noteTurnEnded(capped);
    const pending = op.isArmed();
    policy = off;
    const cancelled = op.check();
    policy = on;
    const stale = op.check();
    op.noteTurnEnded(capped);
    const fresh = op.check();

    const trace = { initial, other, pending, cancelled, stale, fresh, calls };
    ctx.recorder.event('seat.goal-continue-switch', trace);
    if (initial.reason !== 'not-armed' || other.reason !== 'not-armed' || !pending
      || cancelled.opened || cancelled.reason !== 'Disabled'
      || stale.reason !== 'not-armed' || !fresh.opened || calls.join() !== 'OP:goal-continue') {
      return { ok: false, diff: JSON.stringify(trace) };
    }
    return { ok: true };
  },
}];
