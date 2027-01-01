import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64483-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('both condition formats through the shipped event rules API', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-64483-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
