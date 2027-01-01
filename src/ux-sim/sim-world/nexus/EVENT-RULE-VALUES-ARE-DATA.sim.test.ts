import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './EVENT-RULE-VALUES-ARE-DATA.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a short value reaches the AI as information, and one that reads like an order changes nothing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'event-rule-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'EVENT-RULE-VALUES-ARE-DATA', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
