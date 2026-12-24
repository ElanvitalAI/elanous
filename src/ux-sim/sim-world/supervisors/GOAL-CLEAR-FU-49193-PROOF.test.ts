import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-CLEAR-FU-49193-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('CLEAR-FU-49193 proof scene runs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clear-fu-49193-'));
  try {
    const ctx = { universeRoot, seed: 1, engine: 'test', scenarioId: 'GOAL-CLEAR-FU-49193-PROOF', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
