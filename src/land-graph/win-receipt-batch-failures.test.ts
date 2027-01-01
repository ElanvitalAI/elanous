import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { batchFixture } from '../ux-sim/sim-world/supervisors/case-repair-81a63fa3-22475-1-rest-w3.js';
import { runSimKit } from '../ux-sim/simkit/run.js';

function withBatch(check: (results: ReturnType<typeof batchFixture>) => void, failure: 'missing' | 'throw' = 'missing') {
  const root = mkdtempSync(join(tmpdir(), 'receipt-batch-failures-'));
  try { check(batchFixture(root, failure)); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('unreadable repository tree fails its item while other plans remain observable', () => withBatch(results => {
  expect(results.get(2)).toEqual({ reason: 'source' });
  expect(results.get(1)).toEqual({ tests: ['src/platform/win-device.test.ts'], scenes: [] });
  expect(results.get(3)).toEqual({ reason: 'uncovered:1' });
}));

test('a failed shared repository read is retried per object and preserves other results', () => withBatch(results => {
  expect(results.get(2)).toEqual({ reason: 'source' });
  expect(results.get(1)).toEqual({ tests: ['src/platform/win-device.test.ts'], scenes: [] });
  expect(results.get(3)).toEqual({ reason: 'uncovered:1' });
}, 'throw'));

test('land repair proof runs the actual batch planner alongside the earlier scenario', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-66102-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-66102-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-66102-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
// source: 내부 문서 `SIMKIT`
}, 120_000);

test('unplannable PR fails its item while other plans remain observable', () => withBatch(results => {
  expect(results.get(3)).toEqual({ reason: 'uncovered:1' });
  expect(results.get(1)).toEqual({ tests: ['src/platform/win-device.test.ts'], scenes: [] });
  expect(results.get(2)).toEqual({ reason: 'source' });
}));