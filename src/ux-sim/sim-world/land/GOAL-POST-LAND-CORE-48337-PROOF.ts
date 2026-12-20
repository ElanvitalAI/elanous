// GOAL-POST-LAND-CORE-48337-PROOF — POST-LAND-CORE-48337 (0.4.22) · the review of #48337 (DIR-WAKE-LOST-ON-RESTART).
// S: ① the scheduler deleted (and saved the deletion of) a one-shot the instant the door parked its turn — if a person typed or the
//    door withdrew the turn before the input loop took it, the wake was gone · ② a second, passive TUI also bound the coordinator
//    seat's wakeups.json and could restore, fire and overwrite the owner's wakes.
// Q: through the real next-TUI wakeup (internal-turn gate · scheduler · seat file), does a one-shot whose parked turn was declined
//    stay on the seat file and come back to open a turn later, spend itself exactly once when the loop takes the turn, survive a
//    restart while its turn is parked — and does a passive TUI leave the seat file alone while the owner restores it?
// REAL path: createNextTuiWakeup (createInternalTurnGate · createDashboardWakeupScheduler · seat wakeups.json persistence ·
//   takePendingIfIdle · awaitTurnStart) · the ScheduleWakeup host tool. Fakes: the clock and timers · the person (a draft typed
//   between the door's yes and the loop's take) · the seat state root (the universe).
// Literal expectations · no ssh · no LLM · no shadow mode. (Finding ③ — the mail proof through entry.ts dispatchQueued — is not here.)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext } from '../../../plugins/core/types.js';
import { DIRECTOR_SEAT as seat } from '../../../seat/director-seat.js';
import { coordinatorWakeSeat, createNextTuiWakeup, SEAT_CAP_START_WAIT_MS } from '../../../tui-client/next-wakeup.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48337-PROOF',
  title: '예약 깨움은 실제 턴 인수까지 보존(사람이 끼면 재무장 · 인수되면 1회 소비 · 대기 중 재기동도 복원) · 수동 TUI 는 자리 wakeups.json 을 건드리지 않는다',
  async run(ctx) {
    const root = join(ctx.universeRoot, `wake-${ctx.engine}-${ctx.seed}`);
    const owner = coordinatorWakeSeat(seat);
    if (!owner) return simWorldFailure(String(seat), 'the director seat is a coordinator wake seat');
    const file = join(root, owner, 'wakeups.json');
    const saved = (): number => { if (!existsSync(file)) return 0; const d = JSON.parse(readFileSync(file, 'utf8')) as unknown; return Array.isArray(d) ? d.length : Array.isArray((d as { entries?: unknown[] }).entries) ? (d as { entries: unknown[] }).entries.length : 0; };
    let now = Date.parse('2026-12-20T09:00:00Z');
    const timers = new Map<number, { at: number; fn: () => void }>();
    let serial = 0;
    const tick = () => { for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } };
    let draft = '';
    const rows: string[] = [];
    const boot = (passive = false) => createNextTuiWakeup({
      seat, seatStateRoot: root, env: { NODE_ENV: 'test' as const }, now: () => now, passive,
      isTurnRunning: () => false, getBufferText: () => draft, getQueuedCount: () => 0,
      pendingKeyCount: () => 0, lastHumanKeyAt: () => 0, requestYield: () => true, notify: () => {},
      log: (_c, event) => rows.push(event), turnLifeLog: () => {},
      setTimer(fn, ms) { timers.set(++serial, { at: now + ms, fn }); return serial; },
      clearTimer(id) { timers.delete(id as number); },
    });

    // ① a person types between the door's «opened» and the loop's take → the turn is declined, the wake stays and re-arms
    const a = boot();
    a.gate.noteHumanTurn();
    await a.tool!.handler({ action: 'schedule', delaySeconds: 60, reason: 'check delivery' }, {} as PluginContext);
    if (saved() !== 1) return simWorldFailure(JSON.stringify({ saved: saved() }), 'the wake is on the seat file');
    now += 60_000; tick();                       // due → the door parks the turn
    draft = 'a person is typing';
    const declined = a.takePendingIfIdle();      // the loop declines it (buffer) → the gate withdraws the parked turn
    now += SEAT_CAP_START_WAIT_MS; tick();       // the wait ends: never taken
    if (declined !== null || a.scheduler.list().length !== 1 || saved() !== 1 || !rows.includes('rearmed'))
      return simWorldFailure(JSON.stringify({ declined, live: a.scheduler.list().length, saved: saved(), rows }), 'a declined turn keeps the one-shot (memory and file) and re-arms it');

    // ② restart while the re-armed wake is parked again: a passive TUI leaves the seat file alone, the owner restores it
    draft = '';
    now += 60_000; tick();                       // the re-armed retry parks a turn again
    a.dispose();
    const passive = boot(true);
    if (passive.scheduler.list().length !== 0 || saved() !== 1)
      return simWorldFailure(JSON.stringify({ passiveLive: passive.scheduler.list().length, saved: saved() }), 'a passive TUI neither restores nor rewrites the seat wakes');
    passive.dispose();
    if (saved() !== 1) return simWorldFailure(JSON.stringify({ saved: saved() }), 'the passive TUI left the seat file as it was');
    const b = boot();
    if (b.scheduler.list().length !== 1) return simWorldFailure(JSON.stringify({ live: b.scheduler.list().length }), 'the owner restores the parked wake after a restart');

    // ③ the restored late wake parks its turn on its first timer (no time passes) · the loop takes it → spent exactly once (memory and
    //   file), no second turn
    tick();
    const taken = b.takePendingIfIdle();
    if (!taken?.input.includes('check delivery') || b.scheduler.list().length !== 0 || saved() !== 0)
      return simWorldFailure(JSON.stringify({ taken: taken?.input ?? null, live: b.scheduler.list().length, saved: saved(), rows: rows.slice(-12) }), 'a taken turn spends the one-shot');
    now += 10 * 60_000; tick();
    if (b.takePendingIfIdle() !== null) return simWorldFailure('second turn', 'a spent wake never opens again');
    b.dispose();
    ctx.recorder.event('wake-kept-until-taken', { rearmed: rows.filter(r => r === 'rearmed').length, fired: rows.filter(r => r === 'fired').length });
    return { ok: true };
  },
}];
