import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fail-struct-4ac7e14c3e1db9224873-637.js';
import type { SimWorldScenarioContext } from '../types.js';

test('FAIL-STRUCT-4AC7E14C3E1DB9224873-637 review-pending intake rows are named review-wait in both shapes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fail-struct-4ac7-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      seed: 1,
      scenarioId: 'FAIL-STRUCT-4AC7E14C3E1DB9224873-637',
      universeRoot,
      recorder: { event() {}, step() {} } as unknown as SimWorldScenarioContext['recorder'],
    } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
