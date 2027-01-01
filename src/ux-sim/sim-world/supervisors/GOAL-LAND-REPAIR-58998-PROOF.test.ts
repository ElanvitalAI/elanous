import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-58998-PROOF.js';

test('repair proof exercises placement and capacity through the real paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-58998-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);
