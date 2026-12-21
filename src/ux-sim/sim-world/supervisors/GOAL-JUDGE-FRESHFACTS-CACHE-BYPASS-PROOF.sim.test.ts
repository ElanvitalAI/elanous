import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './GOAL-JUDGE-FRESHFACTS-CACHE-BYPASS-PROOF.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('C1 E1 U1 · cache generation, parallel batches and fresh signing reads', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-cost-'));
  roots.push(universeRoot);
  const scene = simWorldScenarios[0]!;
  expect(sceneRegisteredIn('supervisors', scene.id)).toBe(true);
  for (const engine of ['legacy', 'graph'] as const) {
    const result = await scene.run({ universeRoot, engine, seed: 1, world: 'supervisors', scenarioId: scene.id,
      recorder: { event(_: string, data: unknown) { console.info(data); } } } as unknown as Parameters<typeof scene.run>[0]);
    expect(result).toEqual({ ok: true });
  }
}, 60_000);
