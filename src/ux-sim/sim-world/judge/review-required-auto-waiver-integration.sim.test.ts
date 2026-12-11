import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('live waiver integration scene passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-integration-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'judge', seed: 1, engine: 'both', only: 'REVIEW-REQUIRED-AUTO-WAIVER-INTEGRATION',
      expectBaseFile: null, runId: 'review-waiver-integration', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline',
    });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      ['REVIEW-REQUIRED-AUTO-WAIVER-INTEGRATION', 'legacy', 'green', 'pass', 'pass'],
      ['REVIEW-REQUIRED-AUTO-WAIVER-INTEGRATION', 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
