import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-9B9362AF7B899CC60850-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('registered recovery scene executes its proof', async () => {
  const id = 'GOAL-FU-MAIN-9B9362AF7B899CC60850-PROOF';
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/' + id + '.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-9b9362af7b899cc60850-proof.json'), 'utf8'));
  expect(pack).toContain('id: ' + id);
  expect(expected.entries['supervisors/' + id].expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
