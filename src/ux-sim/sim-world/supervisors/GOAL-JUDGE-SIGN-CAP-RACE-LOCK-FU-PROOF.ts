import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loadSelfAuthority } from '../../../kit/elan-organ/self-breach-act.js';
import { tickChecklist } from '../../../kit/judge-queue/checklist.js';
import { shardPolicy } from '../../../kit/judge-queue/shards.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';

const ceiling = loadSelfAuthority('tc', 'judge-sign')!.guards!.ceiling;

function lastSlot(root: string) {
  const w = world(root, 2, 0);
  const rows = [...w.cells.values()];
  w.memory.writeState({ ...w.memory.readState(), signTimes: Array<number>(ceiling - 1).fill(w.now()) });
  return { ...w, first: rows[0]!, second: rows[1]! };
}

export async function crash(root: string) {
  const w = world(root, 2, 0);
  const first = [...w.cells.values()][0]!;
  await w.tick({ sign() { process.kill(process.pid, 'SIGKILL'); } }, [first]);
}

// A separate process can complete a tick while the original synchronous writer pauses.
export async function reclaim(root: string) {
  const w = world(root, 2, 0);
  const mark = w.memory.readState().pendingSign!;
  const [first, second] = [...w.cells.values()];
  equal(mark.cell, first!.id);
  equal(first!.status, 'yellow');
  w.advance(mark.started + shardPolicy().ttlMin * 60_000 - w.now());
  const report = await w.tick({}, [second!]);
  deepStrictEqual(report.signed, [second!.id]);
  deepStrictEqual(w.writes, [second!.id]);
  return w.now();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-SIGN-CAP-RACE-LOCK-FU-PROOF',
  title: 'Overlapping judge ticks share the last sign and reclaim failed writes',
  async run(ctx) {
    const w = lastSlot(join(ctx.universeRoot, 'overlap'));
    await Promise.all([w.tick({}, [w.first]), w.tick({}, [w.second])]);
    equal(w.metrics().peak, 2);
    equal(w.writes.length, 1, 'Only one write may consume the last slot');
    equal(w.memory.readState().signTimes?.length, ceiling);
    ctx.recorder.event('judge.overlap', { writes: w.writes });

    const pausedRoot = join(ctx.universeRoot, 'resume');
    const paused = lastSlot(pausedRoot);
    let reclaimed = false;
    const old = await paused.tick({
      sign(...args) {
        const other = spawnSync(process.execPath, ['-e',
          `import { reclaim } from ${JSON.stringify(import.meta.path)}; console.log(await reclaim(process.argv[1]));`, pausedRoot],
          { encoding: 'utf8', timeout: 15_000 });
        equal(other.status, 0, other.stderr || String(other.error));
        paused.advance(Number(other.stdout.trim()) - paused.now());
        reclaimed = true;
        const version = paused.memory.readState().version!;
        const adapter = tickChecklist(version, () => ({ version, released: '', dev: version, history: [], items: [] }),
          (_version, id) => { paused.writes.push(id); throw new Error('Unexpected stale write'); });
        adapter.sign(...args);
      },
    }, [paused.first]);
    ok(reclaimed, 'The second tick must sign before the old writer resumes');
    deepStrictEqual(paused.writes, [], 'The expired writer reached the checklist write');
    deepStrictEqual(old.signed, []);
    equal(old.signRefused[0]?.why, 'Sign reservation expired or reclaimed');
    equal(paused.memory.readState().signTimes?.length, ceiling);
    equal(paused.memory.readState().pendingSign, undefined);
    ctx.recorder.event('judge.resume', { winner: paused.second.id, staleWrites: paused.writes.length });

    const refused = lastSlot(join(ctx.universeRoot, 'refusal'));
    const report = await refused.tick({ sign() { throw new Error('Synthetic refusal'); } }, [refused.first]);
    equal(report.signRefused.length, 1);
    equal(refused.memory.readState().pendingSign, undefined);
    equal((await refused.tick({}, [refused.second])).signed.length, 1);

    const root = join(ctx.universeRoot, 'crash');
    const restart = lastSlot(root);
    const child = spawnSync(process.execPath, ['-e',
      `import { crash } from ${JSON.stringify(import.meta.path)}; await crash(process.argv[1]);`, root],
      { encoding: 'utf8', timeout: 15_000 });
    equal(child.signal, 'SIGKILL', child.stderr || String(child.error));
    const mark = restart.memory.readState().pendingSign;
    ok(mark && mark.cell === restart.first.id);
    restart.advance(mark.started - restart.now());
    equal((await restart.tick({}, [restart.second])).signed.length, 0);
    restart.advance(shardPolicy().ttlMin * 60_000);
    equal((await restart.tick({}, [restart.second])).signed.length, 1);
    equal(restart.memory.readState().pendingSign, undefined);
    equal(restart.memory.readState().signTimes?.length, ceiling);
    ctx.recorder.event('judge.reclaimed', { refused: refused.writes, expired: restart.writes });
    return { ok: true };
  },
}];
