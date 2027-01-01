import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-recipe-sign-verify.js';

test('RTCU-RECIPE-SIGN-VERIFY keeps the replanner node tied to the scenario identity', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-recipe-sign-verify-'));
  try {
    const ctx = {
      world: 'ops',
      scenarioId: 'RTCU-RECIPE-SIGN-VERIFY-ALT',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
