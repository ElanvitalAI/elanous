import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDeltaMergeFixture } from '../src/ux-sim/sim-world/supervisors/review-delta-invalid-after-merge.js';
import { simWorldScenarios } from '../src/ux-sim/sim-world/supervisors/review-delta-invalid-receipt-acp-path.js';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('preserves deltaAssessmentInvalid as 1 in the receipt when ACP fails after an out-of-scope DELTA-FINDING', async () => {
  const root = mkdtempSync(join(tmpdir(), 'delta-acp-'));
  try {
    const result = await runDeltaMergeFixture(root, { merge: false, overBudget: false, acp: true, rows: ['DELTA-FINDING 6: OPEN | six.ts:6'] });
    expect(result.failed).toBe(1);
    expect(result.result).toMatchObject({ reviewed: false, verdict: null, reviewErrorCode: 'acp-review-failed', deltaOutcome: 'refused', deltaAssessmentInvalid: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered supervisors scenes run green with their checked-in expectations on both engines', async () => {
  const ids = [
    'REVIEW-DELTA-INVALID-RECEIPT-ACP-PATH',
    'REVIEW-DELTA-INVALID-RECEIPT-ACP-PATH-EDGES',
    'REVIEW-DELTA-INVALID-RECEIPT-ACP-PATH-EVENT',
  ];
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(ids);
  const root = mkdtempSync(join(tmpdir(), 'delta-acp-scenes-'));
  const packRoot = join(import.meta.dir, '../src/ux-sim/worlds');
  try {
    for (const id of ids) {
      const result = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot, only: id, seed: 1, engine: 'both',
        expectFile: join(packRoot, 'expect/supervisors/review-delta-invalid-receipt-acp-path.json'),
        expectBaseFile: null, runDir: join(root, id),
      });
      expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`), JSON.stringify(result.rows))
        .toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

for (const [rows, count] of [
  [[], undefined],
  [['DELTA-FINDING 6: OPEN | six.ts:6', 'DELTA-FINDING 7: FIXED'], 2],
] as const) {
  test(`ACP refused delta retains ${count ?? 0} invalid rows`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'delta-acp-'));
    try {
      const result = await runDeltaMergeFixture(root, { merge: false, overBudget: false, acp: true, rows: [...rows] });
      expect(result.failed).toBe(1);
      expect(result.result?.reviewed).toBe(false);
      expect(result.result?.deltaAssessmentInvalid).toBe(count);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
