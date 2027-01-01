import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-LAND-REPAIR-58393-PROOF.js';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios as busySpotScenarios } from './sim-world/supervisors/busy-spots-do-not-count-as-new-seats.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

test('land repair 58393 proof runs spot catch-up on both engines and seeds', async () => {
  const id = 'GOAL-LAND-REPAIR-58393-PROOF';
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-58393-PROOF.yaml', 'utf8'))).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58393-PROOF.ts' }] });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-58393-PROOF.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-LAND-REPAIR-58393-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58393-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: id, stateRoot: join(root, String(seed)), runId: `land-repair-58393-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('busy spot observations are recorded as a named object', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58393-observations-'));
  const events: Array<{ kind: string; data: Readonly<Record<string, unknown>> | undefined }> = [];
  const ctx = { universeRoot: root, seed: 1, recorder: { event: (kind: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
  try {
    expect(await busySpotScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('spot.busy-observations');
    expect(events[0]!.data).toMatchObject({ observations: [
      { mode: 'full', launches: 1, plan: { workers: 35 } },
      { mode: 'no-seats', launches: 0, plan: { workers: 18 } },
      { mode: 'empty', launches: 0, plan: { workers: 18 } },
      { mode: 'budget', launches: 0, plan: { workers: 35 } },
    ] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('land repair 58393 proof runs busy-spots and login-refusal supervisor scenarios on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58393-sup-'));
  try {
    for (const id of ['BUSY-SPOTS-DO-NOT-COUNT-AS-NEW-SEATS', 'SPOT-REFUSES-A-LOGIN']) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: join(root, id), runId: `land-repair-58393-${id}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
