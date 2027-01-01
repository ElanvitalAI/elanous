import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PROMISE-KEPT-PREGATE-RUNTIME-DRIFT-P0.js';

for (const seed of [1, 2, 3]) {
  test(`${simWorldScenarios[0]!.title} (seed ${seed})`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `pregate-promise-${seed}-`));
    const events: unknown[] = [];
    try {
      const ctx = { universeRoot, seed, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events).toHaveLength(1);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
