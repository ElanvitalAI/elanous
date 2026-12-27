// Exercise the entry's actual intake acknowledgement with the real wakeup scheduler and turn door.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFileWakeupPersistence, createWakeupScheduler } from '../../../skills/tools/schedule-wakeup.js';
import { createNextTuiWakeup } from '../../../tui-client/next-wakeup.js';
import { startInternalTurnWithWakeAck } from '../../../tui/entry.js';
import { createEntryTurnDoor, runDoorTurn } from '../../../tui/turn-events/door-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-WAKE-KEPT-UNTIL-TAKEN',
  title: 'Scheduled wakes survive until the turn is taken',
  async run(ctx) {
    let now = Date.UTC(2026, 11, 20);
    let seq = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const setTimer = (fn: () => void, ms: number) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; };
    const clearTimer = (id: unknown) => { timers.delete(id as number); };
    const tick = (ms: number) => { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.fn(); };
    const file = join(ctx.universeRoot, `wake-${ctx.engine}-${ctx.seed}.json`);
    const saved = () => existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown[]).length : 0;
    let draft = '';
    const boot = () => createNextTuiWakeup({
      env: { NODE_ENV: 'test' }, persist: createFileWakeupPersistence(file), now: () => now, setTimer, clearTimer,
      isTurnRunning: () => false, getBufferText: () => draft, getQueuedCount: () => 0,
      pendingKeyCount: () => 0, lastHumanKeyAt: () => 0, requestYield: () => true, notify: () => {}, log: () => {},
    });
    let wake = boot();
    wake.gate.noteHumanTurn();
    wake.scheduler.schedule({ delaySeconds: 60, reason: 'wake intake proof' });
    tick(60_000);
    draft = 'human draft';
    const refusedByHuman = wake.takePendingIfIdle(false);
    if (refusedByHuman !== null || saved() !== 1) return simWorldFailure(`human input: expected pending wake on disk, observed ${saved()}`);
    wake.dispose();
    draft = '';
    wake = boot();
    tick(0);
    const request = wake.takePendingIfIdle(false);
    if (!request || saved() !== 1) return simWorldFailure(`restart/dequeue: expected wake on disk, observed ${saved()}`);
    const door = createEntryTurnDoor({ humanFirst: () => null, nextIsHuman: () => false, onOffer: () => {}, log: () => {} });
    let starts = 0;
    const refused = startInternalTurnWithWakeAck(request, () => runDoorTurn(door, () => false, () => { starts++; }), wake.confirmPendingTurn);
    if (refused || starts !== 0 || saved() !== 1) return simWorldFailure(`door refusal: expected retained wake and zero starts, observed saved=${saved()} starts=${starts}`);
    tick(60_000);
    const retry = wake.takePendingIfIdle(false);
    if (!retry || !door.reserveAuto()) return simWorldFailure('expected the refused wake to be rearmed');
    const accepted = startInternalTurnWithWakeAck(retry, () => runDoorTurn(door, () => false, () => { starts++; }), wake.confirmPendingTurn);
    if (!accepted || Number(starts) !== 1 || saved() !== 0) return simWorldFailure(`intake: expected one start and zero saved wakes, observed starts=${starts} saved=${saved()}`);
    tick(600_000);
    if (wake.takePendingIfIdle(false) !== null) return simWorldFailure('expected no duplicate wake after intake');
    wake.dispose();
    const otherFile = join(ctx.universeRoot, `unknown-${ctx.engine}-${ctx.seed}.json`);
    const unknown = createWakeupScheduler({
      persist: createFileWakeupPersistence(otherFile), now: () => now, setTimer, clearTimer,
      startTurnIfIdle: () => ({ opened: true, turnId: 'unknown-intake' }), confirmStarted: () => {}, log: () => {},
    });
    unknown.schedule({ delaySeconds: 60, reason: 'unknown intake' });
    tick(60_000);
    const unknownSaved = (JSON.parse(readFileSync(otherFile, 'utf8')) as unknown[]).length;
    if (unknown.list().length !== 1 || unknownSaved !== 1) return simWorldFailure(`missing confirmation: expected one retained wake, observed live=${unknown.list().length} saved=${unknownSaved}`);
    unknown.dispose();
    ctx.recorder.event('wake-intake', { starts, saved: saved(), unknownSaved });
    return { ok: true };
  },
}];
