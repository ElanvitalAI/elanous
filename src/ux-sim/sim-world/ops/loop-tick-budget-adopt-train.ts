import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { readTickProgress, tickLiveness } from '../../../kit/loop-tick-budget/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const epoch = Date.parse('2026-12-17T01:00:00Z');

function snapshot(stateRoot: string, changed: boolean) {
  const openPrs = Array.from({ length: 40 }, (_, i) => {
    const number = i + 1;
    const revision = changed && [11, 22, 33].includes(number) ? 100 + number : number;
    return { number, headRefOid: revision.toString(16).padStart(40, '0'), files: [] };
  });
  const prHeads = Object.fromEntries(openPrs.map(p => [String(p.number), p.headRefOid]));
  return { prs: [], repo: stateRoot, openPrs, gitSnapshot: { mainSha: 'a'.repeat(40), prHeads } };
}

// A real process exit inside git prevents both the per-item return and tick cleanup.
export async function exercise(stateRoot: string, changed: boolean, cost: number, interrupt = false) {
  const reads: number[] = [];
  const facts: string[] = [];
  let clock = epoch;
  const deps = liveDeps(stateRoot, undefined, { snapshot: () => snapshot(stateRoot, changed), now: () => clock, git: (_, args) => {
    if (args[0] !== 'diff') return { status: 1, out: '' };
    const revision = parseInt(args.at(-1)!.split('...')[1]!, 16);
    reads.push(revision);
    if (interrupt && revision === 122) process.exit(137);
    clock += cost;
    return { status: 0, out: 'src/file-' + revision + '.ts\n' };
  } });
  await deps.listPrs();
  const result = await deps.overlap!(epoch, line => facts.push(line));
  return { reads, facts, nodes: result?.map.nodes.filter(n => n.pr) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-TICK-BUDGET-ADOPT-TRAIN',
  title: 'Train manager checkpoints dirty work and resumes after termination',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const file = join(root, 'loop-agents/train-manager/tick-progress.json');
      assert.equal((await exercise(root, false, 0)).nodes?.length, 40);
      const child = join(root, 'interrupt.ts');
      writeFileSync(child, `import { exercise } from ${JSON.stringify(import.meta.path)};
        await exercise(${JSON.stringify(root)}, true, 1000, true);`);
      const run = Bun.spawnSync([process.execPath, child]);
      assert.equal(run.exitCode, 137, run.stderr.toString());
      const saved = readTickProgress(file)!;
      assert.deepEqual([saved.dirty, saved.processed, saved.cursor, saved.heartbeatAt, saved.endedAt],
        [3, 1, '22', '2026-12-17T01:00:01.000Z', undefined]);
      assert.equal(tickLiveness(saved, epoch + 302000, { heartbeatStaleMs: 300000 }).alive, false);
      ctx.recorder.event('interrupted', { dirty: saved.dirty, completed: saved.processed, cursor: saved.cursor });

      const limited = await exercise(root, true, 120000);
      assert.deepEqual(limited.reads, [122]);
      assert.equal(limited.nodes, undefined);
      assert.equal(readTickProgress(file)?.deferred, 1);
      const resumed = await exercise(root, true, 0);
      assert.deepEqual(resumed.reads, [133]);
      assert.equal(resumed.nodes?.length, 40);
      assert.deepEqual(resumed.nodes?.filter(n => [1, 11, 22, 33].includes(n.pr!)).map(n => n.files[0]),
        ['src/file-1.ts', 'src/file-111.ts', 'src/file-122.ts', 'src/file-133.ts']);
      assert.deepEqual((await exercise(root, true, 0)).reads, []);
      ctx.recorder.event('resumed', { budgeted: limited.reads, remaining: resumed.reads });

      const before = readFileSync(file, 'utf8');
      const lines: string[] = [];
      for (const openPrs of [[], [{ number: 0, headRefOid: '', files: [] }]]) {
        const deps = liveDeps(root, undefined, { snapshot: () => ({ ...snapshot(root, true), openPrs }) });
        await deps.listPrs();
        assert.equal(await deps.overlap!(epoch, line => lines.push(line)), null);
      }
      const denied = liveDeps(root, undefined, { snapshot: () => { throw new Error('permission denied'); } });
      assert.equal(await denied.listPrs(), null);
      assert.equal(await denied.overlap!(epoch, line => lines.push(line)), null);
      assert.deepEqual(lines, ['Train overlap skipped: empty PR snapshot', 'Train overlap refused: missing or duplicate PR identity',
        'Train overlap refused: PR snapshot unavailable']);
      assert.equal(readFileSync(file, 'utf8'), before);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
