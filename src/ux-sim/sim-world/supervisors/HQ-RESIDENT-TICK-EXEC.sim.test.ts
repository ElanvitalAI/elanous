import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HQ-RESIDENT-TICK-EXEC.js';

test('supervisors/HQ-RESIDENT-TICK-EXEC', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'resident-launch-'));
  try {
    const recorder = { event: console.log };
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 130_000);
