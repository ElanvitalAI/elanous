import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './EVENT-RULE-YES-ON-PHONE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the question of a rule reaches the phone with its very step, and an event is never the yes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'event-rule-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'EVENT-RULE-YES-ON-PHONE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
