import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CELL, simWorldScenarios } from './pregate-light-tsc-misses-train-pretsc.js';

describe('supervisors/PREGATE-LIGHT-TSC-MISSES-TRAIN-PRETSC scene', () => {
  test('the scene runs the real light pregate and passes', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'pregate-tsc-scene-'));
    const events: unknown[] = [];
    try {
      const ctx = { universeRoot, recorder: { event: (_k: string, v: unknown) => { events.push(v); } } };
      const out = await simWorldScenarios[0]!.run(ctx as never);
      expect([simWorldScenarios[0]!.id, out.ok, events.length]).toEqual([CELL, true, 1]);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 60_000);
});
