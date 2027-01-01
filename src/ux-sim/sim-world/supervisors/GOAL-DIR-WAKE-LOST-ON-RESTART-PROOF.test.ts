// DIR-WAKE-LOST-ON-RESTART · synthetic clock, ledger and key loop at the production TUI boundaries.
// The scene passes on both engines; the pinned mutation (seat file off, session binder back, mail wake off) is RED.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { SimWorldEngine, SimWorldScenarioContext } from '../types.js';
import { prove, simWorldScenarios } from './GOAL-DIR-WAKE-LOST-ON-RESTART-PROOF.js';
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

for (const overdue of [false, true]) test(`new coordinator session fires a saved wake once · overdue=${overdue}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'wake-seat-'));
  let now = Date.now();
  const timers = new Map<number, { at: number; fn: () => void }>();
  let serial = 0;
  const tick = () => {
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  };
  const rows: string[] = [];
  const boot = (session: string, env: NodeJS.ProcessEnv = {}) => {
    const tui = createNextTuiWakeup({
      seat, seatStateRoot: root, env, now: () => now,
      isTurnRunning: () => false, getBufferText: () => '', getQueuedCount: () => 0,
      pendingKeyCount: () => 0, lastHumanKeyAt: () => 0, requestYield: () => true, notify: () => {},
      log: (_, event) => rows.push(event), turnLifeLog: () => {},
      holdScheduledWake: () => true,
      setTimer(fn, ms) { timers.set(++serial, { at: now + ms, fn }); return serial; },
      clearTimer(id) { timers.delete(id as number); },
    });
    tui.bindSession(session);
    return tui;
  };
  try {
    const first = boot('before');
    first.gate.noteHumanTurn();
    const result = await first.tool!.handler({ action: 'schedule', delaySeconds: 60, reason: 'check delivery' }, {} as PluginContext);
    expect(result).toMatchObject({ saved: true });
    first.dispose();
    expect(timers.size).toBe(0);
    const child = boot('child', { ELANOUS_HARNESS_ROLE: 'worker' });
    expect(child.scheduler.list()).toHaveLength(0);
    child.dispose();
    if (overdue) now += WAKEUP_RESTORE_DROP_AFTER_MS + 61_000;
    const second = boot('after');
    expect(second.scheduler.list()).toHaveLength(1);
    tick();
    if (!overdue) {
      expect(second.takePendingIfIdle()).toBeNull();
      now += 60_000;
      tick();
    } else expect(rows).toContain('restored-late');
    expect(second.takePendingIfIdle()?.input).toContain('check delivery');
    second.dispose();
    const third = boot('again');
    tick();
    expect(third.scheduler.list()).toHaveLength(0);
    expect(rows.filter(e => e === 'fired')).toHaveLength(1);
    third.dispose();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('idle coordinator mail starts a turn before any debounce, digest or pulse timer', () => {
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
  expect(door.door.state()).toBe('running');
  expect(started).toEqual([7]);
  expect(queue.pendingTexts).toEqual(['Older work']);
  expect(rows).toEqual(['turn-life:coordinator-mail-wake']);
  watcher.stop();
});

for (const engine of ['legacy', 'graph'] as const satisfies readonly SimWorldEngine[]) {
  test(`GOAL-DIR-WAKE-LOST-ON-RESTART-PROOF is green on ${engine} and the disabling mutation is RED`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'dir-wake-scene-'));
    const events: { kind: string; data: unknown }[] = [];
    try {
      const ctx = {
        world: 'supervisors', scenarioId: simWorldScenarios[0]!.id, seed: 1, engine, universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5, device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.map(e => e.kind)).toEqual(['dir-wake-lost-on-restart', 'real-tui-wake-mail', 'dir-wake-lost-on-restart-u1']);
      const disabled = await prove(true);
      expect(disabled.ok).toBe(false);
      expect(disabled.reason).toBe('fix-disabled');
      const lost = disabled.evidence as { onTime: { restored: number; fired: string | null }; mail: { state: string; started: number[] } };
      expect(lost.onTime.restored).toBe(0);
      expect(lost.onTime.fired).toBeNull();
      expect(lost.mail.state).not.toBe('running');
      expect(lost.mail.started).toEqual([]);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 420_000);
}
