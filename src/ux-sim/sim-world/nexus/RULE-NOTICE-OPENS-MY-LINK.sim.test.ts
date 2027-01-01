import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RULE-NOTICE-OPENS-MY-LINK.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`a pressed rule notice opens only the owner's link once (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-open-scene-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-NOTICE-OPENS-MY-LINK', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
for (const seed of [1, 2, 3]) test(`rule notice opens its fixed link, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-open-scene-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-NOTICE-OPENS-MY-LINK', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
