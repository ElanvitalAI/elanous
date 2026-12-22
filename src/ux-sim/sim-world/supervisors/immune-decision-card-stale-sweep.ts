import { strict as assert } from 'node:assert';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService, type CardView } from '../../../decisions/decision-cards.js';
import type { PendingQuestion } from '../../../ask-user-question/pending-questions.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GOAL-IMMUNE-DECISION-CARD-STALE-SWEEP-PROOF';
export const cases = [ID, `${ID}-UNREADABLE`, `${ID}-CONCURRENT`] as const;
export async function proveStaleSweep(root: string, scene: string): Promise<void> {
  let clock = Date.parse('2026-12-22T00:00:00Z');
  const now = () => new Date(clock);
  const dueAt = new Date(clock + 60_000).toISOString(); // Synthetic question deadline, not product policy.
  const ledger = new DecisionLedger({ stateDir: root, now,
    resolveVersion: () => ({ released: '0.4.24', dev: '0.4.25-dev.0' }) as never });
  const sent: CardView[] = [];
  const edited: CardView[] = [];
  let unreadable = false;
  let concurrent: (() => void) | undefined;
  const question: PendingQuestion = {
    id: 'auq:stale:abcde', runId: 'fixture-run', startedAt: now().toISOString(), expiresAt: dueAt,
    surface: 'file', delivery: 'file', questions: [{ id: 'scope', question: 'Continue this run?', impact: 'high',
      options: [{ label: 'Continue', description: 'Resume' }, { label: 'Stop', description: 'Stop' }] }],
  };
  const service = new DecisionCardService({ ledger, now, signer: null, ownerIds: ['fixture-owner'],
    pendingQuestions: () => {
      const action = concurrent; concurrent = undefined; action?.();
      return unreadable ? { ok: false, error: 'Synthetic unavailable source' } : { ok: true, questions: [question] };
    },
    transport: { platform: 'telegram', ownerChats: async () => ['fixture-owner'],
      send: async (chat, view) => { sent.push(view); return { chat, message: String(sent.length) }; },
      edit: async (_ref, view) => { edited.push(view); }, notify: async () => {} },
  });
  assert.equal((await service.tick()).sent, 1); // Real bridge raises and sends the card.
  const entry = ledger.list({ status: 'open' })[0]!;
  const raise = (title: string, resume?: { questionId: string }) => ledger.raise({
    title, category: 'scope', scqa: { s: 'Synthetic pending decision', c: 'Waiting for a choice' },
    options: [{ key: 'a', label: 'Continue', consequence: 'Resume' }, { key: 'b', label: 'Stop', consequence: 'Stop' }],
    recommendation: { skipped: true, reason: 'Fixture' }, raisedBy: { agent: 'fixture-agent' }, dueAt,
    ...(resume ? { resume } : {}),
  });
  const ordinary = raise('Ordinary overdue decision');
  clock += 59_999;
  await service.tick();
  assert.equal(ledger.show(entry.id).status, 'open');
  clock += 1; // Expiry boundary, not merely well after it.
  if (scene.endsWith('-UNREADABLE')) unreadable = true;
  if (scene.endsWith('-CONCURRENT')) {
    const racer = raise('Concurrent writer target', { questionId: 'auq:stale:racer' });
    const other = new DecisionLedger({ stateDir: root, now,
      resolveVersion: () => ({ released: '0.4.24', dev: '0.4.25-dev.0' }) as never });
    concurrent = () => other.withdraw(racer.id, 'Closed by another writer');
    await service.tick();
    assert.equal(ledger.show(racer.id).withdrawReason, 'Closed by another writer');
    assert.equal(ledger.show(racer.id).history.filter(row => row.type === 'withdrawn').length, 1);
    assert.ok(!sent.some(view => view.text.includes(racer.id))); // Stale snapshot must not send open buttons.
  } else {
    assert.equal((await service.tick()).closed, 1);
  }
  const swept = ledger.show(entry.id);
  assert.equal(swept.status, 'withdrawn');
  assert.match(swept.withdrawReason!, /Expired pending question/);
  assert.equal(swept.history.filter(row => row.type === 'withdrawn').length, 1); // Cleanup row is durable.
  assert.equal(ledger.show(ordinary.id).status, 'open');
  assert.ok(edited.some(view => view.text.includes(entry.id) && view.buttons.length === 0));
  const sentCount = sent.length;
  await service.tick();
  assert.equal(sent.length, sentCount);
  assert.equal(ledger.show(entry.id).history.filter(row => row.type === 'withdrawn').length, 1);
  // setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a, no process creation or signaling.
}
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(id => ({
  id, title: 'Expired pending-question cards gain one cleanup row; ordinary deadlines remain open',
  async run(ctx) {
    await proveStaleSweep(ctx.universeRoot, id);
    ctx.recorder.event('decision-card:stale-sweep', { scene: id, cleanupRows: 1 });
    return { ok: true };
  },
}));
