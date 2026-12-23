import { join } from 'node:path';
import { organId } from '../../../loop-agent/organ-id.js';
import { readFleetReading } from '../../../kit/fleet-audit/index.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { createFleetAuditBody, liveFleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';
import { seedAgent } from './fleet-audit.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'AUD-OWNER-REPLY-LOOP',
  title: 'The fleet auditor answers its own request once while sign-off stays with the judge',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const now = new Date('2026-12-07T00:00:00Z');
    const nextTick = new Date('2026-12-07T00:15:00Z');
    const member = { id: 'sim-worker', l0: 'SIM-OWNER', trigger: 'sim-worker-trigger', cadenceMin: 15 };
    seedAgent(stateRoot, { ...member, tickAgoMin: 5, kpiOk: true }, now.getTime());

    const graph = 'supervisor-auditor-agent';
    const { card } = readGraphBody(graph);
    const env = { stateRoot, card };
    const store = new MsgStore(join(stateRoot, 'msg', 'messages.db'), {
      now: () => now, addressBook: null, // no mail-door forward: ALIAS-OWNER-WAKE (671b62ea95) sends door mail for AUD to its owner; this scene is the audit tick's own inbox
    });
    const refires: string[] = [];
    const body = createFleetAuditBody(env, {
      members: () => [member],
      reading: (m, at, windowMin) => readFleetReading(stateRoot, m, at, windowMin),
      answerInbox: liveFleetAuditDeps(env).answerInbox!,
      refire: (trigger) => { refires.push(trigger); return { ok: true, line: trigger }; },
      post: () => null,
      bus: () => 'posted',
      notify: () => true,
    });
    const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
    try {
      // The judge asks AUD to check the worker. A separate decision remains in the judge inbox.
      const audit = store.post({ from: 'JUDGE-BUTLER', to: 'AUD', kind: 'request',
        body: 'Audit the synthetic worker.', refs: ['agent:sim-worker'] });
      const judge = store.post({ from: 'SIM-REQUESTER', to: 'JUDGE-BUTLER', kind: 'decision', body: 'Sign off the synthetic cell.' });
      const first = await graphBodyTick(graph, { stateRoot, body, ports, now });
      const second = await graphBodyTick(graph, { stateRoot, body, ports, now: nextTick });
      const replies = store.list(organId('JUDGE-BUTLER')).filter(mail => mail.replyTo === audit.id);
      const receipts = store.listReceipts({ messageId: audit.id })
        .filter(receipt => receipt.state === 'delivered' || receipt.state === 'seen')
        .map(receipt => [receipt.recipient, receipt.state]);
      const observed = {
        auditOwner: audit.to,
        receipts,
        replies: replies.map(mail => [mail.from, mail.body]),
        auditInboxCount: store.list('AUD', 0, 100, { includeAcked: true }).length,
        judgePending: pendingOwnMail(store, organId('JUDGE-BUTLER'), nextTick.getTime()).map(mail => mail.id),
        refires,
        ticks: [first.report.error ?? null, second.report.error ?? null],
      };
      ctx.recorder.event('sup:audit-owner-reply', observed);
      const expected = {
        auditOwner: 'AUD',
        receipts: [['AUD', 'delivered'], ['AUD', 'seen']],
        replies: [['AUD', 'Audit observed sim-worker: last tick 2026-12-06T23:55:00.000Z, KPI ok, findings none.']],
        auditInboxCount: 1,
        judgePending: [judge.id],
        refires: [],
        ticks: [null, null],
      };
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'audit-owner-receipt', diff: JSON.stringify({ expected, observed }) };
    } finally {
      store.close();
    }
  },
}];
