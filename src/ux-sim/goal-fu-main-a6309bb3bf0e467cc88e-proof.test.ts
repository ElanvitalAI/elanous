import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-FU-MAIN-A6309BB3BF0E467CC88E-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from './sim-world/types.js';

const id = 'GOAL-FU-MAIN-A6309BB3BF0E467CC88E-PROOF';

test('scenario returns a promise of its outcome', async () => {
  const scene = simWorldScenarios[0]!;
  const ctx = { recorder: { event() {} } } as Parameters<typeof scene.run>[0];
  const outcome = scene.run(ctx);
  expect(outcome).toBeInstanceOf(Promise);
  expect(await outcome).toEqual({ ok: true });
});

test('scenario repeat and concurrent calls each return a promised outcome', async () => {
  const scene = simWorldScenarios[0]!;
  const events: string[] = [];
  const ctx = { recorder: { event(name: string) { events.push(name); } } } as Parameters<typeof scene.run>[0];
  const first = scene.run(ctx);
  const second = scene.run(ctx);
  expect(first).toBeInstanceOf(Promise);
  expect(second).toBeInstanceOf(Promise);
  expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: true }]);
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['proof-only.code-cell', 'proof-only.code-cell', 'proof-only.code-cell']);
});

test('scenario rejects when recording fails', async () => {
  const scene = simWorldScenarios[0]!;
  const ctx = { recorder: { event() { throw new Error('recording failed'); } } } as Parameters<typeof scene.run>[0];
  await expect(scene.run(ctx)).rejects.toThrow('recording failed');
});

test('scenario records the real proof-only boundary', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const scene = simWorldScenarios[0]!;
  const ctx = { recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as Parameters<typeof scene.run>[0];
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{
    name: 'proof-only.code-cell',
    data: {
      sceneOnly: { cell: 'CODE-1', owner: 'TC', reason: 'proof only: CODE-1 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.' },
      withProductLine: null,
    },
  }]);
});

test('proof-only boundary is registered and passes in both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-A6309BB3BF0E467CC88E-PROOF.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-A6309BB3BF0E467CC88E-PROOF.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-A6309BB3BF0E467CC88E-PROOF.json', 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'proof-only-boundary-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'proof-only-boundary', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('scenario satisfies SimWorldScenario async contract', async () => {
  const scenarios: readonly SimWorldScenario[] = simWorldScenarios;
  const scenario: SimWorldScenario = scenarios[0]!;
  expect(scenario.title).toBe('A scene alone does not finish a code cell; one product line does');
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  const pending: Promise<SimWorldScenarioOutcome> = scenario.run(ctx);
  expect(typeof pending.then).toBe('function');
  const outcome: SimWorldScenarioOutcome = await pending;
  expect(outcome).toEqual({ ok: true });
});
