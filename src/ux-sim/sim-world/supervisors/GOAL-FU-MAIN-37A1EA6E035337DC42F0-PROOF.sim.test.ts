import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-37A1EA6E035337DC42F0-PROOF.js';

const scene = 'GOAL-FU-MAIN-37A1EA6E035337DC42F0-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/GOAL-FU-MAIN-37A1EA6E035337DC42F0-PROOF.json');

test('trigger recovery proof is registered and passes on both engines', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-37A1EA6E035337DC42F0-PROOF.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-proof-'));
  try {
    const events: { name: string; data: unknown }[] = [];
    const outcome = simWorldScenarios[0]!.run({
      world: 'supervisors', scenarioId: scene, seed: 1, engine: 'legacy', universeRoot: join(root, 'direct'),
      recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene, engine: 'legacy', seed: 1 }), event(name, data) { events.push({ name, data }); } },
      readProduct: () => { throw new Error('No product reads expected'); }, random: () => 0.5, device: () => { throw new Error('No devices expected'); },
    });
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toEqual({ ok: true });
    expect(events[0]?.name).toBe('recovery.test');
    expect(events[0]?.data).toMatchObject({ status: 0 });
    expect((events[0]?.data as { output: string }).output).toContain('3 pass');
    expect((events[0]?.data as { output: string }).output).toContain('0 fail');
    expect(events[1]).toEqual({ name: 'recovery.conductor', data: { checks: { first: true, failure: true, pinned: true, harvest: true }, views: 1 } });
    expect(events).toHaveLength(2);
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'fu-main-proof', expectFile, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('scenario rejects asynchronously when its universe cannot be created', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-proof-error-'));
  try {
    const blocked = join(root, 'not-a-directory');
    writeFileSync(blocked, '');
    const outcome = simWorldScenarios[0]!.run({
      world: 'supervisors', scenarioId: scene, seed: 1, engine: 'legacy', universeRoot: blocked,
      recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene, engine: 'legacy', seed: 1 }),
      readProduct: () => { throw new Error('No product reads expected'); }, random: () => 0.5, device: () => { throw new Error('No devices expected'); },
    });
    expect(outcome).toBeInstanceOf(Promise);
    await expect(outcome).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
