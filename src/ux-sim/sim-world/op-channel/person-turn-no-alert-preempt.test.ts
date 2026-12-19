// DIR-PERSON-TURN-NO-ALERT-PREEMPT — the op-channel scene through the real kernel runner (seeds 1–5 × legacy/graph),
// and the pure gate: the person's side cuts a person's turn, machine P0 mail waits for its end.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { createQueueFinishFirst, midTurnMailAction, personTurnMailGate, preemptsPersonTurn, type QueueClassItem } from '../../../tui/queue-finish-first.js';

const mail = (fields: Partial<QueueClassItem>): QueueClassItem => ({ id: 'q1', text: 'x', kind: 'notice', source: 'seat-mail', ...fields });

test('preemptsPersonTurn: crown · person · proxy · release-stop cut in; machine alert · incident · card · deadline wait', () => {
  expect(preemptsPersonTurn(mail({ firstClass: 'crown', mailRank: 0 }))).toBe(true);
  expect(preemptsPersonTurn(mail({ mailRank: 0 }))).toBe(true);
  expect(preemptsPersonTurn(mail({ mailRank: 1 }))).toBe(true);
  expect(preemptsPersonTurn(mail({ mailKind: 'release-stop', mailIntent: 'alert', firstClass: 'incident', mailRank: 0 }))).toBe(true);
  for (const firstClass of ['incident', 'card', 'deadline'] as const) expect(preemptsPersonTurn(mail({ firstClass, mailRank: 0, mailClass: 'P0' }))).toBe(false);
  expect(preemptsPersonTurn(mail({ mailIntent: 'alert', mailClass: 'P0' }))).toBe(false);
  expect(preemptsPersonTurn({ id: 'u', text: 'hi', kind: 'user' })).toBe(true);
});

test('midTurnMailAction: a machine P0 is held only while a person turn is open', () => {
  const alert = mail({ mailIntent: 'alert', mailKind: 'alert', firstClass: 'incident', mailRank: 0, mailClass: 'P0' });
  expect(midTurnMailAction(alert, 'P0', true, 0, { personTurn: true })).toEqual({ kind: 'held' });
  expect(midTurnMailAction(alert, 'P0', true, 0)).toEqual({ kind: 'steer-now' });
  expect(midTurnMailAction(alert, 'P0', false, 0, { personTurn: false })).toEqual({ kind: 'steer-now' });
  // the CEO's proxy (rank 1 · P1) is not delayed by the P1 60 s gate while holding
  const proxy = mail({ mailRank: 1, mailClass: 'P1', mailIntent: 'request', enqueuedAt: 0 });
  expect(midTurnMailAction(proxy, 'P1', true, 1, { personTurn: true })).toEqual({ kind: 'steer-now' });
});

test('personTurnMailGate: none outside a person turn · held for machine alert · steer for proxy with work open', () => {
  const ff = createQueueFinishFirst({ now: () => 0, opBatch: true });
  const alert = mail({ msgId: 1, mailIntent: 'alert', firstClass: 'incident', mailRank: 0, mailClass: 'P0' });
  const proxy = mail({ id: 'q2', msgId: 2, mailRank: 1, mailClass: 'P1', mailIntent: 'request', enqueuedAt: 0 });
  expect(personTurnMailGate(ff, [alert, proxy], 1, 0).kind).toBe('none');
  ff.noteTurnEnd({ workInProgress: true });
  ff.noteHumanTurn();
  expect(personTurnMailGate(ff, [alert, proxy], 1, 0).kind).toBe('held');
  expect(personTurnMailGate(ff, [alert, proxy], 2, 0).kind).toBe('steer');
  expect(personTurnMailGate(ff, [alert, proxy], 3, 0).kind).toBe('none');
  ff.noteTurnEnd({ workInProgress: false });
  expect(personTurnMailGate(ff, [alert, proxy], 1, 0).kind).toBe('none');
});

for (const seed of [1, 2, 3, 4, 5]) {
  test(`OP-PERSON-TURN-NO-ALERT-PREEMPT · seed ${seed} × legacy/graph green`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-world-person-turn-s${seed}-`));
    try {
      const result = await runSimWorlds({ worldId: 'op-channel', seed, engine: 'both', only: 'OP-PERSON-TURN-NO-ALERT-PREEMPT',
        stateRoot: root, runId: `person-turn-no-alert-preempt-s${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
