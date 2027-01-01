import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as incident } from './tc-mail-452104.js';
import { simWorldScenarios as train } from './tc-mail-483281.js';
import { simWorldScenarios as birth } from './tc-mail-492274.js';
import { simWorldScenarios as land } from '../land/goal-post-land-core-58518-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of [incident[0]!, train[0]!, train[1]!, birth[0]!, land[0]!]) {
  test(`${scene.id} preserves both merged paths`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-repair-58518-'));
    try {
      const recorder = { event() {}, wrapSeams<T>(seams: T): T { return seams; } };
      const result = await scene.run({ universeRoot: root, recorder } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
}
