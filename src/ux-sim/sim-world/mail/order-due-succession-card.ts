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
      const total = () => store.db.query('SELECT id FROM msg_messages').all().length;
      const completed = await tick(61);
      if (total() !== 1 || completed.due_cards !== 0 || completed.rejected_cards !== 0)
        return simWorldFailure(JSON.stringify({ total: total(), completed }), 'completed-order-mail');
      const expired = request('expired');
      store.recordReceipt({ messageId: expired, recipient, state: 'expired', source: 'ledger', reason: 'withdrawn' });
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
      const before = total();
      const first = await tick(62);
      const second = await tick(70);
      const counts = [first.due_cards, first.rejected_cards, second.due_cards, second.rejected_cards];
      ctx.recorder.event('mail.succession', { counts, added: total() - before });
      if (counts.join() !== '2,2,0,0' || total() !== before + 4)
        return simWorldFailure(JSON.stringify({ counts, before, after: total(), failed: first.failed }), 'card-count');
      const cards = store.db.query(`SELECT a.message_id, a.stage, a.target, m.recipient, m.body, m.refs_json,
        m.sender, m.kind, m.intent, m.from_kind, m.origin_seat FROM msg_sla_alerts a
        JOIN msg_messages m ON m.id=a.alert_id ORDER BY a.stage, a.message_id`).all() as Array<Record<string, string | number>>;
      if (cards.some(row => row.message_id === stale))
        return simWorldFailure(JSON.stringify({ name: 'outside-lookback', id: stale, counts }), 'unexpected-card');
      if (cards.length !== 4)
        return simWorldFailure(JSON.stringify({ counts, cards, before, after: total(), failed: first.failed }), 'card-count');
      for (const [i, stage, id, target, detail] of [
        [0, 'due', due, 'TC', 'accepted'],
        [1, 'due', free, 'TC', 'receipt posted'],
        [2, 'rejected', rejected, 'OP', 'lane closed'],
        [3, 'rejected', manual, 'UX', 'manual'],
      ] as const) {
        const row = cards[i]!;
        if (row.message_id !== id || row.stage !== stage || row.target !== target || row.recipient !== target ||
            row.sender !== 'MSG-SLA' || row.kind !== 'alert' || row.intent !== 'alert' || row.from_kind !== 'system' ||
            row.origin_seat !== 'MSG-SLA' || row.refs_json !== JSON.stringify([`msg#${id}`]) ||
            !String(row.body).includes(detail) || String(row.body).includes('private request'))
          return simWorldFailure(JSON.stringify(row), 'card-envelope');
      }
      // The ladder root is its own parent. Delivery must fall back to the sender.
      const rootOrder = store.post({
        from: 'UX', to: 'CEO', body: 'Root order', intent: 'request', kind: 'request',
        needsAck: true, deadlineAt: at(71).toISOString(), refs: ['act:land-order-pin'],
      }).id;
      const baseline = total();
      await tick(72);
      await tick(73);
      const fallback = store.db.query<{ stage: string; target: string; recipient: string }, [number]>(
        `SELECT a.stage, a.target, m.recipient FROM msg_sla_alerts a
        JOIN msg_messages m ON m.id=a.alert_id WHERE a.message_id=?`).all(rootOrder);
      ctx.recorder.event('mail.succession.fallback', { fallback, added: total() - baseline });
      if (total() !== baseline + 1 || fallback.length !== 1 || fallback[0]?.stage !== 'due' ||
          fallback[0].target !== 'UX' || fallback[0].recipient !== 'UX')
        return simWorldFailure(JSON.stringify(fallback), 'sender-fallback');
      // Exercise the live graph across failed delivery, recovery and a subsequent idle tick.
      for (const fault of ['failed', 'held'] as const) {
        const isolated = join(stateRoot, `retry-${fault}`);
        mkdirSync(isolated, { recursive: true });
        const dbPath = join(isolated, 'messages.db');
        const retryStore = new MsgStore(dbPath, { now: () => at(0) });
        const retryBody = createBody({ card, stateRoot: isolated }, {
          ...liveDeps(isolated, card.address, dbPath, ladder),
          readers: () => new Map(), stalled: () => [], releasePhase: () => null, mainRed: () => null,
          post: () => null, ring: () => false,
        });
        const retryPorts = { memory: fileAgentMemory(isolated, card.id, card.supervisor), post: () => null, beat: () => {} };
        const retryTick = async (minute: number) => (await graphBodyTick(graph, { stateRoot: isolated, body: retryBody, ports: retryPorts, now: at(minute) })).report.due_cards;
        const add = (name: string) => retryStore.post({ from: 'OP', to: recipient, body: name, intent: 'request', kind: 'request',
          needsAck: true, deadlineAt: at(60).toISOString(), refs: [`${firstPrefix}${name}`] }).id;
        const ledger = () => retryStore.db.query<{ message_id: number; alert_id: number }, []>('SELECT message_id, alert_id FROM msg_sla_alerts ORDER BY message_id').all();
        const original = MsgStore.prototype.post;
        let attempts = 0;
        try {
          const pending = add('pending');
          const count = fault === 'failed' ? 3 : 1;
          const results: Array<number | undefined> = [];
          try {
            MsgStore.prototype.post = function (this: MsgStore, input, options) {
              if (input.from !== 'MSG-SLA') return original.call(this, input, options);
              attempts++;
              if (fault === 'failed') throw new Error('delivery unavailable');
              return { ...input, id: 0, createdAt: at(61).toISOString() } as ReturnType<typeof original>;
            } as typeof original;
            for (let i = 1; i <= count; i++) results.push(await retryTick(60 + i));
          } finally { MsgStore.prototype.post = original; }
          const during = ledger();
          const expected = fault === 'failed' ? [pending, add('new')] : [pending];
          const recovered = await retryTick(61 + count);
          const again = await retryTick(62 + count);
          const rows = ledger();
          const sent = retryStore.db.query('SELECT id FROM msg_messages WHERE sender = ?').all('MSG-SLA').length;
          ctx.recorder.event('mail.succession.retry', { fault, attempts, results, during, recovered, again, rows, sent });
          if (attempts !== count || results.some(n => n !== 0) || during.length !== 0 || recovered !== expected.length ||
              again !== 0 || sent !== expected.length || rows.length !== expected.length ||
              rows.some((row, i) => row.message_id !== expected[i] || row.alert_id <= 0))
            return simWorldFailure(JSON.stringify({ fault, attempts, results, during, recovered, again, rows, sent }), 'retry-delivery');
        } finally { MsgStore.prototype.post = original; retryStore.close(); }
      }
      return { ok: true };
    } finally { store.close(); }
  },
}];
