import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './dsp-acts-on-real-hands.js';
import { simWorldScenarios as supervisorScenarios } from '../supervisors/dsp-acts-on-real-hands.js';

test('each scene module exports only its own registered scenario', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['DSP-ACTS-ON-REAL-HANDS']);
  expect(supervisorScenarios.map(scene => scene.id)).toEqual(['GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF']);
});

test('a seat without a pane is recovered only by freeing the cell it holds', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-real-hands-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('the real-hands scene preserves recovery and delayed assignment checks with a second seed', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-real-hands-second-seed-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 2 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('the supervisors proof has one owner under its repaired scene id', () => {
  const pack = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT);
  const proof = pack.scenarios.find(scene => scene.id === 'GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF');
  expect(pack.scenarios.filter(scene => scene.id === 'GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF')).toHaveLength(1);
  expect(proof?.module).toBe('src/ux-sim/sim-world/supervisors/dsp-acts-on-real-hands.ts');
  expect(pack.scenarios.some(scene => scene.id === 'DSP-ACTS-ON-REAL-HANDS')).toBe(false);
  expect(existsSync(resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect/supervisors/DSP-ACTS-ON-REAL-HANDS.json'))).toBe(true);
});

test('DSP and supervisors changed packs never register the same scene id', () => {
  const packs = ['dsp', 'supervisors'].map(world => loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT));
  const ids = packs.flatMap(pack => pack.scenarios.map(scene => scene.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(packs.map(pack => pack.scenarios.map(scene => scene.id).filter(id => id === 'DSP-ACTS-ON-REAL-HANDS' || id === 'GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF'))).toEqual([
    ['DSP-ACTS-ON-REAL-HANDS'],
    ['GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF'],
  ]);
});

test('the registered supervisors proof loads its module and matching green expectation', async () => {
  const id = 'GOAL-DSP-ACTS-ON-REAL-HANDS-SUPERVISORS-PROOF';
  const row = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(scene => scene.id === id);
  expect(row?.module).toBe('src/ux-sim/sim-world/supervisors/dsp-acts-on-real-hands.ts');
  const shard = JSON.parse(readFileSync(resolve(DEFAULT_SIM_WORLD_PACK_ROOT, `expect/supervisors/${id}.json`), 'utf8'));
  expect(shard.entries[`supervisors/${id}`].expect).toBe('green');
  const loaded = await import(resolve(DEFAULT_SIM_WORLD_PACK_ROOT, '../../..', row!.module!));
  const scenario = loaded.simWorldScenarios.find((scene: { id: string }) => scene.id === id);
  expect(scenario).toBeDefined();
  const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-supervisors-proof-'));
  try {
    expect(await scenario.run({ universeRoot, seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('the repaired registration set is accepted by the duplicate-owner ratchet', () => {
  const changed = new Set([
    resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/dsp/dsp-acts-on-real-hands.yaml'),
    resolve(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/supervisors/dsp-acts-on-real-hands.yaml'),
    resolve(DEFAULT_SIM_WORLD_PACK_ROOT, '../sim-world/supervisors/dsp-acts-on-real-hands.ts'),
  ]);
  expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, changed)).toEqual([]);
});
