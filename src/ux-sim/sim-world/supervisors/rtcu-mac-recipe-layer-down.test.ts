import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-RTCU-MAC-RECIPE-LAYER-DOWN-PROOF.js';

test.each([1, 2])('Mac recipe promotion through the real replay entry, seed %i', async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'mac-recipe-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed, engine: 'graph', recorder: { event() {} } } as never))
      .toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
