import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64727-PROOF.js';

test('repair proof executes the actual receipt scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supply-repair-proof-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
