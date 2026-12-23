import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { failures } from '../../../kit/failure-inbox/index.js';

test('GOAL-FAIL-STRUCT-566FF15F62E7C63E0AF5-1807-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-unmeasured-'));
  try {
    const head = '47b0b250d9482b5879ee73bd2f39ff3b23b9a4b6';
    const now = new Date('2026-12-22T06:00Z');
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
    const verifier: MainVerifier = { gate, ready: () => true, clock: () => now, check: async () => undefined };
    await refreshMain(root, verifier);
    await refreshMain(root, verifier);
    await refreshMain(root, verifier);
    const rows = failures(root);
    expect(rows.filter(row => row.line === 'Main verification gate host unavailable')).toHaveLength(0);
    expect(rows).toMatchObject([{ ref: 'main-unmeasured:' + head, count: 3, line: 'Main verification gate result unmeasured' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
