import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH.js';
for (const seed of [1, 2]) test(`fleet/MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH seed ${seed}`, async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH.yaml'), 'utf8')).toContain('id: MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH.json'), 'utf8'));
  expect(doc.entries['fleet/MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-repair-'));
  try { expect(await simWorldScenarios[0]!.run({ world: 'fleet', scenarioId: 'MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH', seed, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5, device: () => { throw Error('no device'); } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
