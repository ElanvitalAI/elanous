import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repairCellContract } from '../land-graph/repair-cell.js';
import { preflightBatchGoal } from './fleet-batch-preflight.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-land-repair-66743-proof.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { readFileSync } from 'node:fs';

const oldState = process.env.ELANOUS_STATE_DIR;
let state: string;
beforeAll(() => { state = mkdtempSync(join(tmpdir(), 'split-repair-')); process.env.ELANOUS_STATE_DIR = state; });
afterAll(() => { if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState; rmSync(state, { recursive: true, force: true }); });

test('split repair IDs pass launch while malformed IDs still require tests', () => {
  const error = (id: string) => preflightBatchGoal({ id, goal: 'Repair', files: ['src/example.ts'], contract: repairCellContract(id, 56098, 'pregate-red') }, process.cwd()).error;
  expect(error('LAND-REPAIR-56098')).toBe(null);
  expect(error('LAND-REPAIR-56098-2')).toBe(null);
  expect(error('LAND-REPAIR-56098-2-1')).toBe(null);
  expect(error('LAND-REPAIR-56098-NO')).toBe('goal lint (test-file): code goal declares no *.test.* file — the land train refuses it «no-focused-stage»; add the test file(s) to newFiles/files (code: src/example.ts)');
});

test('repair proof scene runs and is registered with its expectation', async () => {
  const scene = simWorldScenarios[0]!;
  expect(scene.id).toBe('GOAL-LAND-REPAIR-66743-PROOF');
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-land-repair-66743-proof.yaml', 'utf8')) as { scenarios: { id: string; module: string }[] };
  expect(pack.scenarios).toEqual([{ id: 'GOAL-LAND-REPAIR-66743-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-land-repair-66743-proof.ts' }]);
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-66743-proof.json', 'utf8'));
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-66743-PROOF'].expect).toBe('green');
  expect(await scene.run({ universeRoot: process.cwd(), recorder: { event() {} } } as never)).toEqual({ ok: true });
});

test('repair proof runs through both simulation engines', async () => {
  const result = await runSimWorlds({ stateRoot: join(state, 'sim'), runId: 'land-repair-66743', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-66743-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
  expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  expect(result.ok).toBe(true);
});
