import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { runSimWorlds } from '../kernel.js';

const id = 'FU-MAIN-3DB16DF32FBAAF8FC4E5-REST-REMAINING';
test('registered web types regression scene runs in both engines', async () => {
  expect(loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds')).scenarios.filter(row => row.id === id)).toHaveLength(1);
  const stateRoot = mkdtempSync(join(tmpdir(), 'web-types-remaining-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, expectBaseFile: null, runId: 'web-types-remaining', stateRoot, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120000);
