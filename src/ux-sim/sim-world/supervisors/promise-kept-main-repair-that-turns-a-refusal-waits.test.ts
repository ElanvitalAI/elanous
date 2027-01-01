import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './promise-kept-main-repair-that-turns-a-refusal-waits.js';

for (const seed of [1, 2, 3]) test(`main repair scene seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-repair-scene-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: simWorldScenarios[0]!.id, seed, engine: 'legacy', universeRoot: root, recorder: { event: () => {} }, random: () => 0.5, device: () => { throw Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
