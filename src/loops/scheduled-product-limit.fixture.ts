// Offline decision-card fixture; never used by the live trigger.
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { applyCliConfirm, buildCliConfirmRaise, loadCliConfirmPolicy } from '../decisions/cli-oob-confirm.js';

export function fixtureProductLimit(stateDir: string, kind: 'owner' | 'auto' | 'other' | 'withdrawn', amount = 2, period: 'film' | 'day' = 'film') {
  const now = new Date();
  const ledger = new DecisionLedger({ stateDir, now: () => now, resolveVersion: () => ({ released: 'fixture', dev: 'fixture' }) as never,
    postDecisionNotice: () => 0, pointToBus: () => {} });
  const text = amount.toFixed(2);
  const title = period === 'day' ? `Scheduled product daily total: USD ${text}` : `Scheduled product film limit: USD ${text}`;
  const label = period === 'day' ? `Allow USD ${text} per day for scheduled product films` : `Allow USD ${text} per scheduled product film`;
  const entry = ledger.raise({ title, category: 'money',
    scqa: { s: 'A scheduled product film has a proposed limit.', c: 'Only the owner can approve it.' },
    options: [{ key: 'a', label, consequence: 'Allow spending up to the limit.' },
      { key: 'b', label: 'Do not allow', consequence: 'Do not spend.' }],
    recommendation: { skipped: true, reason: 'Owner decides.' }, raisedBy: { agent: 'fixture' } });
  if (kind === 'withdrawn') { ledger.withdraw(entry.id, 'fixture'); return; }
  if (kind === 'auto') { ledger.decide(entry.id, 'a', { kind: 'auto', agent: 'fixture', delegation: 'fixture' }); return; }
  const items = [{ id: entry.id, choice: 'a' }];
  const card = ledger.raise(buildCliConfirmRaise(items, [entry], { agent: 'fixture', host: 'fixture', ssh: false, tty: true, now }, loadCliConfirmPolicy()).input);
  const id = kind === 'owner' ? '111' : '999';
  const decided = ledger.decide(card.id, 'a', { kind: 'human', via: 'telegram', platformUserId: id });
  const result = applyCliConfirm(ledger, decided, id);
  if (!result.ok) throw new Error(`Fixture confirmation failed: ${JSON.stringify(result)}`);
}
