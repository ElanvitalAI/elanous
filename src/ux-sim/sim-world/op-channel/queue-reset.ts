// SIM-WORLD op-channel · OP-QUEUE-RESET (SEAT-QUEUE-RESET · 대표 11-30 06:0x «외부에서 막힌 대기열·메시지 리셋 장치»). Live: OP
// showed «📩 31 held · Queue 98». `msg clear` acked 35 mails by id, but the TUI's memory queue kept them, because the boundary
// recheck read only the contiguous cursor and an in-place switch carried every notice. Each seed replays it with the REAL
// MsgStore (universe ledger), the REAL arrival watcher and queue, the REAL reset door, the REAL carry list and the REAL
// undo. Five seeds per run, `--engine both` for both engines, literal expectations (rule 11):
//   100 unread (seeded mix: crown · ✋ · request · decision · info) → all 100 queued in the TUI
//   reset while the turn runs → the queue is unchanged until the boundary · the ledger holds kept ⊕ card ⊕ notice
//   next boundary → only the kept seat mail stays queued · the `.done.json` outcome says so
//   in-place carry → 0 ledger seat mail carried · undo → exactly the folded ids are unread again
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { undoClear } from '../../../msg/msg-clear.js';
import { QUEUE_KEEP_CLASSES, readQueueResetDone, readQueueResetSignal, runSeatQueueReset, writeQueueResetDone } from '../../../msg/seat-queue-reset.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../../../tui/seat-mail-arrival.js';
import { createLedgerReceiptWriter, readAckedSeatMailIds, readSeatMailMessages } from '../../../tui/seat-message-receipts.js';
import { carryNoticesOf } from '../../../tui/seat-inplace-wire.js';
import { seatStateRootOf } from '../../../cli/seat-cli.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const SEAT = 'SIMSEAT';
const pick = (rnd: () => number, lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));

