import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { runSimKit } from '../../simkit/run.js';

test('run authors one scenario and Play consumes its recording', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rtcu-author-'));
  try {
    const { receipt } = await runSimKit({ ref: 'supervisors/GOAL-RTCU-SCENARIO-AUTHOR-FROM-RUN-PROOF',
      isolate: 'inline', seeds: [1, 2], parent });
    expect(receipt.verdict).toBe('green');
    expect(receipt.totals.pass).toBe(receipt.totals.runs);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, loadSimKitPolicy().run.wallBudgetMs);
