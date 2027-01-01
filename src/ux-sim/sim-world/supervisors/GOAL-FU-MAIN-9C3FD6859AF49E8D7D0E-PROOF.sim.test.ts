import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorProof, simWorldScenarios } from './GOAL-FU-MAIN-9C3FD6859AF49E8D7D0E-PROOF.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenarioContext } from '../types.js';

test('registered recovery scene executes its proof', async () => {
  const id = 'GOAL-FU-MAIN-9C3FD6859AF49E8D7D0E-PROOF';
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/' + id + '.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-9c3fd6859af49e8d7d0e-proof.json'), 'utf8'));
  expect(pack).toContain('id: ' + id);
  expect(expected.entries['supervisors/' + id].expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-scene-'));
  const previousConfig = process.env.ELANOUS_CONFIG_DIR;
  process.env.ELANOUS_CONFIG_DIR = join(universeRoot, 'config');
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    if (previousConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR;
    else process.env.ELANOUS_CONFIG_DIR = previousConfig;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('an isolated failed body is retried without becoming a fleet-wide mass case', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-retry-'));
  try {
    expect(await conductorProof(root, 'FU-MAIN-9C3FD6859AF49E8D7D0E')).toBeNull();
    const rows = failures(root).filter(row => row.ref === 'fleet:outcome');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(1);
    expect(rows[0]!.mass).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
