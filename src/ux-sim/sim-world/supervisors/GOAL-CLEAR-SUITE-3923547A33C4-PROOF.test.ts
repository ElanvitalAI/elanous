import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CLEAR-SUITE-3923547A33C4-PROOF.js';

setDefaultTimeout(120_000);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test('GOAL-CLEAR-SUITE-3923547A33C4-PROOF · seeds 1–5 × legacy/graph green', async () => {
  const scene = simWorldScenarios[0]!;
  expect(scene.id).toBe('GOAL-CLEAR-SUITE-3923547A33C4-PROOF');
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-${scene.id}-`));
      dirs.push(universeRoot);
      const ctx = {
        world: 'supervisors',
        scenarioId: scene.id,
        seed,
        engine,
        universeRoot,
        recorder: { event: () => {} },
        random: () => 0.5,
        device: () => {
          throw new Error('no device');
        },
      } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${e}:${s}:ok`)));
});
