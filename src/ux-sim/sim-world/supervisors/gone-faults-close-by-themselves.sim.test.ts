import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './gone-faults-close-by-themselves.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2]) {
  test(`gone faults round, seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'gone-faults-'));
    try {
      const ctx = { seed, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
