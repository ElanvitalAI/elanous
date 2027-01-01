import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-64458-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('state changes and newer settings share the real rule door', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-64458-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
