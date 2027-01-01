import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/PROMISE-KEPT-FU-RECOVERY-848375CF862547E30756-1920.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

const id = 'PROMISE-KEPT-FU-RECOVERY-848375CF862547E30756-1920';
const modulePath = 'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-FU-RECOVERY-848375CF862547E30756-1920.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/PROMISE-KEPT-FU-RECOVERY-848375CF862547E30756-1920.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/PROMISE-KEPT-FU-RECOVERY-848375CF862547E30756-1920.json';

test('FU recovery promise scene is registered with its supervisor module', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');
});

test('FU recovery promise stays green for seeds 1..3 and restores the negative control', async () => {
  for (const seed of [1, 2, 3]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `promise-kept-fu-recovery-${seed}-`));
    try {
      const ctx = { universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
});
