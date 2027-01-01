import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered supervisor scene runs the side tab PTY regression', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sidetab-history-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-C08B71E4FBBF1A14076D-REST-OPEN', seed: 1, engine: 'legacy', runId: 'proof', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);
