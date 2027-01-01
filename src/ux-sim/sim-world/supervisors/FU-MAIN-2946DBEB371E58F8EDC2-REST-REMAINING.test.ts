import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { simWorldScenarios } from './FU-MAIN-2946DBEB371E58F8EDC2-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../types.js';

const id = 'FU-MAIN-2946DBEB371E58F8EDC2-REST-REMAINING';
test('maintenance routing scenario returns a promise of its real outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'maintenance-promise-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot: root, recorder: { event: (_name: string, value: unknown) => events.push(value) } } as unknown as SimWorldScenarioContext;
    const outcome = simWorldScenarios[0]!.run(ctx);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('registered maintenance routing scene runs through both engines', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.filter(s => s.id === id)).toHaveLength(1);
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'maintenance-route-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1,
      stateRoot: root, runId: 'maintenance-route', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => [s.scenario, s.actual, s.verdict])).toEqual([
      [id, 'pass', 'pass'], [id, 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
