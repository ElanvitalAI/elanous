import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-LAND-REPAIR-63679-PROOF.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

test('office clone registration and reservation through both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63679-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63679', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63679-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('office proof returns the promised asynchronous scenario outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63679-async-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const outcome = simWorldScenarios[0]!.run(ctx);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
