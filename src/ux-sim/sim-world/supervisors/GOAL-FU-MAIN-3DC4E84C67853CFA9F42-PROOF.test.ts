import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-FU-MAIN-3DC4E84C67853CFA9F42-PROOF';
test('registered recovery proof runs through both supervisor engines', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1, stateRoot: root, runId: 'recovery-proof', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors', `${id}.json`), expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ engine, expected, actual, verdict }) => ({ engine, expected, actual, verdict })), JSON.stringify(result.scenarios)).toEqual([
      { engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
