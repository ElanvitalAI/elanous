import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-dynamic-app-permissions.js';

test('issuer, posix and outside fixtures stay below 200 characters with a long universeRoot', async () => {
  const base = mkdtempSync(join(tmpdir(), 'da-'));
  try {
    // 출처: 내부 문서 `WINDOWS-NATIVE` §6.5 · r3 §2 reserves room below MAX_PATH for nested files.
    const fixtureLimit = 200;
    const universeRoot = join(base, 'u'.repeat(Math.max(1, fixtureLimit - base.length)));
    mkdirSync(universeRoot);
    const lengths: number[] = [];
    const recorder = {
      event(kind: string, data: { length: number }) {
        if (kind === 'issuer.fixture') lengths.push(data.length);
      },
    } as unknown as SimWorldScenarioContext['recorder'];
    for (const scenario of simWorldScenarios) {
      await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
        random: () => 0, device: () => { throw new Error('no device'); },
        readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
        recorder });
    }
    expect(lengths).toHaveLength(4);
    expect(Math.max(...lengths)).toBeLessThan(fixtureLimit);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
