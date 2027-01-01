import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-65892-proof.js';

test('landing repair scene drives the shipped mission reader', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-65892-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
