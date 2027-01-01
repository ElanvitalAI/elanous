import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const SCENE = 'GOAL-FU-MAIN-08FA13177A748891545D-PROOF';
const REPO_ROOT = join(import.meta.dir, '../../../..');

test('the recovery proof is packed, expected green, and the named reading-tools-only test passes', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-08fa13177a748891545d-proof.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-08fa13177a748891545d-proof.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(pack).toContain(`id: ${SCENE}`);
  expect(expectJson.entries?.[`supervisors/${SCENE}`]?.expect).toBe('green');
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === SCENE)).toBe(true);

  const root = mkdtempSync(join(tmpdir(), 'fu-main-08fa131-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: SCENE,
      engine: 'legacy',
      seed: 1,
      stateRoot: root,
      runId: 'fu-main-08fa131-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: SCENE, actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
