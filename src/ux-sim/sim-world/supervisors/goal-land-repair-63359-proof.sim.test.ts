import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63359-PROOF.js';

test('confirmed work and quiet result announcements coexist', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'live-repair-63359-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
