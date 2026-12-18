import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/GOAL-CUSTOMER-NAME-RECEIPT-CANONICAL-PROOF is green on 3 seeds — real pregate, waiter, triage and intake', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-customer-name-receipt-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/GOAL-CUSTOMER-NAME-RECEIPT-CANONICAL-PROOF',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-CUSTOMER-NAME-RECEIPT-CANONICAL-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 300_000);
