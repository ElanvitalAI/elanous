// LAND-REPAIR-42823-1 — Original decision sender receives the hand raise without false resolution.
import { join } from 'node:path';
import type { ReferencedMail } from '../../../kit/mail-route/hand-classifier.js';
import { routeHandMail } from '../../../kit/mail-route/hand-route.js';
import { buildFederationLadder, handClosedOn, readHandMail } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-RAISE-OWNER-DIRECT',
    title: 'Original decision sender receives the hand raise without false resolution',
    async run(ctx) {
      const store = new MsgStore(join(ctx.universeRoot, `owner-direct-${ctx.engine}-${ctx.seed}.db`));
      try {
        const restriction = store.append({
          from: 'OP',
          to: 'TEST-HAND',
          kind: 'request',
          body: `Seed ${ctx.seed}: only one performer may proceed.`,
        });

        const lookup = (id: number): ReferencedMail | null => {
          const row = store.db
            .query('SELECT id, sender, recipient, kind, intent, reply_to, body, refs_json FROM msg_messages WHERE id = ?')
            .get(id) as {
              id: number;
              sender: string;
              recipient: string;
              kind: string | null;
              intent: string | null;
              reply_to: number | null;
              body: string | null;
              refs_json: string | null;
            } | null;
          return row
            ? {
                id: row.id,
                from: row.sender,
                to: row.recipient,
                kind: row.kind,
                intent: row.intent,
                replyTo: row.reply_to,
                body: row.body,
              }
            : null;
        };

        const input = {
          from: 'TEST-HAND',
          to: 'TC',
          body: `Please lift the restriction in #${restriction.id}.`,
          refs: ['block:restriction', 'cell:SYNTHETIC', 'reason:HUMAN_DECISION'],
        };
        const route = await routeHandMail(input, null, {
          cellOwnerOf: () => 'COS',
          messageById: lookup,
        });
        if (!route || route.to !== 'OP' || !route.rerouted || !route.refs.includes('hand-routed-from:TC')) {
          return {
            ok: false,
            reason: 'original-sender-routing-mismatch',
            diff: JSON.stringify({ route }),
          };
        }

        const hand = store.append({
          ...input,
          to: route.to,
          refs: route.refs,
          kind: 'request',
          intent: 'decision',
        });
        const ownerInboxIds = store.list('OP').map((m) => m.id);
        const cosInboxIds = store.list('COS').map((m) => m.id);
        const tcInboxIds = store.list('TC').map((m) => m.id);
        if (!ownerInboxIds.includes(hand.id) || cosInboxIds.length > 0 || tcInboxIds.length > 0) {
          return {
            ok: false,
            reason: 'recipient-inbox-mismatch',
            diff: JSON.stringify({ ownerInboxIds, cosInboxIds, tcInboxIds }),
          };
        }

        const ladder = buildFederationLadder({
          hq: 'OP',
          spaces: [{ coordinator: 'COS', seats: ['TEST-HAND'] }],
        });
        const handRow = readHandMail(store, hand.id);
        if (!handRow) {
          return { ok: false, reason: 'missing-hand-row', diff: `hand #${hand.id} unreadable` };
        }

        store.append({ from: 'COS', to: 'TEST-HAND', kind: 'reply', replyTo: hand.id, body: 'Acknowledged.' });
        const afterCosReply = handClosedOn(store, handRow, ladder);

        store.append({ from: 'CLAUDE-OP', to: 'TEST-HAND', kind: 'reply', replyTo: hand.id, body: 'Acknowledged.' });
        const afterAutoReply = handClosedOn(store, handRow, ladder);

        store.ackMessage('OP', hand.id);
        const afterAck = handClosedOn(store, handRow, ladder);

        store.append({ from: 'OP', to: 'TEST-HAND', kind: 'reply', replyTo: hand.id, body: 'The restriction is lifted.' });
        const afterOwnerReply = handClosedOn(store, handRow, ladder);

        const actual = {
          routedTo: route.to,
          afterCosReply,
          afterAutoReply,
          afterAck,
          afterOwnerReply,
        };
        ctx.recorder.event('mail.hand-raise-owner-direct', actual);
        ctx.recorder.event(SIMKIT_METRIC_EVENT, { calls: 1, completed: 1, hints: 0, tasks: 1, timeMs: 10 });

        const ok =
          afterCosReply === null &&
          afterAutoReply === null &&
          afterAck === null &&
          afterOwnerReply === 'replied';
        return ok
          ? { ok: true }
          : { ok: false, reason: 'false-resolution-on-non-owner-or-ack', diff: JSON.stringify(actual) };
      } finally {
        store.close();
      }
    },
  },
];
