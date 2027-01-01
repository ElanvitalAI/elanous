import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('desktop/NOTE-ON-WORK-IS-DONE-BY-AI seed 1', async () => {
  const root = mkdtempSync(join(tmpdir(), 'note-work-test-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'NOTE-ON-WORK-IS-DONE-BY-AI', seed: 1,
      engine: 'legacy', isolate: 'inline', stateRoot: root,
      runId: 'note-work-test', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({
      world: 'desktop', scenario: 'NOTE-ON-WORK-IS-DONE-BY-AI',
      seed: 1, expected: 'green', actual: 'pass', verdict: 'pass',
    });
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
