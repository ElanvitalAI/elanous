import { join } from 'node:path';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FAILURE-SLA-ESCALATE',
  title: 'An overdue failure raises one existing escalation',
  async run({ universeRoot }) {
    const root = join(universeRoot, 'failure');
    const start = Date.parse('2026-12-21T00:00:00Z');
    const report = await submitFailure('Synthetic worker failed', {
      kind: 'loop', ref: 'worker:sim', signature: 'synthetic-sla', evidence: 'worker exited 7',
    }, root, start);
    const sweep = (minutes: number) => sweepFailures(root, start + minutes * 60_000, { brain: async () => 'P0 medium STRUCTURAL' });
    await sweep(1);
    await sweep(15);
    const early = openMsgStore(join(root, 'msg/messages.db'));
    try {
      if (early.findByProvenanceKey('failure:' + report.id + ':SLA-OWNER'))
        return simWorldFailure('Failure SLA owner notified before expiry');
    } finally { early.close(); }
    await sweep(16);
    await sweep(16);
    const row = failures(root).find(r => r.id === report.id);
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try {
      const cards = store.list('COS', 0, 100, { includeAcked: true }).filter(m => m.body.startsWith('Escalate-1 failure ' + report.id + '.'));
      const ownerCards = store.list('RUN-DOCTOR', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('failure:' + report.id + ':SLA-OWNER'));
      const observed = [row?.escalationStep ?? null, row?.escalationTo ?? null, cards.length, ownerCards.length, ownerCards[0]?.from ?? null, ownerCards[0]?.needsAck ?? null];
      const expected = [1, 'COS', 1, 1, 'FAILURE-INBOX', true];
      return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true }
        : simWorldFailure(`SLA escalation: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    } finally { store.close(); }
  },
}];
