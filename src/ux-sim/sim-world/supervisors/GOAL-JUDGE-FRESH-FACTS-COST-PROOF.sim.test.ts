import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { batchMeta } from '../../../kit/pr-facts/meta-batch.js';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './GOAL-JUDGE-FRESH-FACTS-COST-PROOF.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('C1 E1 U1 · cache generation, parallel batches and fresh signing reads', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-cost-'));
  roots.push(universeRoot);
  const scene = simWorldScenarios[0]!;
  expect(sceneRegisteredIn('supervisors', scene.id)).toBe(true);
  for (const engine of ['legacy', 'graph'] as const) {
    const result = await scene.run({ universeRoot, engine, seed: 1, world: 'supervisors', scenarioId: scene.id,
      recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0]);
    expect(result).toEqual({ ok: true });
  }
}, 60_000);

test('no work past the deadline and no partial file lists from GraphQL', async () => {
  const prs = [1, 2];
  let calls = 0;
  const run = async () => {
    calls++;
    return { p1: { number: 1, headRefOid: 'a'.repeat(40), title: '', body: '', headRefName: 'branch',
      files: { nodes: [{ path: 'first' }], pageInfo: { hasNextPage: true } } } };
  };
  expect((await batchMeta('', prs, {}, 2, 1, 0, run)).size).toBe(0);
  expect(calls).toBe(0);
  expect((await batchMeta('', prs, {}, 2, 1, 1000, run)).size).toBe(0);
  expect(calls).toBe(1);
});
