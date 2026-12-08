// HAND-RAISE-OWNER-ROUTE-1 — Referenced restriction sender is the decision-maker.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { routeAtEntrance, type EntranceEnvelope } from '../../../kit/mail-route/entrance.js';
import type { ReferencedMail } from '../../../kit/mail-route/hand-classifier.js';
import { routeHandMail } from '../../../kit/mail-route/hand-route.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-RAISE-OWNER-ROUTE-1',
    title: 'Referenced restriction sender is the decision-maker',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hand-owner-route-1-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const store = new MsgStore(join(root, 'mail.db'));

      try {
        const restriction = store.append({
          from: 'POLICY-OWNER',
          to: 'HAND-1',
          kind: 'request',
          body: `Restriction seed ${ctx.seed}: single writer only.`,
        });
        const intermediaryAck = store.append({
          from: 'INTERMEDIARY',
          to: 'HAND-1',
          kind: 'reply',
          replyTo: restriction.id,
          body: `Acknowledged #${restriction.id}.`,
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

        const direct = await routeHandMail(
          {
            from: 'HAND-1',
            to: 'TC',
            body: `Intermediary #${intermediaryAck.id} acknowledged restriction #${restriction.id}; requesting decision.`,
            refs: ['block:owner-route-1', 'reason:HUMAN_DECISION'],
          },
          null,
          { messageById: lookup },
        );

        const envelope: EntranceEnvelope = {
          from: 'HAND-1',
          to: 'OP',
          body: `Waiting on #${intermediaryAck.id} / #${restriction.id} lift decision.`,
          refs: ['block:owner-route-1-entrance', 'reason:HUMAN_DECISION'],
        };
        const moves = await routeAtEntrance(envelope, {
          classifyHand: null,
          cells: null,
          parentOf: null,
          upwardPolicy: null,
          upwardLadder: null,
          questionPolicy: null,
          isLive: () => true,
          messageById: lookup,
        });

        const actual = {
          directTo: direct?.to ?? null,
          directRerouted: direct?.rerouted ?? false,
          entranceTo: envelope.to,
          entranceHandMovedTo: moves.find((m) => m.kind === 'hand-route')?.into ?? null,
        };
        const expected = {
          directTo: 'POLICY-OWNER',
          directRerouted: true,
          entranceTo: 'POLICY-OWNER',
          entranceHandMovedTo: 'POLICY-OWNER',
        };

        ctx.recorder.event('mail.hand-raise-owner-route-1', actual);
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          calls: 2,
          completed: 2,
          hints: 0,
          tasks: 2,
          timeMs: 20,
        });

        return isDeepStrictEqual(actual, expected)
          ? { ok: true, reason: 'HUMAN_DECISION routed to original restriction sender POLICY-OWNER' }
          : { ok: false, diff: JSON.stringify({ expected, actual }), reason: 'hand-raise-owner-route-1 mismatch' };
      } finally {
        store.close();
      }
    },
  },
];
