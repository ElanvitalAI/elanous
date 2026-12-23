// DESK-COLLECT-IS-NOT-A-START · test universe, synthetic hosts and jobs only: the real desk store and the real desk pass.
// S: 12-23 04:05-05:05 KST a 32-core host with 295 GB free was refused 567 times with «launch tick budget» while it had room: the
//    runs already on it were asked for their results every pass, and each ask counted as one of the four starts a host gets.
// Q: does a host whose runs are being collected still take its full share of new work, and no more than that?
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-22T20:04:00Z'); // not-policy: fixture
const BIG = 'sim-big', FULL = 'sim-full';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DESK-COLLECT-IS-NOT-A-START-PROOF',
  title: 'Asking a host for the results of its runs does not use up its new starts',
  async run(ctx) {
    try {
      const kinds = loadJobKinds(), { newPerTick: per, laneCap } = kinds.desk.admission!;
      const world = (name: string, runs: Record<string, number>, live = 0) => {
        const store = fileDeskStore(join(ctx.universeRoot, name), () => now); let n = 0;
        const ask = () => { n++; return submit(store, kinds, { by: 'sim', kind: 'pr-facts',
          params: { pr: String(1000 + n), head: String(n).padStart(40, 'a'), old: 'false', policy: 'sim' } }, now + n).job; };
        const polled: string[] = [];
        for (const [host, count] of Object.entries(runs)) for (let i = 0; i < count; i++) {
          const job = ask(); // the first `live` runs still have a collector at work
          store.write({ ...job, status: 'running', host, startedAt: new Date(now).toISOString(), remoteRun: { id: `r-${n}` },
            runner: { host: 'sim-hq', pid: i < live ? process.pid : 999_999 } } as typeof job); // not-policy: a pid nobody has
        }
        for (let i = 0; i < 20; i++) ask(); // not-policy: fixture
        const pass = (room: Record<string, number>) => dispatchOnce(store, kinds, { nowMs: now + 1000, runnerHost: 'sim-hq', alive: pid => pid === process.pid, kill() {}, loadPerCore: () => 4,
          room: lane => lane === 'test-run' ? Object.entries(room).map(([host, free]) => ({ host, free })) : [], registryHosts: () => new Set(Object.keys(room)),
          poll: job => { polled.push(job.host!); return process.pid; }, launch: () => process.pid });
        return { pass, polled };
      };
      const count = (hosts: readonly (string | undefined)[], host: string) => hosts.filter(h => h === host).length;

      // C1 more runs to collect than starts allowed: all are collected, and the host still takes its full share of new work
      const big = world('big', { [BIG]: per + 1 });
      const first = big.pass({ [BIG]: 12 }); // not-policy: fixture
      ctx.recorder.event('desk.collect-and-start', { collected: count(big.polled, BIG), started: first.launched.length, share: per });
      assert.deepEqual([count(big.polled, BIG), first.launched.length], [per + 1, per]);
      assert.match(first.waiting?.[0]?.why ?? '', /launch tick budget/u); // the share itself still holds

      // E1 a host without room collects its results and starts nothing; its neighbour is not held back by that
      const two = world('two', { [FULL]: per + 1, [BIG]: 1 });
      const mixed = two.pass({ [FULL]: 0, [BIG]: 12 }); // not-policy: fixture
      ctx.recorder.event('desk.full-host', { collectedFull: count(two.polled, FULL), startedFull: count(mixed.launched.map(j => j.host), FULL), startedBig: count(mixed.launched.map(j => j.host), BIG) });
      assert.deepEqual([count(two.polled, FULL), count(mixed.launched.map(j => j.host), FULL), count(mixed.launched.map(j => j.host), BIG)], [per + 1, 0, per]);

      // E2 the lane's ceiling still bounds the collectors on HQ after a restart left every run without one
      const many = world('many', { [BIG]: laneCap + 3 }, laneCap - 2);
      many.pass({ [BIG]: 0 });
      ctx.recorder.event('desk.collector-ceiling', { collected: many.polled.length });
      assert.equal(many.polled.length, 2);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
