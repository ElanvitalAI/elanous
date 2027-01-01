import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './FU-MAIN-89130149D7B5F1C853F2-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../types.js';

test('budget recovery scene is registered and runs through the collector', async () => {
  const root = mkdtempSync(join(tmpdir(), 'collect-budget-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-89130149D7B5F1C853F2-REST-REMAINING', engine: 'both', seed: 1, stateRoot: root, runId: 'budget-recovery', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['FU-MAIN-89130149D7B5F1C853F2-REST-REMAINING', 'green', 'pass'],
      ['FU-MAIN-89130149D7B5F1C853F2-REST-REMAINING', 'green', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('repair proof runs both engines through the collector', async () => {
  const root = mkdtempSync(join(tmpdir(), 'collect-budget-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63803-PROOF', engine: 'both', seed: 1, stateRoot: root, runId: 'repair-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-63803-PROOF', 'green', 'pass'],
      ['GOAL-LAND-REPAIR-63803-PROOF', 'green', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('collector scene returns its outcome asynchronously', async () => {
  const root = mkdtempSync(join(tmpdir(), 'collect-budget-async-'));
  try {
    const ctx = { universeRoot: root, engine: 'legacy', seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const outcome = simWorldScenarios[0]!.run(ctx);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
