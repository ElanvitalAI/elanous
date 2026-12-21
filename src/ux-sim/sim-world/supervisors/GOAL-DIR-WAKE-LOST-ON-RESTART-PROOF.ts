// DIR-WAKE-LOST-ON-RESTART — the scene. Synthetic clock, ledger and key loop at the real TUI entry points
// (createNextTuiWakeup · seatMailOnArrived · the idle-wake / turn door). No shadow mode.
// U1: a coordinator seat's scheduled self-wake is persisted, re-armed on a new session, and fires once
//     (an overdue wake fires late; a worker session never inherits it).
// U2: mail arriving for an idle coordinator seat starts a turn immediately instead of waiting in the TUI queue.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginContext } from '../../../plugins/core/types.js';
import { DIRECTOR_SEAT as seat } from '../../../seat/director-seat.js';
import { WAKEUP_RESTORE_DROP_AFTER_MS } from '../../../skills/tools/schedule-wakeup.js';
import { coordinatorWakeSeat, createNextTuiWakeup } from '../../../tui-client/next-wakeup.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createIdleWakeDoor } from '../../../tui/idle-wake-door.js';
import { createQueueFinishFirst } from '../../../tui/queue-finish-first.js';
import { createSeatMailArrivalWatcher } from '../../../tui/seat-mail-arrival.js';
import { seatMailOnArrived } from '../../../tui/seat-mail-on-arrived.js';
import { createEntryTurnDoor } from '../../../tui/turn-events/door-wire.js';
import type { SimWorldScenario } from '../types.js';

function boot(root: string, session: string, clock: { now: number }, timers: Map<number, { at: number; fn: () => void }>, rows: string[], env: NodeJS.ProcessEnv = { NODE_ENV: 'test' }) {
  let serial = timers.size;
  const tui = createNextTuiWakeup({
    seat, seatStateRoot: root, env, now: () => clock.now,
    isTurnRunning: () => false, getBufferText: () => '', getQueuedCount: () => 0,
    pendingKeyCount: () => 0, lastHumanKeyAt: () => 0, requestYield: () => true, notify: () => {},
    log: (_, event) => rows.push(event), turnLifeLog: () => {},
    holdScheduledWake: () => true,
    setTimer(fn, ms) { timers.set(++serial, { at: clock.now + ms, fn }); return serial; },
    clearTimer(id) { timers.delete(id as number); },
  });
  tui.bindSession(session);
  return tui;
}

const tick = (clock: { now: number }, timers: Map<number, { at: number; fn: () => void }>) => {
  for (const [id, timer] of [...timers]) if (timer.at <= clock.now) { timers.delete(id); timer.fn(); }
};

/** U1 — the saved wake survives the session restart and fires exactly once. */
async function restart(overdue: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'wake-seat-'));
  const clock = { now: Date.now() };
  const timers = new Map<number, { at: number; fn: () => void }>();
  const rows: string[] = [];
  try {
    const first = boot(root, 'before', clock, timers, rows);
    first.gate.noteHumanTurn();
    const saved = await first.tool!.handler({ action: 'schedule', delaySeconds: 60, reason: 'check delivery' }, {} as PluginContext);
    first.dispose();
    const child = boot(root, 'child', clock, timers, rows, { ELANOUS_HARNESS_ROLE: 'worker', NODE_ENV: 'test' });
    const childKept = child.scheduler.list().length;
    child.dispose();
    if (overdue) clock.now += WAKEUP_RESTORE_DROP_AFTER_MS + 61_000;
    const second = boot(root, 'after', clock, timers, rows);
    const restored = second.scheduler.list().length;
    tick(clock, timers);
    let early: string | null = null;
    if (!overdue) {
      early = second.takePendingIfIdle()?.input ?? null;
      clock.now += 60_000;
      tick(clock, timers);
    }
    const fired = second.takePendingIfIdle()?.input ?? null;
    second.dispose();
    const third = boot(root, 'again', clock, timers, rows);
    tick(clock, timers);
    const again = third.scheduler.list().length;
    third.dispose();
    return {
      saved: (saved as { saved?: boolean }).saved === true, timersLeft: timers.size, childKept, restored,
      early, late: rows.includes('restored-late'), fired, again, fires: rows.filter(e => e === 'fired').length,
    };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** U2 — idle coordinator mail opens a turn before any debounce, digest or pulse timer. */
function idleMail() {
  const queue = createNextTuiQueue({ turnLifeLog: () => {} });
  queue.setSeatIdle(true);
  queue.enqueueNotice('Older work', 'work-pull');
  const finish = createQueueFinishFirst({ opBatch: true });
  const rows: string[] = [];
  const started: number[] = [];
  const door = createEntryTurnDoor({
    humanFirst: () => null, nextIsHuman: () => false, log: () => {},
    onOffer() {
      const verdict = finish.decide(queue.logicalItems);
      if (!queue.autoDispatchCount || verdict.kind === 'hold' || verdict.kind === 'continue') return;
      if (!door.reserveAuto()) return;
      const bundle = queue.drainNotices(verdict.kind === 'pass-unheld' ? item => verdict.heldIds.includes(item.id) : undefined);
      if (bundle.kind === 'notices' && door.beginTurn()) {
        for (const notice of bundle.notices) if (notice.msgId !== undefined) started.push(notice.msgId);
      }
    },
  });
  const busy = () => door.door.busy();
  const idle = createIdleWakeDoor({ busy, queueWake: {}, injectKey: () => { door.door.offer('event'); return true; } });
  idle.register({ id: 'seat-mail' });
  const coordinator = coordinatorWakeSeat(seat);
  const watcher = createSeatMailArrivalWatcher('.', queue, {
    messages: { read: () => ({ seat, messages: [{ id: 7, from: 'SENDER', body: 'Review the delivery', kind: 'notice' }] }) },
    turnLifeLog: () => {}, log: () => {},
    onArrived: seatMailOnArrived({
      busy, queueWake: {}, injectKey: () => idle.knock('seat-mail'), schedule: () => {},
      ...(coordinator ? { coordinator: { seat: coordinator, wake: queue.wakeCoordinatorMail, log: (event: string) => { rows.push(event); } } } : {}),
    }),
  });
  watcher.poll();
  const evidence = { state: door.door.state(), started, pending: [...queue.pendingTexts], rows };
  watcher.stop();
  return evidence;
}

const scenario: SimWorldScenario = {
  id: 'GOAL-DIR-WAKE-LOST-ON-RESTART-PROOF',
  title: 'a coordinator wake survives restart and idle mail starts a turn',
  async run(ctx) {
    const onTime = await restart(false);
    const overdue = await restart(true);
    const mail = idleMail();
    const evidence = { onTime, overdue, mail };
    ctx.recorder.event('dir-wake-lost-on-restart', evidence);
    const wakeOk = (r: typeof onTime, late: boolean) =>
      r.saved && r.timersLeft === 0 && r.childKept === 0 && r.restored === 1 && r.early === null
      && r.fired?.includes('check delivery') === true && r.again === 0 && r.fires === 1 && r.late === late;
    const mailOk = mail.state === 'running' && mail.started.length === 1 && mail.started[0] === 7
      && mail.pending.length === 1 && mail.pending[0] === 'Older work' && mail.rows.length === 1
      && mail.rows[0] === 'turn-life:coordinator-mail-wake';
    if (!wakeOk(onTime, false) || !wakeOk(overdue, true) || !mailOk)
      return { ok: false, reason: 'coordinator wake lost on restart or idle mail stayed queued', diff: JSON.stringify(evidence) };
    return { ok: true };
  },
};

export const simWorldScenarios = [scenario] as const;
