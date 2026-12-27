import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from './decision-ledger.js';

test.each([
  ['withdrawn', { decision: 'revoke' }],
  ['expired', { decision: 'no', prefer: 'spot', until: '2026-12-14T00:00:00Z' }],
  ['malformed', 'not-json'],
])('a newer %s OP standing decision does not revive an older authorization', (_name, replacement) => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-standing-'));
  try {
    const ledger = new DecisionLedger({ stateDir: root, now: () => new Date('2026-12-15T00:00:00Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const record = (decision: string) => ledger.recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'capacity', decision });
    record(JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }));
    record(typeof replacement === 'string' ? replacement : JSON.stringify(replacement));
    expect(ledger.paidVmStanding(new Date('2026-12-15T00:00:00Z'), 24)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
