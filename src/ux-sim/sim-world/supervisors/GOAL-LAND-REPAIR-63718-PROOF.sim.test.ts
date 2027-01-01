import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63718-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('guest hours open and close at the device door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-clock-proof-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
