import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-POLICY-PR-INTENDED-REVERT-LOOP-PROOF.js';

for (const seed of [1, 2]) test(`own revert goes to the writer without a refresh (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'own-revert-'));
  try {
    const ctx = { universeRoot, seed, engine: 'graph', world: 'supervisors', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
