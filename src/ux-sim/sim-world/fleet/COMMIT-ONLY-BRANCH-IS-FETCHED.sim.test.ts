import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COMMIT-ONLY-BRANCH-IS-FETCHED.js';

for (const seed of [1, 2]) test(`commit-only relay transfer seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'commit-only-scene-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'COMMIT-ONLY-BRANCH-IS-FETCHED', seed, engine: 'fleet', universeRoot,
      recorder: { event: () => {}, step: () => {} }, random: () => seed / 3, device: () => { throw Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
