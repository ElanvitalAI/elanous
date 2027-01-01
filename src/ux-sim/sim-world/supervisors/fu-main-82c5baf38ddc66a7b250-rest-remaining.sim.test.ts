import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('supervisor runs auto-open seed 1 and preserves the private handoff note', async () => {
  const id = 'FU-MAIN-82C5BAF38DDC66A7B250-REST-REMAINING';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === id)).toHaveLength(1);
  const stateRoot = mkdtempSync(join(tmpdir(), 'browser-recovery-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'legacy', seed: 1,
      stateRoot, runId: 'browser-recovery-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict, row.diffFirstLine]))
      .toEqual([[id, 'pass', 'pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
