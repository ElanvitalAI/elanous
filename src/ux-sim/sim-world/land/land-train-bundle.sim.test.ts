import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-train-bundle.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (graph runner per scene)
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('LAND-TRAIN scenes are registered in the land pack and expected green', () => {
  const ids = ['LAND-TRAIN-BUNDLE', 'LAND-TRAIN-ISOLATE', 'LAND-TRAIN-OVERLAP', 'LAND-TRAIN-QUEUE-30', 'LAND-TRAIN-UNMEASURED-SOLO', 'LAND-TRAIN-MAIN-RED', 'LAND-TRAIN-UNMEASURED', 'LAND-TRAIN-MERGE-API-HOLD', 'LAND-TRAIN-OWNER-EJECT', 'LAND-TRAIN-FLAKY-RECHECK', 'LAND-TRAIN-CLASSES'];
  expect(simWorldScenarios.map((s) => s.id)).toEqual(ids);
  const root = resolve(import.meta.dir, '../../../..');
  const yaml = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/land-train-bundle.yaml'), 'utf8');
  const exp = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/land/land-train-bundle.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  for (const id of ids) {
    expect(yaml).toContain(`id: ${id}`);
    expect(exp.entries[`land/${id}`]?.expect).toBe('green');
  }
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-land-train-${scene.id}-`));
    dirs.push(universeRoot);
    const events: { kind: string; data: unknown }[] = [];
    const ctx = {
      world: 'land', scenarioId: scene.id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await scene.run(ctx);
    expect(r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`).toBe('ok');
    expect(events.length).toBe(1);
  });
}
