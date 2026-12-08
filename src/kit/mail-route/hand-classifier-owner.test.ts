import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { routeAtEntrance, type EntranceEnvelope } from './entrance.js';
import { extractReferencedMailIds, resolveHumanDecisionOwner, type ReferencedMail } from './hand-classifier.js';
import { routeHandMail } from './hand-route.js';

describe('HAND-RAISE-OWNER-ROUTE-1: HUMAN_DECISION owner resolution', () => {
  test('resolves decision-maker to the original referenced restriction sender rather than intermediary acknowledgments', async () => {
    const original: ReferencedMail = {
      id: 123,
      from: 'POLICY-OWNER',
      body: 'Do not run this test without approval.',
    };
    const acknowledgment: ReferencedMail = {
      id: 124,
      from: 'INTERMEDIARY',
      kind: 'reply',
      replyTo: 123,
      body: 'Acknowledged #123.',
    };
    const byId = new Map<number, ReferencedMail>([
      [original.id, original],
      [acknowledgment.id, acknowledgment],
    ]);

    // Order in body must not matter: intermediary cited first still resolves to POLICY-OWNER.
    const route = await routeHandMail(
      {
        from: 'HAND-1',
        to: 'TC',
        body: `Need lift on PR #40931; #${acknowledgment.id} acknowledged #${original.id}.`,
        refs: ['block:owner-test', 'reason:HUMAN_DECISION'],
      },
      null,
      { messageById: (id) => byId.get(id) ?? null },
    );

    expect(route?.to).toBe('POLICY-OWNER');
    expect(route?.rerouted).toBe(true);
    expect(route?.refs).toContain('hand-routed-from:TC');
  });

  test('ignores intermediary ack without replyTo and handles multi-hop reply chains and PR number exclusions', async () => {
    const rootDecision: ReferencedMail = { id: 275483, from: 'OP', kind: 'request', body: 'Single performer restriction.' };
    const intermediateAck: ReferencedMail = { id: 292211, from: 'COS', body: 'Acknowledged #275483.' };
    const hopReply: ReferencedMail = { id: 292216, from: 'DSP', kind: 'reply', replyTo: 275483, body: 'Relayed.' };
    const table = new Map<number, ReferencedMail>([
      [275483, rootDecision],
      [292211, intermediateAck],
      [292216, hopReply],
    ]);

    expect(extractReferencedMailIds('PR #40931 wait #292211 (#275483)', ['msg:292216'])).toEqual([292216, 292211, 275483]);

    expect(
      resolveHumanDecisionOwner({
        body: 'Blocked on PR #40931 after #292211 and #292216',
        askingSeat: 'HAND-L3',
        messageById: (id) => table.get(id) ?? null,
      }),
    ).toBe('OP');

    // Failing lookup must fail open to existing routing rather than throwing.
    const fallback = await routeHandMail(
      { from: 'HAND-1', to: 'TC', body: 'Need decision on #275483', refs: ['block:b1', 'reason:HUMAN_DECISION'] },
      null,
      {
        isPoolHand: () => true,
        messageById: () => { throw new Error('store unreadable'); },
      },
    );
    expect(fallback?.to).toBe('TC');
  });

  test('routes through routeAtEntrance using a real MsgStore lookup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hand-owner-route-1-'));
    const store = new MsgStore(join(dir, 'mail.db'));
    try {
      const restriction = store.append({ from: 'OP', to: 'HAND-1', kind: 'request', body: 'Single performer only.' });
      const ack = store.append({ from: 'COS', to: 'HAND-1', kind: 'reply', replyTo: restriction.id, body: '받음' });
      const envelope: EntranceEnvelope = {
        from: 'HAND-1',
        to: 'TC',
        body: `Approval of #${restriction.id} needed (#${ack.id} replied).`,
        refs: ['block:owner-e2e', 'reason:HUMAN_DECISION'],
      };
      const moves = await routeAtEntrance(envelope, {
        classifyHand: null,
        cells: null,
        parentOf: null,
        upwardPolicy: null,
        upwardLadder: null,
        questionPolicy: null,
        isLive: () => true,
        messageById: (id) => {
          const row = store.db.query('SELECT id, sender, recipient, kind, intent, reply_to, body, refs_json FROM msg_messages WHERE id = ?').get(id) as {
            id: number; sender: string; recipient: string; kind: string | null; intent: string | null; reply_to: number | null; body: string | null; refs_json: string | null;
          } | null;
          return row ? { id: row.id, from: row.sender, to: row.recipient, kind: row.kind, intent: row.intent, replyTo: row.reply_to, body: row.body } : null;
        },
      });
      expect(envelope.to).toBe('OP');
      expect(moves.some((m) => m.kind === 'hand-route' && m.into === 'OP')).toBe(true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
