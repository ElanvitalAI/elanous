// SEAT-MAIL-COALESCE-NOTICE: isolated ledger + production watcher/queue/adapter; the turn door is synthesized, not a PTY.
import { MsgStore } from '../../../msg/msg-store.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../../../tui/seat-mail-arrival.js';
import { seatMailBundleText } from '../../../tui/seat-mail-digest.js';
import { seatMailMessageOf } from '../../../tui/seat-message-receipts.js';
import { createSeatMailAdapter } from '../../../tui/turn-events/mail-adapter.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'C-MAIL-COALESCE', title: 'seat mail burst coalesces; failed delivery retries once',
  async run(ctx) {
    const seat = 'SIMSEAT';
    const observations: Record<string, unknown> = {};
    const errors: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      observations[name] = actual;
      if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    function world() {
      let at = 1_000_000;
      const store = new MsgStore(':memory:');
      const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {} });
      const acks: number[] = [], logs: string[] = [];
      const watcher = createSeatMailArrivalWatcher(ctx.universeRoot, queue, {
        messages: { read: (_cwd, after) => ({ seat, messages: store.listByRecipient(seat, after, 1000).map(seatMailMessageOf), unreadTotal: store.unreadCount(seat) }),
          receipts: { record: (input) => { store.recordReceipt({ ...input, source: 'tui-queue' }); },
            ack: (input) => { acks.push(input.messageId); store.ackMessage(input.recipient, input.messageId); } } },
        mailAdapter: createSeatMailAdapter({ now: () => at, turnLifeLog: () => {} }),
        onReadError: () => {}, log: (event) => { logs.push(event); }, turnLifeLog: () => {},
        timer: { set: () => 'timer', clear: () => {} },
      });
      return { store, queue, watcher, acks, logs, advance: () => { at += 300_000; } };
    }
    const normal = world();
    try {
      normal.watcher.poll();
      for (const from of ['TC', 'JUD', 'OP', 'UX', 'MK']) {
        normal.store.post({ from, to: seat, body: `request from ${from}`, kind: 'request' });
      }
      normal.watcher.poll();
      check('fiveMailNoticeCount', normal.queue.items.filter(item => item.source === 'seat-mail').length, 1);
      const drained = normal.queue.drainNotices();
      check('fiveMailTurn', drained.kind, 'notices');
      if (drained.kind === 'notices') {
        const text = seatMailBundleText(drained.notices);
        check('fiveMailSenders', ['TC', 'JUD', 'OP', 'UX', 'MK'].every(sender => text.includes(sender)), true);
        normal.watcher.noteTurnFinished(true, 'responded');
      }
      check('fiveMailAcks', [...normal.acks].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
      check('fiveMailNoSecondTurn', normal.queue.drainNotices().kind, 'none');
    } finally { normal.watcher.stop(); normal.store.close(); }
    const w = world();
    try {
      w.watcher.poll();
      w.store.post({ from: 'TC', to: seat, body: 'routine one', kind: 'info' });
      w.store.post({ from: 'JUD', to: seat, body: 'receipt two', kind: 'receipt' });
      w.watcher.poll();
      check('infoOnlyAutoDispatch', w.queue.autoDispatchCount, 0);
      w.store.post({ from: 'OP', to: seat, body: '🚨 urgent host down', kind: 'alert' });
      w.store.post({ from: 'UX', to: seat, body: 'fix it', kind: 'request' });
      w.store.post({ from: 'MK', to: seat, body: 'status five', kind: 'info' });
      w.watcher.poll();
      const bundle = w.queue.drainNotices();
      check('bundleKind', bundle.kind, 'notices');
      if (bundle.kind === 'notices') {
        check('bundleIds', bundle.notices.map(n => n.msgId), [1, 2, 3, 4, 5]);
        const text = seatMailBundleText(bundle.notices);
        check('digestHeader', text.split('\n')[0], '[seat-mail digest] 5 mails — 2 need action · 3 info (every mail listed here is acked automatically after this turn)');
        check('urgentBodyRetained', text.includes('🚨 urgent host down'), true);
        check('ackedBeforeFinish', w.acks, []);
        w.watcher.noteTurnFinished(true, 'responded');
      }
      check('ackedAfterFinish', [...w.acks].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
      check('unreadAfterFinish', w.store.unreadCount(seat), 0);
      w.watcher.poll();
      check('noRepeat', w.queue.autoDispatchCount, 0);
    } finally { w.watcher.stop(); w.store.close(); }
    const e = world();
    try {
      e.watcher.poll();
      e.store.post({ from: 'OP', to: seat, body: 'do it', kind: 'request' });
      let turns = 0;
      for (let i = 0; i < 7; i++) {
        e.watcher.poll();
        if (e.queue.drainNotices().kind === 'notices') {
          turns++;
          e.watcher.noteTurnFinished(false, i % 2 === 0 ? 'failed' : 'cancelled');
        }
        e.advance();
      }
      check('failedTurns', turns, 2);
      check('requeued', e.logs.filter(x => x === 'seat-mail-requeued').length, 1);
      check('gaveUp', e.logs.filter(x => x === 'seat-mail-gave-up').length, 1);
      check('failedUnread', e.store.unreadCount(seat), 1);
      check('failedAcks', e.acks, []);
    } finally { e.watcher.stop(); e.store.close(); }
    ctx.recorder.event('mail-coalesce', observations);
    return errors.length === 0 ? { ok: true } : { ok: false, reason: 'seat mail coalesce contract failed', diff: errors.join('; ') };
  },
}];
