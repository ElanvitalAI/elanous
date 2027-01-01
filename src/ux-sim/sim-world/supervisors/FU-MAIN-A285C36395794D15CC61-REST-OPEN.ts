import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createQueueIdleWatchdog } from '../../../tui/core/queue-idle-watchdog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Exercise the production queue and watchdog with only the clock and turn sink replaced.
export function measure() {
  let now = 1_000_000;
  let busy = false;
  const turns: { at: number; ids: (number | undefined)[] }[] = [];
  const queue = createNextTuiQueue({ now: () => now, log: () => {}, turnLifeLog: () => {} });
  const watchdog = createQueueIdleWatchdog({
    now: () => now, idle: () => !busy, queued: () => queue.autoDispatchCount, stallMs: 5_000,
    log: () => {}, wake: () => {
      const bundle = queue.drainNotices();
      if (bundle.kind === 'notices') { turns.push({ at: now - 1_000_000, ids: bundle.notices.map(n => n.msgId) }); busy = true; }
      return true;
    },
  });
  queue.onEnqueued(() => watchdog.noteQueued());
  const advance = (ms: number) => { while (now < 1_000_000 + ms) { now += 500; watchdog.tick(); } };
  const post = (id: number) => queue.enqueueNotice(`info ${id}`, 'seat-mail', { msgId: id, passive: true, mailClass: 'P2', mailIntent: 'info' });
  post(701); advance(20_000); post(702); advance(40_000); post(703); advance(59_500);
  const early = turns.length;
  advance(65_000); busy = false; advance(80_000);
  const other = createNextTuiQueue({ now: () => now, log: () => {}, turnLifeLog: () => {} });
  other.enqueueNotice('steward digest', 'seat-mail', { msgId: 801, passive: true, digestWindowMs: 600_000 });
  other.setSeatIdle(true);
  now += 60_000;
  const stewardEarly = other.autoDispatchCount;
  now += 540_000;
  const stewardDue = other.autoDispatchCount;
  return { early, turns, remaining: queue.count, stewardEarly, stewardDue };
}

const scenario: SimWorldScenario = {
  id: 'FU-MAIN-A285C36395794D15CC61-REST-OPEN',
  title: 'Idle info mail batches by the deadline',
  async run(ctx) {
    const observed = measure();
    const expected = { early: 0, turns: [{ at: 65_000, ids: [701, 702, 703] }], remaining: 0, stewardEarly: 0, stewardDue: 1 };
    ctx.recorder.event('idle-info-mail-batch', { expected, observed });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify({ expected, observed }), 'idle info mail deadline or steward window not met');
    return { ok: true };
  },
};
export const simWorldScenarios = [scenario] as const;
