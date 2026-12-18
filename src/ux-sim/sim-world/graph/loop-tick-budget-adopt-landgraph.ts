import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readTickProgress, tickLiveness } from '../../../kit/loop-tick-budget/index.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

async function walk(stateRoot: string, changed: number[], stop = false, budget?: number, unavailable = false) {
  let clock = 0;
  const measured: number[] = [];
  const prs: PrInfo[] = Array.from({ length: 12 }, (_, i) => ({
    number: i + 1, head: String(i + 1).padStart(40, changed.includes(i + 1) ? 'b' : 'a'),
    base: 'main', draft: false, state: 'OPEN', title: 'feat: change', author: 'fixture',
    files: [`src/item-${i}.ts`], headRef: `branch-${i}`,
  }));
  const deps: LandDeps = {
    now: () => new Date('2026-12-17T00:00:00Z'), clock: () => clock, stateRoot, mode: 'live', slots: 1,
    listPrs: async () => { if (unavailable) throw new Error('permission denied'); return prs; }, prNow: async n => prs.find(p => p.number === n) ?? null,
    incremental: { mainSha: () => 'c'.repeat(40), mainChangedFiles: () => new Set(), receiptFingerprint: () => 'none' },
    ...(budget === undefined ? {} : { decideBudgetSec: budget }),
    receipt: n => {
      measured.push(n);
      if (stop && measured.length === 2) process.exit(137);
      clock += 1000;
      return null;
    },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => { throw new Error('unexpected land'); }, post: () => {}, record: () => {},
  };
  const result = await tickLand(deps);
  assert.equal(result.error, unavailable ? 'gh-error: permission denied' : undefined);
  if (!unavailable && budget === undefined) assert.equal(result.budget?.decideLimitSec, 120);
  assert.equal(result.locked, false);
  return measured;
}

export async function interruptedWalk(root: string) {
  await walk(root, [3, 8, 11], true);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-TICK-BUDGET-ADOPT-LANDGRAPH',
  title: 'Land decisions checkpoint dirty PRs and resume after interruption',
  async run(ctx) {
    const root = ctx.universeRoot;
    const file = join(root, 'land-graph', 'tick-progress.json');
    assert.equal((await walk(root, [])).length, 12);
    const child = Bun.spawnSync([process.execPath, '-e',
      `import { interruptedWalk } from ${JSON.stringify(import.meta.path)}; await interruptedWalk(${JSON.stringify(root)})`]);
    assert.equal(child.exitCode, 137, child.stderr.toString());
    const cut = readTickProgress(file)!;
    assert.equal(cut.processed, 1);
    assert.equal(cut.dirty, 3);
    assert.equal(cut.cursor, '8');
    assert.equal(cut.endedAt, undefined);
    assert.equal(cut.heartbeatAt, '1970-01-01T00:00:01.000Z');
    assert.equal(tickLiveness(cut, 1001, { heartbeatStaleMs: 1000 }).alive, true);
    assert.equal(tickLiveness(cut, 2001, { heartbeatStaleMs: 1000 }).alive, false);
    const resumed = await walk(root, [3, 8, 11], false, 1);
    assert.deepEqual(resumed, [8]);
    assert.equal(readTickProgress(file)?.deferred, 1);
    assert.deepEqual(await walk(root, [3, 8, 11]), [11]);
    assert.deepEqual(await walk(root, [3, 8, 11]), []);
    assert.equal(readTickProgress(file)?.deferred, 0);
    const before = readTickProgress(file);
    assert.deepEqual(await walk(root, [], false, undefined, true), []);
    assert.deepEqual(readTickProgress(file), before);
    ctx.recorder.event('land.decide.resume', { dirty: cut.dirty, cursor: cut.cursor, resumed });
    return { ok: true };
  },
}];
