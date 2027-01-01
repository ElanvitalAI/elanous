import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LIVE-EYES-KOREAN-BENCH.js';

test('supervisor scene is registered and has a green expectation', () => {
  const id = 'LIVE-EYES-KOREAN-BENCH';
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const expected = JSON.parse(readFileSync(resolve(import.meta.dir, `../../worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(expected.entries[`supervisors/${id}`]?.expect).toBe('green');
});

for (const seed of [1, 2, 3]) { // not-policy: deterministic scene seeds
  test(`synthetic benchmark seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'live-bench-scene-'));
    try {
      const ctx = { seed, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
