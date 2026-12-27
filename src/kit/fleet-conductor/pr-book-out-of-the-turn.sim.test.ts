import { afterEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { conductorTestDir } from './conductor-test-dir.js';
import { runPrBookProof } from '../../ux-sim/sim-world/fleet/fleet-pr-book-out-of-the-turn.js';
import { goal, world } from '../../ux-sim/sim-world/fleet/fleet-place-in-two-minutes.js';
import { nodeAutopsy, walkConductorGraph } from './graph-nodes.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('FLEET-PR-BOOK-OUT-OF-THE-TURN passes C1, C2, E1, E2, E3', async () => {
  const dir = conductorTestDir('pr-book-');
  dirs.push(dir);
  const res = await runPrBookProof(dir);
  expect(res).toEqual({ ok: true });
}, 60_000);

test('the shipped graph books PRs before routing a due cause, but skips a cause not due', async () => {
  const root = conductorTestDir('cause-route-');
  dirs.push(root);
  for (const [name, minutes, due] of [['early', 1, false], ['due', 420, true]] as const) {
    const g = { ...goal('G', 'autopsy', 'first'), files: undefined, summary: 'body stopped\nlast line' };
    const w = world(root, name, { goals: [g], batches: [], hosts: ['h1', 'h2'] });
    nodeAutopsy(w.d('initial'));
    expect(w.goals().G?.wait?.code).toBe('cause-unnamed');
    const run = await walkConductorGraph(w.d(name, minutes));
    expect(run.path).toContain('pr-book');
    expect(run.path.includes('autopsy')).toBe(due);
    if (due) expect(run.outcomes[run.path.indexOf('harvest')]).toBe('cause-due');
  }
}, 60_000);
