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
