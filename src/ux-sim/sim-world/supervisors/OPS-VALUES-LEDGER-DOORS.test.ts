import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOpsValuesLedgerDoors } from './OPS-VALUES-LEDGER-DOORS.js';

test('synthetic operator events exercise ledger doors and reader', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-ledger-doors-'));
  try {
    const result = await runOpsValuesLedgerDoors(root);
    expect(result.rejected).toBe(7);
    expect(result.cli.claudeHands).toBe(2);
    expect(result.rows).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
