import { expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeHandMail } from '../../../kit/mail-route/hand-route.js';
import { escalationStep, type EscalationDeps } from '../../../msg/hand-escalation-step.js';
import { beaconHands, buildFederationLadder, handClosedOn, readHandMail, sweepHandRaises } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { firstClassOfMail } from '../../../tui/seat-mail-priority.js';

test.each(['board watch', 'hand timer', 'steward beacon'] as const)(
  'HAND-RAISE-OWNER-ROUTE-3 (%s): only an owner outcome stops the ten-minute OP card', async (entry) => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-route-'));
    const store = new MsgStore(join(dir, 'mail.db'));
    const started = Date.parse('2026-12-01T00:00:00Z');
    const at = (elapsed: number) => setSystemTime(new Date(started + elapsed));
    const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: ['CELL-OWNER', 'TEST-HAND'] }] });
    const deps: EscalationDeps = { ladder, now: Date.now, live: true, raiseDecision: () => { throw new Error('unexpected CEO card'); } };
    const deadline = 10 * 60_000;
    try {
      at(0);
      const openRequest = async (cell: string) => {
        const input = { from: 'TEST-HAND', to: 'OP', body: `Decide the scope of ${cell}`, refs: [`block:${cell}`, `cell:${cell}`, 'reason:HUMAN_DECISION', 'cause:cell-scope'] };
        const route = await routeHandMail(input, null, { cellOwnerOf: () => 'CELL-OWNER' });
        expect(route?.to).toBe('CELL-OWNER');
        return store.append({ ...input, to: route!.to, refs: route!.refs, kind: 'request', intent: 'decision' });
      };
      const unanswered = await openRequest('SYNTHETIC-OPEN');
      const answered = await openRequest('SYNTHETIC-ANSWERED');
      at(9 * 60_000);
      store.ackMessage('CELL-OWNER', unanswered.id);
      store.append({ from: 'CLAUDE-OP', to: 'TEST-HAND', kind: 'reply', replyTo: unanswered.id, body: 'Acknowledged.' });
      store.append({ from: 'CELL-OWNER', to: 'TEST-HAND', kind: 'reply', replyTo: answered.id, body: 'Proceed with the revised scope.' });
      const sweeps = {
        'board watch': () => escalationStep(store, deps),
        'hand timer': () => sweepHandRaises(store, deps),
        'steward beacon': () => beaconHands(store, { ...deps, dormantSeats: [] }).fired,
      };
      const opCards = () => store.listCreatedBetween(new Date(started).toISOString(), new Date(started + deadline + 1).toISOString())
        .filter(mail => mail.to === 'OP');

      at(deadline - 1);
      expect(handClosedOn(store, readHandMail(store, unanswered.id)!, ladder)).toBeNull();
      for (const sweep of Object.values(sweeps)) expect(sweep()).toEqual([]);
      expect(opCards()).toEqual([]);

      at(deadline);
      expect(sweeps[entry]()).toHaveLength(1);
      for (const sweep of Object.values(sweeps)) expect(sweep()).toEqual([]);
      const cards = opCards();
      expect(cards).toHaveLength(1);
      const [mail] = cards;
      expect(mail!.refs).toContain(`hand-escalated-from:${unanswered.id}`);
      expect(Date.parse(mail!.createdAt)).toBe(started + deadline);
      expect(firstClassOfMail(mail!)).toBe('card');
      expect(handClosedOn(store, readHandMail(store, answered.id)!, ladder)).toBe('replied');
    } finally {
      setSystemTime();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('HUMAN_DECISION goes to the original restriction sender, not another role', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-direct-'));
  const store = new MsgStore(join(dir, 'mail.db'));
  try {
    const restriction = store.append({ from: 'OP', to: 'TEST-HAND', kind: 'request', body: 'Only one performer may proceed.' });
    const lookup = (id: number) => {
      const row = store.db.query('SELECT id, sender, recipient, kind, intent, reply_to, body FROM msg_messages WHERE id = ?').get(id) as {
        id: number; sender: string; recipient: string; kind: string | null; intent: string | null; reply_to: number | null; body: string | null;
      } | null;
      return row ? { id: row.id, from: row.sender, to: row.recipient, kind: row.kind, intent: row.intent, replyTo: row.reply_to, body: row.body } : null;
    };
    const input = { from: 'TEST-HAND', to: 'TC', body: `Please lift the restriction in #${restriction.id}.`, refs: ['block:restriction', 'cell:SYNTHETIC', 'reason:HUMAN_DECISION'] };
    const route = await routeHandMail(input, null, { cellOwnerOf: () => 'COS', messageById: lookup });
    expect(route?.to).toBe('OP');
    expect(route?.refs).toContain('hand-routed-from:TC');
    const hand = store.append({ ...input, to: route!.to, refs: route!.refs, kind: 'request', intent: 'decision' });
    expect(store.list('OP').map(mail => mail.id)).toContain(hand.id);
    expect(store.list('COS')).toHaveLength(0);
    expect(store.list('TC')).toHaveLength(0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('other-role replies and automated acknowledgements do not resolve an owner request', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-ack-'));
  const store = new MsgStore(join(dir, 'mail.db'));
  try {
    const hand = store.append({ from: 'TEST-HAND', to: 'OP', kind: 'request', intent: 'decision', body: 'Please lift the restriction.', refs: ['block:restriction', 'reason:HUMAN_DECISION', 'hand-routed-from:TC'] });
    const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'COS', seats: ['TEST-HAND'] }] });
    store.append({ from: 'COS', to: 'TEST-HAND', kind: 'reply', replyTo: hand.id, body: 'Acknowledged.' });
    expect(handClosedOn(store, readHandMail(store, hand.id)!, ladder)).toBeNull();
    store.append({ from: 'CLAUDE-OP', to: 'TEST-HAND', kind: 'reply', replyTo: hand.id, body: 'Acknowledged.' });
    expect(handClosedOn(store, readHandMail(store, hand.id)!, ladder)).toBeNull();
    store.ackMessage('OP', hand.id);
    expect(handClosedOn(store, readHandMail(store, hand.id)!, ladder)).toBeNull();
    store.append({ from: 'OP', to: 'TEST-HAND', kind: 'reply', replyTo: hand.id, body: 'The restriction is lifted.' });
    expect(handClosedOn(store, readHandMail(store, hand.id)!, ladder)).toBe('replied');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
