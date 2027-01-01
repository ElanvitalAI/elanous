import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FU-MAIN-E25CEC0E8B73C8576950-REST-REMAINING.js';

test('mail scene and condition answers run through the supervisor scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'mail-condition-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
