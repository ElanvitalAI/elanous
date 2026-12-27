import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-58707-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('landing repair retains the pulse scenes and admits a reviewed head', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-58707-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 150_000);
