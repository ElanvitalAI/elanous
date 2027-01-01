// The receipts below are fixtures: this scene does not assert a live pregate result.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { LandWorld } from '../../land-graph-world.js';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/llm/brain-relay/brain-door.sim.test.ts';
const testName = 'B5 the pinned spot body completes one goal through the relay; relay down → the own brain completes it';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54652-PROOF',
  title: 'The merged brain door runs and landing requires a green receipt for the current head',
  async run(ctx) {
    let source: string;
    try { source = readFileSync(file, 'utf8'); }
    catch (error) { return simWorldFailure(String(error), 'Cannot read the merged brain-door test'); }
    if (/^(?:<{7}|={7}|>{7})(?:\s|$)/m.test(source)) return simWorldFailure(file, 'Merge conflict markers remain');

    const child = spawnSync(process.execPath, ['test', file, '--test-name-pattern', testName], {
      encoding: 'utf8', timeout: 120_000, env: sceneChildTestEnv() as NodeJS.ProcessEnv,
    });
    const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
    if (child.error || child.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure(output, `Named brain-door test did not pass: ${child.error?.message ?? `exit ${child.status}`}`);

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54652, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', receiptHead: undefined });
      await world.tick();
      if (world.lastClass(54652) !== 'no-receipt' || world.merges.size)
        return simWorldFailure('Missing receipt admitted the PR');
      pr.receiptHead = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      await world.tick();
      if (world.lastClass(54652) !== 'stale-head' || world.merges.size)
        return simWorldFailure('Stale receipt admitted the PR');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 1, fail: 1 };
      await world.tick();
      if (world.lastClass(54652) !== 'baseline-failing-focused' || world.merges.size)
        return simWorldFailure('Failing focused checks admitted the PR');
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      if (world.merges.get(54652) !== 1 || world.violations.length)
        return simWorldFailure(JSON.stringify(world.ledger()), 'Same-head green receipt did not land exactly once');
      ctx.recorder.event('land-repair-54652', { merges: world.merges.get(54652) });
    } finally { world.dispose(); }

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflict.add({ number: 54652 });
      await conflict.tick();
      if (conflict.lastClass(54652) !== 'merge-conflict' || conflict.merges.size)
        return simWorldFailure('A merge conflict did not prevent landing');
    } finally { conflict.dispose(); }
    return { ok: true };
  },
}];
