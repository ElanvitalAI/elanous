import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-LAND-REPAIR-62820-PROOF.js';

test('guest rules and pause survive together on real device lines', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62820-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
