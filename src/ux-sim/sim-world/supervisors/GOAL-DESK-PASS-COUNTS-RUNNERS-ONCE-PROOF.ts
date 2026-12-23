// DESK-PASS-COUNTS-RUNNERS-ONCE · synthetic hosts and jobs only: the real desk store and the real desk pass, with its reads counted.
// S: 12-23 11:31-12:21 KST nearly every desk pass was killed at 120 s. Before each finished run it collected, the pass read every open job
//    file and looked up every live runner again: about 1.3 s for one run, with 40 or more waiting. Collecting comes before starting, so
//    almost no new check started, and the results that piled up made the next pass slower still.
// Q: does the work of a pass stop growing with every run it collects, and does the ceiling on collectors still hold?
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-23T03:20:00Z'); // not-policy: fixture
const HOST = 'sim-far', BORN = 'Wed Dec 23 12:00:00 2026';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DESK-PASS-COUNTS-RUNNERS-ONCE-PROOF', title: 'A desk pass reads who has a live runner once, however many finished runs it collects',
  async run(ctx) {
    try {
      const kinds = loadJobKinds(), { laneCap } = kinds.desk.admission!;
      /** `live` runs still have their collector, `reused` ones ended and another process has the pid now, `ended` ones wait to be collected. */
      const pass = (name: string, { live = 0, reused = 0, ended = 0 }) => {
        const real = fileDeskStore(join(ctx.universeRoot, name), () => now); let reads = 0, lookups = 0;
        const store = { ...real, open: () => { reads++; return real.open(); } };
        for (let i = 0; i < live + reused + ended + 1; i++) {
          const { job } = submit(store, kinds, { by: 'sim', kind: 'pr-facts', params: { pr: String(1000 + i), head: String(i).padStart(40, 'a'), old: 'false', policy: 'sim' } }, now + i);
          if (i < live + reused + ended) store.write({ ...job, status: 'running', host: HOST, startedAt: new Date(now).toISOString(), remoteRun: { id: `r-${i}` },
            runner: { host: 'sim-hq', pid: i < live + reused ? process.pid : 999_999, born: i < live ? BORN : 'earlier' } } as typeof job); // not-policy: a pid nobody has
        }
        reads = 0; let collected = 0;
        const report = dispatchOnce(store, kinds, { nowMs: now + 1000, runnerHost: 'sim-hq', alive: pid => pid === process.pid, kill() {}, loadPerCore: () => 4,
          processBorn: () => { lookups++; return BORN; }, room: lane => lane === 'test-run' ? [{ host: HOST, free: 99 }] : [], registryHosts: () => new Set([HOST]), // not-policy: fixture
          poll: () => { collected++; return process.pid; }, launch: () => process.pid });
        return { reads, lookups, collected, started: report.launched.length };
      };

      // C1 one run to collect, then many: the job files are read the same number of times, and each run adds a look-up or two, not one per live runner
      const few = pass('few', { live: 4, ended: 1 }), many = pass('many', { live: 4, ended: 20 });
      ctx.recorder.event('desk.reads', { few, many });
      assert.deepEqual([few.collected, many.collected, few.started, many.started], [1, 20, 1, 1]);
      assert.equal(many.reads, few.reads);
      assert.ok(many.lookups - few.lookups <= 2 * 19, `look-ups ${few.lookups} -> ${many.lookups}`); // not-policy: two for each of the 19 more

      // E1 the collectors this pass starts count toward the ceiling: it stops there, not one run later
      const full = pass('full', { live: laneCap - 3, ended: 8 });
      // E2 an ended run whose pid another process has now is not a live runner: it takes no place, and it is collected too
      const old = pass('old', { live: laneCap - 6, reused: 4, ended: 1 });
      ctx.recorder.event('desk.ceiling', { laneCap, full: full.collected, old: old.collected });
      assert.deepEqual([full.collected, old.collected], [3, 5]);

      // E3 200 finished runs wait and each takes 1.3 s to ask, as measured: asking stops at its share, the new check starts in the same pass,
      //    and the next pass goes on with runs nobody asked yet
      //    E4 the same when every ask fails, with no pid or with an error: a failed ask spends time too and gives up its turn
      for (const [name, answer] of [['pile', () => 999_999], ['pile-no-pid', () => null], ['pile-error', () => { throw new Error('refused'); }]] as const) { // not-policy: a pid nobody has
      const pile = fileDeskStore(join(ctx.universeRoot, name), () => now), share = kinds.desk.collectSecMax!, perPass = Math.ceil(share / 1.3); // not-policy: the measured cost of one ask
      for (let i = 0; i < 200; i++) { // not-policy: the pile
        const { job } = submit(pile, kinds, { by: 'sim', kind: 'pr-facts', params: { pr: String(1000 + i), head: String(i).padStart(40, 'a'), old: 'false', policy: 'sim' } }, now + i);
        pile.write({ ...job, status: 'running', host: HOST, startedAt: new Date(now - 60_000).toISOString(), remoteRun: { id: `r-${i}` }, runner: { host: 'sim-hq', pid: 999_999 } } as typeof job);
      }
      submit(pile, kinds, { by: 'sim', kind: 'cheap-check', params: { pr: '9', head: 'b'.repeat(40), main: 'c'.repeat(40) } }, now); // a check of another lane, as the train asks for
      let clock = now; const rounds: string[][] = [], begun: number[] = [], seconds: number[] = [], waiting: string[] = [];
      for (let round = 1; round <= 2; round++) {
        const at = clock, seen: string[] = [];
        const report = dispatchOnce(pile, kinds, { nowMs: clock, clockMs: () => clock, runnerHost: 'sim-hq', alive: () => false, kill() {}, loadPerCore: () => 4,
          room: lane => lane === 'cheap-check' ? [{ host: 'sim-near', free: 4 }] : [], registryHosts: () => new Set([HOST, 'sim-near']), // not-policy: fixture
          poll: job => { clock += 1300; seen.push(job.key); return answer(); }, launch: () => process.pid });
        rounds.push(seen); begun.push(report.launched.length); waiting.push(...(report.waiting ?? []).map(w => w.why)); seconds.push((clock - at) / 1000); clock += 60_000;
      }
      const again = rounds[1]!.filter(k => rounds[0]!.includes(k)).length;
      ctx.recorder.event('desk.pile', { name, share, perPass, asked: rounds.map(r => r.length), begun, seconds, again, waiting });
      assert.deepEqual([rounds.map(r => r.length), begun[0], again], [[perPass, perPass], 1, 0]);
      }
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
