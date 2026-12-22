import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { replayBodyCost } from './body-cost-measured-ledger.js';
for (const edge of ['measured', 'stale', 'oom', 'waste'] as const) test(`body-cost real recorder/ledger/reader: ${edge}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-cost-'));
  try { expect(await replayBodyCost(root, edge)).toBe(true); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
