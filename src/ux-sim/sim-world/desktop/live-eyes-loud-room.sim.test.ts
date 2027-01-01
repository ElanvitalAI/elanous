import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './live-eyes-loud-room';
import type { SimWorldScenarioContext } from '../types';

for (const seed of [1, 2, 3]) {
  test(`loud-room scene exercises the real card with seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'loud-room-scene-'));
    try {
      const outcome = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
      expect(outcome).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 15000);
}
