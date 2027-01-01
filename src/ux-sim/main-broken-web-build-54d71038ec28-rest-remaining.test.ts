import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'MAIN-BROKEN-WEB-BUILD-54D71038EC28-REST-REMAINING';

test('remaining web build proof is registered and green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'web-remaining-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id, stateRoot: root, runId: 'web-remaining', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.actual, row.verdict])).toEqual([['pass', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
