import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-LAND-REPAIR-57380-PROOF';
const repaired = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const stale = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

async function checkLanding(seed: number) {
  const world = new LandWorld(seed);
  try {
    const pr = world.add({ number: 57380, head: repaired, receiptHead: stale, focused: { pass: 3, fail: 0 }, files: ['src/example.ts'] });
    await world.tick();
    expect(pr.state).toBe('OPEN');
    expect(world.lastClass(57380)).toBe('stale-head');
    expect(world.merges.size).toBe(0);
    pr.receiptHead = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    world.hooks.noticeThrowsOnce = true;
    await Promise.all([world.tick(), world.tick()]);
    await world.tick();
    await world.tick();
    expect(pr.state).toBe('MERGED');
    expect(world.merges.get(57380)).toBe(1);
    expect(world.posts.filter(post => post.body.includes('후통보')).length).toBe(1);
    expect(world.violations).toEqual([]);
  } finally {
    world.dispose();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Repaired head lands once after a same-head receipt',
  async run(ctx) {
    await checkLanding(ctx.seed);
    return { ok: true };
  },
}];

test('GOAL-LAND-REPAIR-57380-PROOF lands the repaired head once on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-57380-'));
  try {
    writeFileSync(join(root, 'sim-world-supervisors.yaml'), `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${id}\n    module: src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-57380-PROOF.sim.test.ts\n`);
    const expectFile = join(root, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: { [`supervisors/${id}`]: { expect: 'green', greenSince: '57380-proof', reason: 'Repaired head lands once' } } }));
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: id, seed: 1, engine: 'both', expectFile, expectBaseFile: null, runDir: join(root, 'run') });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('stale receipt stays open before a same-head receipt lands exactly once', async () => {
  await checkLanding(1);
});
