import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-64862-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('both facts recipe paths run in the repaired scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'facts-repair-64862-'));
  try {
    const recorder = { event() {} };
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
