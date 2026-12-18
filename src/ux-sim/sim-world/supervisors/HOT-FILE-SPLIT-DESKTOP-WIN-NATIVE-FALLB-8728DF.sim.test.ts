import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('Windows native policy split through the supervisors scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'native-policy-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', engine: 'legacy', isolate: 'inline', stateRoot, runId: 'native-policy', seed: 1, expectBaseFile: null,
      only: 'HOT-FILE-SPLIT-DESKTOP-WIN-NATIVE-FALLB-8728DF',
    });
    expect(result.scenarios.map(row => row.verdict === 'pass' ? row.verdict : row)).toEqual(['pass']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
