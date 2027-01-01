import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RULE-SAME-ORDER-NEW-STATE.js';
import type { SimWorldScenarioContext } from '../types.js';
// not-policy: the three requested deterministic scene seeds.
for (const seed of [1, 2, 3]) test(`same order new state seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rule-state-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'RULE-SAME-ORDER-NEW-STATE', engine: 'graph', seed } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
