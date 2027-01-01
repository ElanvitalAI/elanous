import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-MAIN-BROKEN-WEB-BUILD-23C66A6A3B3E-PROOF';

test('web build proof is registered and observes both the original failure and the green main build', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'web-build-23c6-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1, stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => ({ actual: s.actual, verdict: s.verdict }))).toEqual([
      { actual: 'pass', verdict: 'pass' }, { actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
