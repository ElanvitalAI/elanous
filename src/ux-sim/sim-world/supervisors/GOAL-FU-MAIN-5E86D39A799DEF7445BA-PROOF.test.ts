import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the recovery proof runs PREGATE-LIGHT-RATCHET-PARITY through the supervisor world', async () => {
  const id = 'GOAL-FU-MAIN-5E86D39A799DEF7445BA-PROOF';
  const expectFile = join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-FU-MAIN-5E86D39A799DEF7445BA-PROOF.json');
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-pregate-ratchet-parity-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: id,
      engine: 'legacy',
      seed: 1,
      stateRoot: root,
      runId: 'pregate-ratchet-parity-proof',
      expectFile,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
