import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { leaseHolder } from '../../../kit/homeostasis/lease.js';
import { shardPolicy } from '../../../kit/judge-queue/shards.js';
import { world } from '../supervisors/GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-SHARD-ELASTIC',
  title: 'Judge-Butler scales active decision shards with queued demand',
  async run(ctx) {
    const board = world(ctx.universeRoot, 21, 0);
    const waiting = Array.from({ length: 161 }, (_, i) => ({
      id: 'WAIT-' + i, status: 'yellow', evidence: '',
    }));
    const boundary = [...waiting.slice(0, 20), waiting[0]!];
    const before = await board.tick({}, boundary);
    const burst = await board.tick();
    const after = await board.tick({}, [...boundary, ...board.cells.values()]);
    const spike = await board.tick({}, waiting);
    const drained = await board.tick();
    const ticks = [before, burst, after, spike, drained];
    ctx.recorder.event('judge.resize', { reports: ticks.map(t => t.shards), writes: board.writes });

    // Duplicate yellow rows and the 21 already signed cells must not inflate demand.
    const expected = [[20, 1], [21, 2], [20, 1], [161, 8], [0, 1]] as const;
    for (const [i, [demand, k]] of expected.entries()) {
      const report = ticks[i]!.shards;
      if (report?.demand !== demand || report.k !== k || report.workers.length !== k)
        return simWorldFailure(`Tick ${i} expected demand ${demand} and ${k} shards, got ${JSON.stringify(report)}`);
    }
    if (!burst.shards?.workers.every(worker => worker.signed > 0) ||
        burst.signed.length !== 21 || board.writes.length !== 21 || new Set(board.writes).size !== 21)
      return simWorldFailure('Both shards must commit signatures, exactly once per eligible cell');
    // A real, signable backlog far beyond the configured cap, followed by a drain.
    const { kMax, perShard, ttlMin } = shardPolicy();
    const total = kMax * perShard * 2 + 1;
    const loaded = world(join(ctx.universeRoot, 'cap'), total, 0);
    const high = await loaded.tick();
    const low = await loaded.tick();
    for (const report of [high.shards, low.shards]) {
      if (!report || report.k > kMax || report.workers.length !== report.k)
        return simWorldFailure('Shard cap violated: ' + JSON.stringify(report));
    }
    if (high.shards?.demand !== total || high.shards.k !== kMax || low.shards?.demand !== 0 || low.shards.k !== 1 ||
        loaded.writes.length !== total || [...loaded.cells.keys()].some(id => loaded.writes.filter(write => write === id).length !== 1) ||
        [...loaded.cells.values()].some(cell => cell.status !== 'green'))
      return simWorldFailure('Burst or drain failed to finish every cell exactly once');

    // Suspend a worker after it acquired its real cell-hash lease. The stale
    // worker is resumed after takeover to exercise fencing as well as recovery.
    const stalled = world(join(ctx.universeRoot, 'handover'), 1, 0);
    const snapshot = [...stalled.cells.values()][0]!;
    const key = createHash('sha256').update(JSON.stringify(['0.4.22', snapshot.id])).digest('hex');
    const dir = join(stalled.memory.root, 'decision-leases', key.slice(0, 2));
    const holder = () => leaseHolder(dir, key, new Date(stalled.now()));
    let entered!: () => void, resume!: () => void;
    const inJudge = new Promise<void>(resolve => { entered = resolve; });
    const pause = new Promise<void>(resolve => { resume = resolve; });
    const old = stalled.tick({ readCell: id => id === snapshot.id ? snapshot : null,
      judgeCriterion: async input => { entered(); await pause; return stalled.judge(input); } });
    await inJudge;
    const original = holder();
    const busy = await stalled.tick();
    stalled.advance(ttlMin * 60_000);
    // Observe the replacement's actual grant before it is released.
    const observed: { lease: ReturnType<typeof holder> } = { lease: null };
    const replacement = await stalled.tick({ judgeCriterion: async input => {
      observed.lease = holder();
      return stalled.judge(input);
    } });
    const replacementLease = observed.lease;
    resume();
    const late = await old;
    const final = await stalled.tick();
    const reports = [high.shards, low.shards, busy.shards, replacement.shards, late.shards, final.shards];
    ctx.recorder.event('judge.cap-handover', { reports, original, replacementLease, writes: stalled.writes, signatures: stalled.memory.readState().signed });
    if (reports.some(report => !report || report.k > kMax || report.workers.length !== report.k) ||
        !original || !replacementLease || replacementLease.holder === original.holder || replacementLease.gen <= original.gen ||
        busy.shards?.workers.reduce((n, worker) => n + worker.busy, 0) !== 1 || busy.signed.length !== 0 ||
        replacement.signed.length !== 1 || replacement.signed[0] !== snapshot.id ||
        late.shards?.workers.reduce((n, worker) => n + worker.lost, 0) !== 1 ||
        stalled.cells.get(snapshot.id)?.status !== 'green' || !stalled.memory.readState().signed[snapshot.id] ||
        stalled.writes.length !== 1 || stalled.writes[0] !== snapshot.id || final.signed.length !== 0 || holder() !== null)
      return simWorldFailure('Lease handover or exactly-once signature failed: ' + JSON.stringify({ reports, original, replacementLease, writes: stalled.writes }));
    return { ok: true };
  },
}];
