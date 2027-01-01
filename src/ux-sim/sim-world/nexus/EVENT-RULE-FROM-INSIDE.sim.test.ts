import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './EVENT-RULE-FROM-INSIDE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('what ends inside starts a rule without an address, and never by its own words', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'event-rule-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'EVENT-RULE-FROM-INSIDE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
