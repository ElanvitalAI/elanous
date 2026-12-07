import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('LAND-FINISHER-TO-DESK queues, retries and harvests outside the tick', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-finisher-desk-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', runId: 'land-finisher-to-desk', only: 'LAND-FINISHER-TO-DESK', engine: 'both', seed: 1,
      packRoot, expectBaseFile: null, expectFile: join(packRoot, 'sim-world-expect.json'), stateRoot, isolate: 'inline',
    });
    expect(result.counts.pass).toBe(2);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
