import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rule-runs-an-action.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`rules run chosen actions and ask again after the kind is raised (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-action-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-RUNS-AN-ACTION', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

for (const seed of [1, 2, 3]) { // not-policy: the contract requires these three simulation seeds
  test(`rules run chosen actions and ask again after the kind is raised (seed ${seed})`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'rule-action-scene-'));
    try {
      expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-RUNS-AN-ACTION', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 60_000); // wait-reason: the scene waits for real asynchronous rule and approval routes
}
