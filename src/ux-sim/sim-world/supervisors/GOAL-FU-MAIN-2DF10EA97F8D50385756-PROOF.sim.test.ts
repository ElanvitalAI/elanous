import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const SCENE = 'GOAL-FU-MAIN-2DF10EA97F8D50385756-PROOF';
const REPO_ROOT = join(import.meta.dir, '../../../..');

test('the recovery proof is packed, expected green, and the named shell test passes with no repair', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-2DF10EA97F8D50385756-PROOF.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-2DF10EA97F8D50385756-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(pack).toContain(`id: ${SCENE}`);
  expect(expectJson.entries?.[`supervisors/${SCENE}`]?.expect).toBe('green');
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === SCENE)).toBe(true);

  const root = mkdtempSync(join(tmpdir(), 'fu-main-2df10ea-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: SCENE,
      engine: 'legacy',
      seed: 1,
      stateRoot: root,
      runId: 'fu-main-2df10ea-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: SCENE, actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
