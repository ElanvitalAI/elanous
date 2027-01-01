import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rule-from-one-sentence.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) {
  test(`rule sentence scene seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'rule-sentence-'));
    try {
      expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
