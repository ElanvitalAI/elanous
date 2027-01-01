import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { runSimWorlds } from '../kernel.js';

test('writer WIP agrees across the hand pool, steward matching, and assignment guard', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-pool-wip-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'SEAT-POOL-IDLE-IGNORES-WIP-SUPERVISORS', engine: 'legacy', seed: 1,
      stateRoot: root, runId: 'seat-pool-wip-test', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    const [scene] = result.scenarios;
    expect(scene, scene?.diffFirstLine ?? undefined).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
