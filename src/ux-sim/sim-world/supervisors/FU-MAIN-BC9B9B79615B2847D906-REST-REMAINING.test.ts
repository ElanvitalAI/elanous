import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './FU-MAIN-BC9B9B79615B2847D906-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../types.js';

test('recovery measurement returns the promise required by the scenario contract', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  const outcome = simWorldScenarios[0]!.run(ctx);
  expect(outcome).toBeInstanceOf(Promise);
  expect(await outcome).toEqual({ ok: true });
  expect(events).toEqual([{ recovery: 'src/example.test.ts', repeat: 'src/example.test.ts', existingPr: undefined, requiredPr: undefined, outside: undefined }]);
});

test('repair proof scene runs through both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-63857-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63857-PROOF',
      engine: 'both', seed: 1, stateRoot: root, runId: 'repair-63857-proof',
      expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-63857-PROOF', 'green', 'pass'],
      ['GOAL-LAND-REPAIR-63857-PROOF', 'green', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovery measurement scene is discovered and passes through both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-repair-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-BC9B9B79615B2847D906-REST-REMAINING',
      engine: 'both', seed: 1, stateRoot: root, runId: 'main-repair-scene',
      expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['FU-MAIN-BC9B9B79615B2847D906-REST-REMAINING', 'green', 'pass'],
      ['FU-MAIN-BC9B9B79615B2847D906-REST-REMAINING', 'green', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
