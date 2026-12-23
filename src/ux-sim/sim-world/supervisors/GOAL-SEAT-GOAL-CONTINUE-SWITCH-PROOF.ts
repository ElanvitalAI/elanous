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
    // An explicit OP override must not disable a different, enabled seat.
    // No global environment switch is needed for this per-seat decision.
    let policy = parseSeatQuietPolicy({ goal_continue: { default: true, seats: { OP: false } } });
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
    tc.noteTurnEnded(capped);
    const peerActive = tc.check();
    if (initial.opened || initial.reason !== 'not-armed' || !peerActive.opened || calls.join() !== 'TC:goal-continue') {
      return { ok: false, diff: `Per-seat goal-continue isolation failed: ${JSON.stringify({ initial, peerActive, calls })}` };
    }
    calls.length = 0;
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

    const trace = { initial, peerActive, other, pending, cancelled, stale, fresh, calls };
    ctx.recorder.event('seat.goal-continue-switch', trace);
    if (other.opened || other.reason !== 'not-armed' || !pending
      || cancelled.opened || cancelled.reason !== 'Disabled'
      || stale.reason !== 'not-armed' || !fresh.opened || calls.join() !== 'OP:goal-continue') {
      return { ok: false, diff: JSON.stringify(trace) };
    }
    return { ok: true };
  },
}];
