import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FAILURE-CASES-GET-A-CAPTAIN.js';

for (const seed of [1, 2]) test(`repeated failures are repaired by a captain and its elans (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-captain-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'FAILURE-CASES-GET-A-CAPTAIN', seed, engine: 'legacy', universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
