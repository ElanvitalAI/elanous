import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './promise-kept-public-tree-import-before-land.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) {
  test(`landing import scene seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'public-landing-scene-'));
    try {
      const ctx = { seed, universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 120_000);
}
