// DESK-LOAD-GUARD-LOCAL-ONLY · test universe, synthetic load and jobs only: the real desk pass and the real butler tick.
// S: 12-22 12:05 KST the installed desk refused 65 cheap checks, 34 pregates and 28 judge jobs with «HQ load guard» — HQ load was
//    48-60 on 18 cores and every one of those jobs runs on a remote body. Landing and judging stopped together.
// Q: at HQ load 60, does remote work launch, is a finished remote run still collected, does the waiting cell get signed — and is
//    work that runs on HQ itself still held?
import assert from 'node:assert/strict';
import { dispatchOnce, finish, submit } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { desk } from './GOAL-JUDGE-EVIDENCE-CAP-ZERO-DEADLOCK-PROOF.js';

const HOT = 60 / 18; // the measured HQ: load 60 on 18 cores
const id = 'GOAL-DESK-LOAD-GUARD-LOCAL-ONLY-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id, title: 'At HQ load 60 remote facts launch and the waiting cell is signed; HQ-local work stays held', async run(ctx) {
    try {
      const d = desk(ctx.universeRoot), { w, store, now, kinds } = d;
      const facts = new Map(w.facts); w.facts.clear();
      const wait = await w.tick({ merged: new Set(facts.keys()), enqueueFacts: () => {} });
      assert.equal(wait.signed.length, 0);
      d.tick(now, wait.notSigned);
      const local = submit(store, kinds, { kind: 'land-finisher', by: 'sim', params: { batch: 'hot' } }, now).job;
      const report = d.dispatch(false, HOT);
      assert.ok(report.launched.length >= d.start, JSON.stringify(report.waiting?.slice(0, 2)));
      assert.ok(report.launched.every(j => j.host === 'synthetic-test-run'));
      assert.equal(report.waiting?.find(j => j.key === local.key)?.why, 'HQ load guard');
      assert.equal(store.read(local.key)?.status, 'queued');
      for (const row of report.launched) {
        const job = store.read(row.key)!;
        finish(store, job.key, job.attempt, { rc: 0 }, now);
        const fact = facts.get(Number(job.params.pr));
        if (fact) w.facts.set(fact.pr, fact);
      }
      w.advance(60_000);
      assert.equal((await w.tick()).signed.length, 1);
      ctx.recorder.event('desk.hot-hq-remote', { launched: report.launched.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
  { id: id + '-COLLECT', title: 'A remote run whose collector died is polled again at HQ load 60; a lane offering HQ itself is held', async run(ctx) {
    try {
      const d = desk(ctx.universeRoot), { store, now, kinds } = d;
      const job = store.list()[0]!;
      store.write({ ...job, status: 'running', host: 'synthetic-test-run', startedAt: new Date(now).toISOString(),
        runner: { host: 'synthetic-hq', pid: 999_999 }, remoteRun: { id: 'remote-1' } } as typeof job);
      const polled: string[] = [];
      const run = (host: string) => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'synthetic-hq', alive: () => false, kill() {},
        room: lane => lane === 'test-run' ? [{ host, free: 10 }] : [], registryHosts: () => new Set([host]),
        loadPerCore: () => HOT, poll: j => { polled.push(j.key); return process.pid; }, launch: () => process.pid });
      const hq = run('synthetic-hq');
      assert.deepEqual(polled, [job.key]);
      assert.equal(hq.launched.length, 0);
      assert.ok(hq.waiting?.some(j => j.why === 'HQ load guard'));
      assert.ok(run('synthetic-test-run').launched.length > 0);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
];
