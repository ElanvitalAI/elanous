import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-LAUNCH-ONE-DOOR-PROOF.js';

test('supervisors/GOAL-SPOT-LAUNCH-ONE-DOOR-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-one-door-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({
      ok: true, decision: { id: 'fleet:12:00', extra: 2 }, launchDoor: 'guardian-spot-workers',
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
