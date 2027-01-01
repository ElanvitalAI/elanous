import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RULE-ONLY-WHEN.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`rule conditions through the shipped API, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-when-scene-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-ONLY-WHEN', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

for (const seed of [1, 2, 3]) test(`RULE-ONLY-WHEN seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-only-when-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-ONLY-WHEN', engine: 'graph', seed } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
