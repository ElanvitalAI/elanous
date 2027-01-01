import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './apps-preview-picture.js';

const manifest = loadSimWorldPack('nexus', resolve(import.meta.dir, '../../worlds'));
const entry = manifest.scenarios.find(scene => scene.id === 'APPS-PREVIEW-PICTURE');

// source: #65842 — exercise the isolated-scene browser wrapper through the real scenario.
test('picture scene captures when the simulator is sandboxed', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'app-picture-sandbox-'));
  const previous = process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED;
  try {
    process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED = '1';
    const events: string[] = [];
    const recorder = { event: (name: string) => { events.push(name); } };
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'APPS-PREVIEW-PICTURE', engine: 'graph', seed: 1, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events).toEqual(['version-pictures', 'slow-load-pictures']);
    if (process.platform === 'linux' || process.platform === 'darwin') expect(existsSync(join(universeRoot, 'app-preview-picture', 'fixture-browser'))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED; else process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED = previous;
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: #65842 — browser launch and capture inside the simulator.
}, 60_000);

test('picture scene is registered in the nexus pack', () => {
  expect(manifest.world).toBe('nexus');
  expect(entry?.module).toBe('src/ux-sim/sim-world/nexus/apps-preview-picture.ts');
});

for (const seed of [1, 2, 3]) test(`each version has both pictures (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'app-picture-scene-'));
  try {
    expect(manifest.world).toBe('nexus');
    expect(entry?.module).toBe('src/ux-sim/sim-world/nexus/apps-preview-picture.ts');
    const { simWorldScenarios } = await import(resolve(import.meta.dir, '../../../..', entry!.module));
    const scenario = simWorldScenarios.find((item: { id: string }) => item.id === entry!.id);
    expect(scenario).toBeDefined();
    const events: string[] = [];
    const recorder = { event: (name: string) => { events.push(name); } };
    expect(await scenario.run({ universeRoot, world: 'nexus', scenarioId: 'APPS-PREVIEW-PICTURE', engine: 'graph', seed, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events).toContain('version-pictures');
    expect(events).toContain('slow-load-pictures');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
