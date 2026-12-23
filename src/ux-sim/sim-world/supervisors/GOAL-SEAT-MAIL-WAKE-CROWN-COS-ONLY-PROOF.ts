// #48121 — busy OP uses the quiet filter. Idle coordinators have a separate wake path.
import { createSeatQuietMail, loadSeatQuietPolicy } from '../../../seat/seat-quiet-policy.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../../../tui/seat-mail-arrival.js';
import { seatMailOnArrived } from '../../../tui/seat-mail-on-arrived.js';
import type { SeatMailMessage } from '../../../tui/seat-message-receipts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SEAT-MAIL-WAKE-CROWN-COS-ONLY-PROOF',
  title: 'Only crown directives and urgent COS cards interrupt busy OP on agent mail',
  async run(ctx) {
    const policy = loadSeatQuietPolicy({ overlay: data => data });
    const quiet = createSeatQuietMail({ policy: () => policy });
    const queue = createNextTuiQueue({ log: () => {} });
    const inbox: SeatMailMessage[] = [];
    const wakes: number[] = [];
    let busy = true;
    let idleWakes = 0;
    const onArrived = seatMailOnArrived({
      busy: () => busy,
      injectKey: () => { if (busy) throw new Error('Busy seat must not receive an idle wake'); idleWakes++; },
      queueWake: null,
      enqueueMidTurn: event => { wakes.push(Number(event.id)); return true; },
    });
    const watcher = createSeatMailArrivalWatcher(ctx.universeRoot, queue, {
      messages: { read: () => ({ seat: 'OP', messages: inbox }) },
      wakeFilter: quiet.wakeFilter,
      onArrived,
      log: () => {}, turnLifeLog: () => {},
    });
    function poll(phase: string) {
      watcher.poll();
      const queued = (queue.logicalItems ?? queue.items).filter(item => item.source === 'seat-mail').length;
      const state = { wakes: [...wakes], queued, held: quiet.held() };
      ctx.recorder.event('seat-mail.poll', { phase, ...state });
      return state;
    }

    try {
      const empty = poll('baseline');
      const card = { from: 'COS', kind: 'card', intent: 'decision', needsAck: true, priority: 1,
        origin: { kind: 'agent', seat: 'COS' }, body: 'Review release' } as const;
      const peer = { from: 'TC', origin: { kind: 'agent', seat: 'TC' }, body: 'Release report' } as const;
      inbox.push(
        { ...card, id: 11, priority: 0, body: 'URGENT crown directive' },
        { ...card, id: 12, kind: 'request', priority: 2 },
        { ...card, ...peer, id: 13, crownDirective: '  ' },
      );
      const held = poll('ordinary card, non-card and peer card');
      inbox.push({ ...card, id: 14 });
      const cos = poll('urgent COS card');
      inbox.push({ ...peer, id: 15, crownDirective: 'crown-15' });
      const crown = poll('crown directive');
      const duplicate = poll('replay unchanged unread inbox');
      const observed = { empty, held, cos, crown, duplicate };
      const expected = {
        empty: { wakes: [], queued: 0, held: 0 },
        held: { wakes: [], queued: 0, held: 3 },
        cos: { wakes: [14], queued: 1, held: 3 },
        crown: { wakes: [14, 15], queued: 2, held: 3 },
        duplicate: { wakes: [14, 15], queued: 2, held: 3 },
      };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return simWorldFailure(`OP must hold ordinary mail and deliver crown and urgent COS cards: ${JSON.stringify({ observed, expected })}`, 'Unexpected OP mail wake or retention');
      }
      busy = false;
      inbox.push({ ...peer, id: 16 });
      poll('idle ordinary mail');
      const afterOrdinary = idleWakes;
      inbox.push({ ...card, id: 17 });
      poll('idle urgent COS');
      inbox.push({ ...peer, id: 18, crownDirective: 'crown-18' });
      poll('idle crown');
      if (afterOrdinary !== 0 || idleWakes !== 2 || quiet.held() !== 4) {
        return simWorldFailure(`Idle OP must wake only for crown and urgent COS; ordinary mail waits: ${JSON.stringify({ afterOrdinary, idleWakes, held: quiet.held() })}`, 'Unexpected idle OP mail wake');
      }
      return { ok: true };
    } finally {
      watcher.stop();
    }
  },
}];
