import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './dsp-acts-on-real-hands.js';

test('a seat without a pane is recovered only by freeing the cell it holds', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-real-hands-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
