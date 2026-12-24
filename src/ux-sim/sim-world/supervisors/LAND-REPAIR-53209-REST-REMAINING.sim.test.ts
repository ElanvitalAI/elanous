import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './LAND-REPAIR-53209-REST-REMAINING.js';

test('landing rejects stale and failing receipts and accepts the matching green receipt', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-53209-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