function resetSeed(root: string, seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const u = join(root, `reset-s${seed}`);
  const home = join(u, 'home');
  mkdirSync(join(seatStateRootOf(home), SEAT), { recursive: true });
  const cwd = join(u, 'seats', SEAT);
  mkdirSync(cwd, { recursive: true });
  const msgPath = join(u, 'messages.db');
  const instanceRoot = join(u, 'instance');
  const mix = { crown: pick(rnd, 1, 3), hand: pick(rnd, 1, 6), request: pick(rnd, 2, 8), decision: pick(rnd, 1, 5) };
  const keepCount = mix.crown + mix.hand + mix.request + mix.decision;
  const writer = new MsgStore(msgPath);
  const keptIds: number[] = [];
  try {
    let n = 0;
    const post = (fields: Record<string, unknown>, keep: boolean) => { const id = writer.post({ from: `HAND-${(n++ % 9) + 1}`, to: SEAT, body: `seed ${seed} mail ${n}`, ...fields } as never).id; if (keep) keptIds.push(id); };
    for (let i = 0; i < 100 - keepCount; i += 1) post({ kind: i % 3 === 0 ? 'status' : 'report', intent: 'info' }, false);
    for (let i = 0; i < mix.crown; i += 1) post({ from: 'CLAUDE-OP', kind: 'request', intent: 'request', crownDirective: `CD-${seed}-${i}` }, true);
    for (let i = 0; i < mix.hand; i += 1) post({ kind: 'request', intent: 'decision', refs: [`block:blk-${seed}-${i}`, `reason:HUMAN_DECISION`] }, true);
    for (let i = 0; i < mix.request; i += 1) post({ kind: 'request', intent: 'request' }, true);
    for (let i = 0; i < mix.decision; i += 1) post({ kind: 'question', intent: 'decision' }, true);
  } finally { writer.close(); }
  keptIds.sort((a, b) => a - b);

  const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {} });
  const watcher = createSeatMailArrivalWatcher(cwd, queue, {
    queueCap: 100, log: () => {}, turnLifeLog: () => {},
    messages: {
      read: (c, afterId) => readSeatMailMessages(c, afterId, { home, msgPath, env: {} as NodeJS.ProcessEnv }),
      receipts: createLedgerReceiptWriter(msgPath),
      ackedIds: (seat, ids) => readAckedSeatMailIds(seat, ids, { msgPath }),
      queueReset: {
        read: (seat) => readQueueResetSignal(instanceRoot, seat),
        done: (seat, counts) => { const s = readQueueResetSignal(instanceRoot, seat); if (s) writeQueueResetDone(instanceRoot, s, { appliedAt: new Date().toISOString(), ...counts }); },
      },
    },
  });
  watcher.poll();
  const mailIds = () => queue.logicalItems.filter((i) => i.source === 'seat-mail' && typeof i.msgId === 'number').map((i) => i.msgId!).sort((a, b) => a - b);
  if (mailIds().length !== 100) return fail('reset-queued-100', `seed ${seed}: queued ${mailIds().length}`);
  // The turn that took nothing is still running: the outside reset lands now.
  const store = new MsgStore(msgPath);
  let receiptPath: string | null = null;
  let folded = 0;
  try {
    const r = runSeatQueueReset(store, { seat: SEAT, keep: new Set(QUEUE_KEEP_CLASSES), by: 'OP', now: new Date(), apply: true, instanceRoot });
    receiptPath = r.receiptPath; folded = r.folded;
    if (r.before !== 100 || r.folded !== 100 - keepCount || JSON.stringify(r.kept.map((k) => k.id)) !== JSON.stringify(keptIds))
      return fail('reset-plan', `seed ${seed}: before ${r.before} folded ${r.folded} kept ${JSON.stringify(r.kept.map((k) => k.id))} want ${JSON.stringify(keptIds)}`);
    if (r.after !== keepCount + 2) return fail('reset-ledger-after', `seed ${seed}: unread after ${r.after} want ${keepCount + 2} (kept ⊕ card ⊕ notice)`);
  } finally { store.close(); }
  if (mailIds().length !== 100) return fail('reset-applied-mid-turn', `seed ${seed}: the queue changed before the boundary (${mailIds().length})`);
  // The next turn boundary.
  watcher.noteTurnFinished(true, 'responded');
  if (JSON.stringify(mailIds()) !== JSON.stringify(keptIds)) return fail('reset-boundary-keep', `seed ${seed}: queued ${JSON.stringify(mailIds())} want ${JSON.stringify(keptIds)}`);
  const done = readQueueResetDone(instanceRoot, SEAT);
  if (!done || done.seatMailBefore !== 100 || done.seatMailAfter !== keepCount) return fail('reset-outcome', `seed ${seed}: ${JSON.stringify(done)}`);
  // An in-place switch right now carries no ledger seat mail.
  const carried = carryNoticesOf(queue.logicalItems.map((i) => ({ kind: i.kind, text: i.text, ...(i.source ? { source: i.source } : {}), ...(typeof i.msgId === 'number' ? { msgId: i.msgId } : {}) })), []);
  if (carried.some((c) => c.source === 'seat-mail')) return fail('reset-carry', `seed ${seed}: ${carried.length} carried`);
  // Undo: exactly the folded ids come back unread.
  const back = new MsgStore(msgPath);
  try {
    const u2 = undoClear(back, receiptPath!);
    if (u2.restored !== folded) return fail('reset-undo', `seed ${seed}: restored ${u2.restored} of ${folded}`);
  } finally { back.close(); }
  return { seed, mix, kept: keepCount, folded, boundary: { before: done.seatMailBefore, after: done.seatMailAfter }, carriedSeatMail: 0 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-QUEUE-RESET',
  title: 'outside reset of a 100-mail queue: unchanged mid-turn · only the kept classes stay at the next boundary · in-place carry 0 · undo restores exactly the folded ids (5 seeds)',
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5; i += 1) {
      const out = resetSeed(ctx.universeRoot, ctx.seed + i, ctx.random);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      rows.push(out);
    }
    ctx.recorder.event('op-channel:queue-reset', { engine: ctx.engine, seeds: [ctx.seed, ctx.seed + 4], rows });
    return { ok: true };
  },
}];
