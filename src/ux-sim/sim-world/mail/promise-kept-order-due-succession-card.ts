// PROMISE-KEPT-ORDER-DUE-SUCCESSION-CARD — Overdue requests without order-ref prefix still get succession cards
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-ORDER-DUE-SUCCESSION-CARD',
    title: 'Overdue requests without order-ref prefix still get succession cards',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, `promise-kept-${ctx.engine}-${ctx.seed}`);
      mkdirSync(stateRoot, { recursive: true });
      const path = join(stateRoot, 'messages.db');
      const graph = 'silence-watch-agent';
      const { card } = readGraphBody(graph);
      const recipient = 'TRAIN-MANAGER';
      const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: [recipient] }] });
      const body = createBody({ card, stateRoot }, {
        ...liveDeps(stateRoot, card.address, path, ladder),
        readers: () => new Map(),
        stalled: () => [],
        releasePhase: () => null,
        mainRed: () => null,
        post: () => null,
        ring: () => false,
      });
      const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
      const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));
      const tick = async (minute: number) => (await graphBodyTick(graph, { stateRoot, body, ports, now: at(minute) })).report;
      const store = new MsgStore(path, { now: () => at(0) });
      try {
        const policy = parseYaml(readFileSync(join(PACKAGE_ROOT, 'graphs/policies/order-receipt.yaml'), 'utf8'));
        const [firstPrefix, secondPrefix] = policy.act_ref_prefixes as [string, string];
        const request = (name: string, from = 'OP', refs: string[] = [`${firstPrefix}land-order-pin`], deadline = 60, to = recipient) =>
          store.post({
            from,
            to,
            body: `private request ${name}`,
            intent: 'request',
            kind: 'request',
            needsAck: true,
            deadlineAt: at(deadline).toISOString(),
            refs,
          }).id;

        // Requests completed on time produce no card.
        const done = request('done');
        store.recordReceipt({ messageId: done, recipient, state: 'done', source: 'ledger', evidence: 'pin applied' });
        const total = () => store.db.query('SELECT id FROM msg_messages').all().length;
        const completed = await tick(61);
        if (total() !== 1 || completed.due_cards !== 0 || completed.rejected_cards !== 0)
          return simWorldFailure(JSON.stringify({ total: total(), completed }), 'completed-no-card');

        // Terminal receipts & done acks produce no card; outside lookback produces no card.
        const expired = request('expired');
        store.recordReceipt({ messageId: expired, recipient, state: 'expired', source: 'ledger', reason: 'withdrawn' });
        const ackDone = request('done ack', 'UX');
        store.ackMessage(recipient, ackDone, 'done');
        const stale = request('outside lookback', 'UX', [`${firstPrefix}stale`], 60 - card.policies!.lookback_h * 60);

        // Overdue requests: with order-ref prefix, without order-ref prefix, and root organ fallback without prefix.
        const duePrefixed = request('late prefixed', 'OP', [`${firstPrefix}pin`]);
        for (const state of ['seen', 'accepted'] as const)
          store.recordReceipt({ messageId: duePrefixed, recipient, state, source: 'loop-agent' });
        const dueNoPrefix = request('late unprefixed', 'UX', []);
        const rootNoPrefix = request('root unprefixed', 'UX', [], 60, 'CEO');

        // Rejected receipts: with and without order-ref prefix.
        const rejectedPrefixed = request('declined prefixed', 'OP', ['context', `${secondPrefix}pin`]);
        store.recordReceipt({ messageId: rejectedPrefixed, recipient, state: 'rejected', source: 'cli', reason: 'lane closed' });
        const rejectedNoPrefix = request('declined unprefixed', 'UX', ['context']);
        store.recordReceipt({ messageId: rejectedNoPrefix, recipient, state: 'rejected', source: 'cli', reason: 'manual' });

        const before = total();
        const first = await tick(62);
        const second = await tick(70);
        const counts = [first.due_cards, first.rejected_cards, second.due_cards, second.rejected_cards];
        ctx.recorder.event('mail.promise_kept.succession', { counts, added: total() - before });
        ctx.recorder.event('simkit.metric', { tasks: 5, completed: (first.due_cards ?? 0) + (first.rejected_cards ?? 0), hints: 0, calls: 2 });

        if (counts.join() !== '3,2,0,0' || total() !== before + 5)
          return simWorldFailure(JSON.stringify({ counts, before, after: total(), failed: first.failed }), 'card-count');

        const cards = store.db.query(`SELECT a.message_id, a.stage, a.target, m.recipient, m.body, m.refs_json,
          m.sender, m.kind, m.intent, m.from_kind, m.origin_seat FROM msg_sla_alerts a
          JOIN msg_messages m ON m.id=a.alert_id ORDER BY a.stage, a.message_id`).all() as Array<Record<string, string | number>>;

        for (const [name, id] of [['done', done], ['expired', expired], ['ack-done', ackDone], ['outside-lookback', stale]] as const) {
          if (cards.some(row => row.message_id === id))
            return simWorldFailure(JSON.stringify({ name, id }), 'unexpected-card');
        }

        if (cards.length !== 5)
          return simWorldFailure(JSON.stringify({ length: cards.length, cards }), 'card-count');

        const expected = [
          [0, 'due', duePrefixed, 'TC', 'accepted'],
          [1, 'due', dueNoPrefix, 'TC', 'receipt posted'],
          [2, 'due', rootNoPrefix, 'UX', 'receipt posted'],
          [3, 'rejected', rejectedPrefixed, 'OP', 'lane closed'],
          [4, 'rejected', rejectedNoPrefix, 'UX', 'manual'],
        ] as const;

        for (const [i, stage, id, target, detail] of expected) {
          const row = cards[i]!;
          if (
            row.message_id !== id ||
            row.stage !== stage ||
            row.target !== target ||
            row.recipient !== target ||
            row.sender !== 'MSG-SLA' ||
            row.kind !== 'alert' ||
            row.intent !== 'alert' ||
            row.from_kind !== 'system' ||
            row.origin_seat !== 'MSG-SLA' ||
            row.refs_json !== JSON.stringify([`msg#${id}`]) ||
            !String(row.body).includes(detail) ||
            String(row.body).includes('private request')
          )
            return simWorldFailure(JSON.stringify({ expected: { i, stage, id, target, detail }, row }), 'card-envelope');
        }

        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
