/** SIGNAL-ATTENTION-CHANNEL R5 — normal and fail-closed wake delivery inside seat-mail-roundtrip. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { assertNotWakeMail, sendAttentionSignal } from '../../../seat/attention-channel.js';
import type { SimWorldScenario } from '../types.js';

const wakeChannel: SimWorldScenario = {
  id: 'R-WAKE-CHANNEL',
  title: 'wake-only signals use the panel channel and never create mail rows',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'attention-channel');
    mkdirSync(root, { recursive: true });
    const dbPath = join(root, 'messages.db');
    const store = new MsgStore(dbPath);
    const wakeLedgerPath = join(root, 'wake-ledger.sqlite');
    const auditPath = join(root, 'attention-signals.jsonl');
    const events: Array<{ seat: string; source: string; line: string }> = [];
    try {
      const existing = store.post({ from: 'OP', to: 'HAND-WAKE', body: 'Existing request stays mail', kind: 'request', intent: 'request', needsAck: true });
      const sent = sendAttentionSignal(
        { seat: 'HAND-WAKE', source: 'steward-wake', cell: 'CELL-WAKE', line: 'Continue with the next cell', atMs: 1_796_000_000_000 + ctx.seed },
        {
          wakeLedgerPath,
          auditPath,
          deliverPane: (payload) => {
            events.push({ seat: payload.seat, source: payload.source, line: payload.line });
            return { ok: true, transport: 'panel-signal', detail: 'wake event delivered' };
          },
        },
      );

      let guarded = false;
      try { assertNotWakeMail({ source: 'idle-nudge', kind: 'info' }); } catch { guarded = true; }
      const failed = sendAttentionSignal(
        { seat: 'HAND-WAKE-EDGE', source: 'coach-card', cell: 'CELL-EDGE', line: 'Retry after panel returns', atMs: 1_796_000_000_100 + ctx.seed },
        {
          wakeLedgerPath,
          auditPath,
          deliverPane: () => ({ ok: false, transport: 'panel-signal', detail: 'injected panel failure' }),
        },
      );
      const mailRows = (store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n;
      const existingRows = store.list('HAND-WAKE').map((row) => row.id);
      const ok = sent.status === 'sent' && sent.channel === 'panel-signal' && sent.mailWrites === 0 &&
        failed.status === 'failed' && failed.channel === 'panel-signal' && failed.mailWrites === 0 && guarded &&
        events.length === 1 && events[0]?.source === 'steward-wake' && mailRows === 1 &&
        existingRows.length === 1 && existingRows[0] === existing.id;
      ctx.recorder.event('wake-channel-r5', { seed: ctx.seed, engine: ctx.engine, sent: sent.status, failed: failed.status,
        panelEvents: events.length, mailRows, existingRequestPreserved: existingRows[0] === existing.id, mailGuard: guarded });
      return ok ? { ok: true } : { ok: false, reason: 'R5-wake-channel-contract', diff: JSON.stringify({ sent, failed, events, mailRows, existingRows, guarded }) };
    } finally {
      store.close();
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [wakeChannel];
