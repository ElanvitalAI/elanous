import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { ackBulletin, postBulletin, readBulletinAckLedger, remindBulletin } from '../../../msg/bulletin-ack.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'R-BULLETIN-ACK', title: 'one bulletin, five pending seats and independent acknowledgement', devices: [],
    async run(ctx) {
      const store = new MsgStore(join(ctx.universeRoot, `bulletin-${ctx.seed}.db`));
      try {
        const id = `ann-bulletin-${ctx.seed}`;
        postBulletin(store, { from: 'OP', body: 'directive', announceId: id, targets: ['TC', 'UX', 'MK', 'JUD', 'HAND-1'] });
        const count = (table: string) => (store.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
        if (count('msg_messages') !== 1 || count('msg_bulletin_acks') !== 5) return { ok: false, reason: 'bulletin-row-count', diff: `messages=${count('msg_messages')} acks=${count('msg_bulletin_acks')}` };
        ackBulletin(store, { announceId: id, seat: 'TC' });
        const ledger = readBulletinAckLedger(store.db, id)!;
        if (ledger.ackedSeats.join() !== 'TC' || ledger.pendingSeats.length !== 4) return { ok: false, reason: 'bulletin-ack-isolation', diff: JSON.stringify(ledger) };
        return { ok: true };
      } finally { store.close(); }
    },
  },
  {
    id: 'R-BULLETIN-REMIND', title: 'only unacknowledged seats are reminded once', devices: [],
    async run(ctx) {
      const store = new MsgStore(join(ctx.universeRoot, `bulletin-remind-${ctx.seed}.db`));
      try {
        const id = `ann-remind-${ctx.seed}`;
        postBulletin(store, { from: 'OP', body: 'directive', announceId: id, targets: ['TC', 'UX'] });
        ackBulletin(store, { announceId: id, seat: 'TC' });
        const woke: string[] = [];
        const wake = async (seat: string) => { woke.push(seat); };
        await remindBulletin(store, id, wake);
        await remindBulletin(store, id, wake);
        if (woke.join() !== 'UX') return { ok: false, reason: 'bulletin-reminder-targets', diff: JSON.stringify(woke) };
        return { ok: true };
      } finally { store.close(); }
    },
  },
];
