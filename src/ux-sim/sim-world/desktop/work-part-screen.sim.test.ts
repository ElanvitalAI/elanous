import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-part-screen.js';

test('WORK-PART-SCREEN: real screen script books once, rejects second visitor, lists one row', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'work-part-screen-'));
  try {
    for (const scenario of simWorldScenarios) {
      expect(await scenario.run({
        world: 'desktop',
        scenarioId: scenario.id,
        engine: 'legacy',
        seed: 1,
        universeRoot,
        random: () => 0,
        device: () => { throw new Error('no device'); },
        readProduct: () => '',
        recorder,
      })).toEqual({ ok: true });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
