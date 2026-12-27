import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-edge-chat-back-to-message-e1-rest-e1.js';

test('FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1 runs the repaired desktop path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-57178-'));
  try {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    expect(await simWorldScenarios[0]!.run({
      world: 'desktop',
      scenarioId: simWorldScenarios[0]!.id,
      engine: 'legacy',
      seed: 1,
      universeRoot,
      random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder,
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
