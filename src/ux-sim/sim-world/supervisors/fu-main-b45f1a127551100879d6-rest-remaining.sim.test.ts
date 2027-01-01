import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { runSimWorlds } from '../kernel.js';

const id = 'FU-MAIN-B45F1A127551100879D6-REST-REMAINING';
test('registered CLI schedule scene runs in both engines', async () => {
  expect(loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds')).scenarios.filter(row => row.id === id)).toHaveLength(1);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/fu-main-b45f1a127551100879d6-rest-remaining.json'), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const stateRoot = mkdtempSync(join(tmpdir(), 'schedule-remaining-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, expectBaseFile: null, runId: 'schedule-remaining', stateRoot, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120000);
