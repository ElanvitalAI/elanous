import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { PACKAGE_ROOT } from '../../../kit/mail-route/system-senders.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORDER-DUE-SUCCESSION-CARD',
  title: 'An unfinished order goes to the parent once, a rejection to the sender once, and completion adds no mail',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, `succession-${ctx.engine}-${ctx.seed}`);
    mkdirSync(stateRoot, { recursive: true });
    const path = join(stateRoot, 'messages.db');
    const graph = 'silence-watch-agent';
    const { card } = readGraphBody(graph);
    const recipient = 'TRAIN-MANAGER';
    const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: [recipient] }] });
    const body = createBody({ card, stateRoot }, {
      ...liveDeps(stateRoot, card.address, path, ladder),
      readers: () => new Map(), stalled: () => [], releasePhase: () => null, mainRed: () => null,
      post: () => null, ring: () => false,
    });
    const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));
    const tick = async (minute: number) => (await graphBodyTick(graph, { stateRoot, body, ports, now: at(minute) })).report;
    const store = new MsgStore(path, { now: () => at(0) });
    try {
      const policy = parseYaml(readFileSync(join(PACKAGE_ROOT, 'graphs/policies/order-receipt.yaml'), 'utf8'));
      const [firstPrefix, secondPrefix] = policy.act_ref_prefixes;
      const order = [`${firstPrefix}land-order-pin`];
      const request = (name: string, from = 'OP', refs = order, deadline = 60) => store.post({
        from, to: recipient, body: `private request ${name}`, intent: 'request', kind: 'request',
        needsAck: true, deadlineAt: at(deadline).toISOString(), refs,
      }).id;
      const done = request('done');
      store.recordReceipt({ messageId: done, recipient, state: 'done', source: 'ledger', evidence: 'pin applied' });
      const due = request('late');
      for (const state of ['seen', 'accepted'] as const)
        store.recordReceipt({ messageId: due, recipient, state, source: 'loop-agent' });
      const rejected = request('declined', 'OP', ['context', `${secondPrefix}pin`]);
      store.recordReceipt({ messageId: rejected, recipient, state: 'rejected', source: 'cli', reason: 'lane closed' });
      const ack = request('done ack', 'UX');
      store.ackMessage(recipient, ack, 'done');
      const free = request('free form', 'UX', []);
      const stale = request('outside lookback', 'UX', order, 60 - card.policies!.lookback_h * 60);
      const manual = request('manual rejection', 'UX', ['context']);
      store.recordReceipt({ messageId: manual, recipient, state: 'rejected', source: 'cli', reason: 'manual' });
      const total = () => store.db.query('SELECT id FROM msg_messages').all().length;
      const before = total();
      const first = await tick(61);
      const second = await tick(70);
      const cards = store.db.query(`SELECT a.message_id, a.stage, a.target, m.recipient, m.body, m.refs_json,
        m.sender, m.kind, m.intent, m.from_kind, m.origin_seat FROM msg_sla_alerts a
        JOIN msg_messages m ON m.id=a.alert_id ORDER BY a.stage`).all() as Array<Record<string, string | number>>;
      const counts = [first.due_cards, first.rejected_cards, second.due_cards, second.rejected_cards];
      ctx.recorder.event('mail.succession', { counts, added: total() - before });
      for (const [name, id] of [['free-form', free], ['outside-lookback', stale], ['manual-rejection', manual]] as const)
        if (cards.some(row => row.message_id === id))
          return simWorldFailure(JSON.stringify({ name, id, counts }), 'unexpected-card');
      if (cards.length !== 2 || total() !== before + 2 || counts.join() !== '1,1,0,0')
        return simWorldFailure(JSON.stringify({ counts, cards, before, after: total(), failed: first.failed }), 'card-count');
      for (const [i, stage, id, target, detail] of [[0, 'due', due, 'TC', 'accepted'], [1, 'rejected', rejected, 'OP', 'lane closed']] as const) {
        const row = cards[i]!;
        if (row.message_id !== id || row.stage !== stage || row.target !== target || row.recipient !== target ||
            row.sender !== 'MSG-SLA' || row.kind !== 'alert' || row.intent !== 'alert' || row.from_kind !== 'system' ||
            row.origin_seat !== 'MSG-SLA' || row.refs_json !== JSON.stringify([`msg#${id}`]) ||
            !String(row.body).includes(detail) || String(row.body).includes('private request'))
          return simWorldFailure(JSON.stringify(row), 'card-envelope');
      }
      return { ok: true };
    } finally { store.close(); }
  },
}];
