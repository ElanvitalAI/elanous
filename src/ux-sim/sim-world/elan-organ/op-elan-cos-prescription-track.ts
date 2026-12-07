import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { observePrescription, openPrescription, prescriptionFile, readPrescriptions } from '../../../kit/mail-door/cos-prescriptions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ELAN-COS-PRESCRIPTION-TRACK',
  title: 'COS prescription fulfillment and escalation',
  async run(ctx) {
    const root = ctx.universeRoot;
    const mail = new MsgStore(join(root, 'messages.db'));
    const file = prescriptionFile(root);
    const at = (hour: number) => new Date(Date.parse('2026-12-08T00:00:00Z') + hour * 3_600_000);
    try {
      openPrescription(file, { id: 'S2-1', owner: 'TRAIN-MANAGER', deputy: 'JUDGE-BUTLER', dueAt: at(1).toISOString(), verify: 'landing count >= 1' }, at(0));
      const check = (hour: number) => observePrescription(file, 'S2-1', { fulfilled: false, result: 'landing count = 0' }, at(hour), mail);
      const before = check(0);
      const first = check(2);
      const second = check(3);
      const third = check(4);
      check(5);
      const messages = mail.db.query('SELECT recipient, body FROM msg_messages ORDER BY id').all() as Array<Record<string, unknown>>;
      const recipients = messages.map(row => row.recipient);
      const ledger = readPrescriptions(file);
      ctx.recorder.event('cos.prescription', { before: before.missed, first: first.missed, second: second.missed, third: third.missed, recipients, status: ledger[0]?.status });
      if (before.missed !== 0 || first.missed !== 1 || second.missed !== 2 || second.status !== 'handed' || third.missed !== 3 || ledger.length !== 1 || ledger[0]?.missed !== 3) {
        return { ok: false, reason: 'prescription ledger escalation wrong', diff: 'expected 0 before deadline, then reminder 1, deputy handoff 2, OP escalation 3' };
      }
      if (recipients.join(',') !== 'TRAIN-MANAGER,JUDGE-BUTLER,OP' || messages.filter(row => row.recipient === 'OP').length !== 1) {
        return { ok: false, reason: 'handoff or OP card count wrong', diff: `expected TRAIN-MANAGER,JUDGE-BUTLER,OP once; got ${recipients.join(',')}` };
      }
      return { ok: true };
    } finally { mail.close(); }
  },
}];
