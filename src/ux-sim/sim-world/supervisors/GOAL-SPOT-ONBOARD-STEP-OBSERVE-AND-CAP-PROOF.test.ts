import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SPOT-ONBOARD-STEP-OBSERVE-AND-CAP-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('SPOT-ONBOARD-STEP-OBSERVE-AND-CAP entry-point proof', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-onboard-proof-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
