import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { checkOverlapReceipt } from './GOAL-RELAY-OVERLAP-HANDOVER-PROOF.js';

test('the proof rejects an empty, filtered or failed suite', () => {
  expect(checkOverlapReceipt(0, '')).toHaveLength(9);
  expect(checkOverlapReceipt(1, '(pass) RELAY-OVERLAP-HANDOVER scenes > S2: one case')).toContain('suite exited 1');
  expect(checkOverlapReceipt(0, '(skip) RELAY-OVERLAP-HANDOVER scenes > S1 + gap: skipped')).toContain('missing pass: S1 + gap:');
});

test('registered proof runs the relay overlap cases through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'relay-overlap-proof-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-RELAY-OVERLAP-HANDOVER-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n')).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
