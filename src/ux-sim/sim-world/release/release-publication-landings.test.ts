import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('both release plans permit development and main landings during publication', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'release-publication-landings-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'release', only: 'RELEASE-NO-FREEZE-GUARD-6', seed: 1, engine: 'graph',
      stateRoot, isolate: 'inline', expectBaseFile: null, runId: 'test-release-publication-landings',
    });
    expect(summary.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
