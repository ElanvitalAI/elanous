import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RULE-MORE-SETTINGS-ONE-PLACE.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`event rule extra settings stay in one validated place (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-more-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-MORE-SETTINGS-ONE-PLACE', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
