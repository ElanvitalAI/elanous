import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-66134-proof.js';

test('baseline evidence and main environment harvest survive together', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-66134-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'proof', recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
