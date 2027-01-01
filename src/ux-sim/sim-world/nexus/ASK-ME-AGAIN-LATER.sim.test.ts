import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './ASK-ME-AGAIN-LATER.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`ASK-ME-AGAIN-LATER seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ask-later-'));
  try {
    const ctx = { universeRoot, world: 'nexus', scenarioId: 'ASK-ME-AGAIN-LATER', engine: 'graph', seed,
      recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

import { runSimWorlds } from '../kernel.js';

test('snoozed questions return once and respect expiry for seeds 1–3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'later-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'nexus', only: 'ASK-ME-AGAIN-LATER', stateRoot: root, runId: `later-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
