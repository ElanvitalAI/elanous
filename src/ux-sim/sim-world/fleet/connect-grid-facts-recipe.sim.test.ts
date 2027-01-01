import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './connect-grid-facts-recipe.js';
import type { SimWorldScenarioContext } from '../types.js';

test('named facts recipe runs through the fleet command', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-facts-scene-'));
  try {
    const recorder = { event() {} };
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
