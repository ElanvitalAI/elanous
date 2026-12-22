import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { runSimWorlds } from '../kernel.js';

test('release cut continues with the rehearsal advisory in normal and quick-surgery', async () => {
  const stateRoot = mkdtempSync('/tmp/sim-release-waivers-');
  try {
    const result = await runSimWorlds({
      worldId: 'release', only: 'RELEASE-REHEARSAL-WAIVE-STILL-STOPS',
      runId: 'test-release-waivers', seed: 1, engine: 'both', stateRoot, isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(2);
    expect(result.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine }))).toEqual([
      { verdict: 'pass', diffFirstLine: null },
      { verdict: 'pass', diffFirstLine: null },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
