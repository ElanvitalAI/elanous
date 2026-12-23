import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ops repeat failure scene and its expectation are green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-ops-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', only: 'IMMUNE-FAILURE-TO-STRUCT-P0',
      engine: 'legacy', seed: 1, stateRoot: root, runId: 'repeat-ops', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
