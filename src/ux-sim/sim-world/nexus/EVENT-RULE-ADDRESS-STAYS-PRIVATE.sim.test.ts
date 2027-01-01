import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './EVENT-RULE-ADDRESS-STAYS-PRIVATE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the address of a rule answers over the private network only and its value is in no log line', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'event-rule-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'EVENT-RULE-ADDRESS-STAYS-PRIVATE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
