import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('supervisors/LIVE-EYES-MEMBER-CREDITS is discoverable by exact ID, preserves recovery proof, and passes the member credit boundary', async () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  const ids = pack.scenarios.map((row) => row.id);
  expect(ids).toContain('LIVE-EYES-MEMBER-CREDITS');
  expect(ids).toContain('GOAL-FU-RECOVERY-1BCB1B62166F7822E914-19048-PROOF');

  const root = mkdtempSync(join(tmpdir(), 'live-eyes-member-credits-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'LIVE-EYES-MEMBER-CREDITS',
      engine: 'graph',
      seed: 1,
      runId: 'live-eyes-member-credits',
      stateRoot: root,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['LIVE-EYES-MEMBER-CREDITS', 'pass', null],
    ]);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
