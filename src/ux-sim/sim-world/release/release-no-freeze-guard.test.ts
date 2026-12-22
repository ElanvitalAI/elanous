import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('RELEASE-NO-FREEZE-GUARD-2 enforces publication identity through the real publish node', async () => {
  const stateRoot = mkdtempSync(`${tmpdir()}/release-identity-`);
  try {
    const result = await runSimWorlds({
      worldId: 'release',
      only: 'RELEASE-NO-FREEZE-GUARD-2',
      seed: 1,
      engine: 'graph',
      runId: 'test-release-publication-identity',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
