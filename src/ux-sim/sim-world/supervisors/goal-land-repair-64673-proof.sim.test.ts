import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64673-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the address call and current event rules work together', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-64673-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-64673-PROOF', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000); // source: #64673
