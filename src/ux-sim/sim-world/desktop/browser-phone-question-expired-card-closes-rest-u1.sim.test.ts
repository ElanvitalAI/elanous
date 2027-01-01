import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './browser-phone-question-expired-card-closes.js';

test('phone question closes on expiry or app end, including a racing tap', async () => {
  for (const scenario of simWorldScenarios) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'phone-question-'));
    try {
      const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
      const result = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot, random: () => 0,
        device: () => { throw new Error('Unexpected device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
});
