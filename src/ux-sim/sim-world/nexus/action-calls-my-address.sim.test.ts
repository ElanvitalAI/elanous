import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './direct-action-calls-address.js';

test('the address action scene proves approval, exact values, and rejected destinations', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'address-action-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'ACTION-CALLS-MY-ADDRESS', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);

test('both address action doors pass the repair proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63847-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63847', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63847-PROOF', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['graph', 'pass', 'pass']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #63847 — the vault scene includes the ten-second timeout
