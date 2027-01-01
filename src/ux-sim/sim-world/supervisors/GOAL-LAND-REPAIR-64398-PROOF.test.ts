import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64398-PROOF';
import type { SimWorldScenarioContext } from '../types';

test('mode switch keeps room conversation out of held work', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-64398-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 15000);
