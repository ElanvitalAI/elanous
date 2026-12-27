import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-54897-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisors/REBUILD-PR-54897-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-54897-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'REBUILD-PR-54897-PROOF', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5, device: () => { throw Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 900_000);
