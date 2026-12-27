import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { appendOnce } from '../../../msg/append-once.js';
import { intakeOrganMail, organMailOf, organReplyKey, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-504201',
  title: 'Hourly health hand proof and E4 recovery for mail 504201',
  async run(ctx) {
    // Exercise the existing proof, pack registration, and isolated hand board through their real doors.
    const proof = await handProof[0]!.run(ctx);
    if (!proof.ok) return proof;

    const root = join(ctx.universeRoot, `intake-504201-${ctx.seed}-${ctx.engine}`);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(root, { recursive: true });
    const now = new Date('2026-12-23T12:00:00.000Z');
    const store = new MsgStore(join(root, 'mail.sqlite'), { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null, readers: null });
    try {
      // Assign the synthetic message the reported id without touching any live mailbox.
      store.db.run("INSERT INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 504200)");
      const body = '[scene-missing] FED-HEALTH-HOURLY-HEAL@2567dc931a417acb1ccc47ae109d2e69e56f2e1a — supply and register src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      const message = store.post({ from: 'REVIEW-LOOP', to: 'TC', kind: 'request', intent: 'request', body }, { dedupe: false });
      const filed: Array<{ cell: string; title: string; owner: string; mail: number | string; body: string; claim: string }> = [];
      const port: OrganMailPort = {
        unread: (address, max) => store.listByRecipient(address, 0, Math.min(max, 1000)).map(organMailOf),
        reply: (to, from, text, replyTo) => { appendOnce(store, organReplyKey(from, replyTo), () => ({ from, to, kind: 'reply', body: text, replyTo })); },
        ack: (address, id) => { store.recordReceipt({ messageId: id, recipient: address, state: 'seen', source: 'loop-agent' }); store.ackMessage(address, id, 'acked'); },
        fileGoal: (cell, title, owner, mail, text, claim) => { filed.push({ cell, title, owner, mail, body: text, claim }); return cell; },
      };
      const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
      if (!spec) return { ok: false, reason: 'TC organ spec unavailable', diff: 'missing TC spec' };
      const first = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
      const retry = intakeOrganMail(spec, 'tc-super-agent', root, now, port);
      const observed = { id: message.id, first, retry, filed, unread: store.listByRecipient('TC', 0, 10).length };
      ctx.recorder.event('tc-mail-504201.intake', observed);
      const mailRows = readRx(prescriptionsPath(root, spec.id)).filter(r => r.id === 'tc:mail#504201');
      const replies = store.listByRecipient('REVIEW-LOOP', 0, 10).filter(m => m.replyTo === 504201);
      if (message.id !== 504201 || first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || retry.read !== 0 || filed.length !== 0 ||
          store.listByRecipient('TC', 0, 10).length !== 1 || replies.length !== 0 || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known') || store.listReceipts({ messageId: 504201 }).some(r => r.state === 'seen')) {
        return { ok: false, reason: 'mail 504201 intake mismatch', diff: JSON.stringify({ ...observed, mailRows, replies }) };
      }
    } finally { store.close(); }
    const result = await exercise(join(ctx.universeRoot, `mail-504201-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: '2567dc931a417acb1ccc47ae109d2e69e56f2e1a',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
    });
    ctx.recorder.event('tc-mail-504201.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 ||
        f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'mail 504201 E4 recovery mismatch', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
