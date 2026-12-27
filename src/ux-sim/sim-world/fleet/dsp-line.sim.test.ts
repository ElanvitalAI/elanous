import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './dsp-line.js';

for (const scenario of simWorldScenarios) {
  test(`fleet/${scenario.id}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-line-'));
    try {
      const ctx = { world: 'fleet', scenarioId: scenario.id, seed: 1, engine: 'graph', universeRoot,
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 120_000);
}
