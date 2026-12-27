import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('relay bootstrap failure preserves safe rollback state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-repair-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-51305-PROOF', stateRoot: root, runId: 'relay-repair', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
