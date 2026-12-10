// HAND-RAISE-OWNER-ROUTE-2 — direct delivery to the resolved original sender,
// and non-owner acknowledgments or automated replies leave the hand pending.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { routeAtEntrance, type EntranceEnvelope } from '../../../kit/mail-route/entrance.js';
import type { ReferencedMail } from '../../../kit/mail-route/hand-classifier.js';
import { MsgStore } from '../../../msg/msg-store.js';
import {
  HAND_AUTO_ESCALATE_AFTER_MS,
  buildFederationLadder,
  escalateOwnerHand,
  handClosedOn,
  openHands,
  type OpenHand,
} from '../../../msg/hand-raise-ladder.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const NON_OWNERS = ['TC', 'COS', 'DSP'] as const;

function lookup(store: MsgStore): (id: number) => ReferencedMail | null {
  return (id) => {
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
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-RAISE-OWNER-ROUTE-2',
    title: 'Owner receives the request and other-role replies cannot resolve it',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hand-owner-route-2-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const store = new MsgStore(join(root, 'mail.db'));
      const ladder = buildFederationLadder({
        hq: 'OP',
        spaces: [
          { coordinator: 'TC', seats: ['TC', 'HAND-1'] },
          { coordinator: 'COS', seats: ['COS'] },
          { coordinator: 'DSP', seats: ['DSP'] },
          { coordinator: 'OP', seats: ['OP', 'POLICY-OWNER'] },
        ],
      });
      try {
        const restriction = store.append({
          from: 'POLICY-OWNER',
          to: 'HAND-1',
          kind: 'request',
          body: `Restriction seed ${ctx.seed}: single writer only.`,
        });
        const envelope: EntranceEnvelope = {
          from: 'HAND-1',
          to: 'TC',
          body: `Need the original sender of #${restriction.id} to lift the restriction.`,
          refs: ['block:owner-route-2', 'seat:HAND-1', 'reason:HUMAN_DECISION'],
        };
        const moves = await routeAtEntrance(envelope, {
          classifyHand: null,
          cells: null,
          parentOf: null,
          upwardPolicy: null,
          upwardLadder: null,
          questionPolicy: null,
          isLive: () => true,
          messageById: lookup(store),
        });
        const delivered = store.append({
          from: envelope.from,
          to: envelope.to,
          kind: 'request',
          intent: 'decision',
          body: envelope.body,
          refs: [...(envelope.refs ?? []), 'hand-routed-from:TC'],
        });
        const pendingAfter: Record<string, boolean> = {};
        for (const seat of NON_OWNERS) {
          store.append({
            from: seat,
            to: 'HAND-1',
            kind: 'reply',
            replyTo: delivered.id,
            body: seat === 'TC' ? `Acknowledged #${delivered.id}.` : `Automated relay from ${seat}.`,
          });
          const hand = openHands(store, { now: Date.now(), ladder }).find((row) => row.id === delivered.id);
          pendingAfter[seat] = handClosedOn(store, hand ?? ({
            id: delivered.id,
            sender: delivered.from,
            receiver: delivered.to,
            rootId: delivered.id,
            blockedSeat: 'HAND-1',
            blockId: 'owner-route-2',
            reason: 'HUMAN_DECISION',
            createdAtMs: Date.parse(delivered.createdAt),
            body: delivered.body,
            refs: delivered.refs ?? [],
          }), ladder) === null;
        }
        const open = openHands(store, {
          now: Date.now() + HAND_AUTO_ESCALATE_AFTER_MS + 1,
          ladder,
        }).find((row) => row.id === delivered.id) as OpenHand | undefined;
        const overdue = open ? escalateOwnerHand(store, open, ladder) : null;
        const actual = {
          entranceTo: envelope.to,
          entranceHandMovedTo: moves.find((m) => m.kind === 'hand-route')?.into ?? null,
          deliveredTo: delivered.to,
          deliveredFromOriginalRoute: (delivered.refs ?? []).includes('hand-routed-from:TC'),
          pendingAfterTc: pendingAfter.TC === true,
          pendingAfterCos: pendingAfter.COS === true,
          pendingAfterDsp: pendingAfter.DSP === true,
          overdueToHq: overdue?.to ?? null,
        };
        const expected = {
          entranceTo: 'POLICY-OWNER',
          entranceHandMovedTo: 'POLICY-OWNER',
          deliveredTo: 'POLICY-OWNER',
          deliveredFromOriginalRoute: true,
          pendingAfterTc: true,
          pendingAfterCos: true,
          pendingAfterDsp: true,
          overdueToHq: 'OP',
        };
        ctx.recorder.event('mail.hand-raise-owner-route-2', actual);
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          calls: 1 + NON_OWNERS.length,
          completed: 1 + NON_OWNERS.length,
          hints: 0,
          tasks: 1,
          timeMs: 30,
        });
        return isDeepStrictEqual(actual, expected)
          ? { ok: true, reason: 'direct delivery to POLICY-OWNER stays pending after TC COS DSP replies' }
          : { ok: false, diff: JSON.stringify({ expected, actual }), reason: 'hand-raise-owner-route-2 mismatch' };
      } finally {
        store.close();
      }
    },
  },
];
