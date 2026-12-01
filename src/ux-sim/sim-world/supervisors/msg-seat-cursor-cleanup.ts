// SIM-WORLD supervisors · MSG-SEAT-CURSOR-CLEANUP (0.4.7):
// Verifies stale seat cursor cleanup closes contiguous per-id acked gaps without ever skipping
// live unread messages, catches up to MAX(id) when 0 unread remain, and is idempotent across 5 seeds.
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { cleanupSeatCursors } from '../../../msg/seat-cursor-cleanup.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMsgSeatCursorCleanup(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const store = new MsgStore(join(ctx.universeRoot, `msg-cursor-s${ctx.seed}-${ctx.engine}.db`));
  try {
    const seat = `SEAT-${ctx.seed}`;
    const ackedCount = 3 + ctx.seed;
    const ids: number[] = [];
    for (let i = 0; i < ackedCount; i++) {
      const m = store.post({ from: 'OP', to: seat, kind: 'report', body: `acked-${i}` });
      store.ackMessage(seat, m.id, 'done');
      ids.push(m.id);
    }
    const unread1 = store.post({ from: 'OP', to: seat, kind: 'request', body: 'still-unread-1' });
    const unread2 = store.post({ from: 'OP', to: seat, kind: 'request', body: 'still-unread-2' });

    const dry = cleanupSeatCursors(store, { seats: [seat], dryRun: true });
    if (dry.seatsAdvanced !== 1 || store.getCursor(seat) !== 0) {
      return fail('dry-run-mutated-or-missed', dry);
    }

    const pass1 = cleanupSeatCursors(store, { seats: [seat] });
    if (store.getCursor(seat) !== unread1.id - 1 || store.unreadCount(seat) !== 2) {
      return fail('cursor-skipped-unread-or-did-not-advance', { pass1, cursor: store.getCursor(seat), unread: store.unreadCount(seat) });
    }

    const pass2 = cleanupSeatCursors(store, { seats: [seat] });
    if (pass2.seatsAdvanced !== 0) return fail('not-idempotent', pass2);

    store.ackMessage(seat, unread1.id, 'done');
    store.ackMessage(seat, unread2.id, 'done');
    const pass3 = cleanupSeatCursors(store, { seats: [seat] });
    if (store.getCursor(seat) !== unread2.id || store.unreadCount(seat) !== 0) {
      return fail('final-catchup-failed', { pass3, cursor: store.getCursor(seat) });
    }

    ctx.recorder.event('msg:seat-cursor-cleanup', {
      seed: ctx.seed,
      engine: ctx.engine,
      ackedCount,
      finalCursor: store.getCursor(seat),
    });
    return { ok: true };
  } finally {
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MSG-SEAT-CURSOR-CLEANUP-SAFE',
    title: 'MSG-SEAT-CURSOR-CLEANUP advances stale seat cursors safely without skipping unread mail and catches up when 0 unread remain',
    run: runMsgSeatCursorCleanup,
  },
];
