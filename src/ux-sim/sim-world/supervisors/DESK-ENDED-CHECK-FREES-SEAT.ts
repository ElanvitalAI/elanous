import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type Job } from '../../../kit/gate-desk/index.js';
import { runStates } from '../../../kit/gate-desk/detached.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-ENDED-CHECK-FREES-SEAT',
  title: 'A check its server calls ended frees its seat in the same pass without waiting for the result',
  async run(ctx) {
    const result = await runSimWorlds({
      worldId: 'gate-host',
      only: 'DESK-REFILLS-AFTER-COLLECT',
      seed: ctx.seed,
      engine: ctx.engine,
      stateRoot: ctx.universeRoot,
      runId: 'desk-ended-check-frees-seat',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const row = result.scenarios[0];
    ctx.recorder.event('desk-ended-check-frees-seat', {
      ok: result.ok,
      verdict: row?.verdict ?? null,
      diff: row?.diffFirstLine ?? null,
    });
    const kinds = loadJobKinds(), now = Date.parse('2026-12-23T08:23:14Z');
    const slots = kinds.kinds.get('pregate-light')!.slots;
    const check = (label: string, expected: unknown, observed: unknown): string | null =>
      JSON.stringify(expected) === JSON.stringify(observed) ? null : `${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
    const exercise = (name: string, ended: number, running: number, waiting: number, mode: 'receipt' | 'running' | 'unknown' | 'no-answer' | 'failure') => {
      const root = join(ctx.universeRoot, `sc978-${name}`), store = fileDeskStore(join(root, 'desk'), () => now);
      const add = (n: number) => submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(n), head: String(n).padStart(40, '0') } }, now).job;
      const active: Job[] = [];
      for (let i = 0; i < ended + running; i++) {
        const job = add(i + 1), id = String(i + 1).padStart(32, '0');
        const started = { ...job, status: 'running' as const, host: 'body', startedAt: new Date(now).toISOString(), remoteRun: { id } as Job['remoteRun'] };
        store.write(started); active.push(started);
      }
      const queued = Array.from({ length: waiting }, (_, i) => add(100 + i));
      const bin = join(root, 'bin'), runs = join(root, 'runs'); mkdirSync(bin, { recursive: true }); mkdirSync(runs, { recursive: true });
      for (const job of active.slice(0, ended)) { const dir = join(runs, job.remoteRun!.id); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'receipt'), '0 1\n'); }
      writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$#" -gt 2 ]; do shift; done\n${mode === 'no-answer' ? 'exit 255' : `ELANOUS_GATE_RUNS_DIR='${runs}' exec sh -c "$2"`}\n`); chmodSync(join(bin, 'ssh'), 0o755);
      let clock = now, asks = 0; const polled: string[] = [], launched: string[] = [];
      const deps = { nowMs: now, clockMs: () => clock, passStartedMs: now, runnerHost: 'sim-hq', alive: () => false, kill: () => {}, loadPerCore: () => 0,
        room: () => [{ host: 'body', free: (ended + running) * slots, slotCap: (ended + running) * slots }], pause: (ms: number) => { clock += ms; },
        runStates: (jobs: readonly Job[]) => {
          asks++;
          if (mode === 'failure') throw Error('server unreachable');
          if (mode === 'running') return new Map(jobs.map(j => [j.key, 'running' as const]));
          const answers = runStates(new Map([['body', jobs.map(j => j.remoteRun!.id)]]), 2, { ...process.env, PATH: `${bin}:${process.env.PATH}` });
          return new Map(jobs.flatMap(j => { const state = answers.get(j.remoteRun!.id) ?? (mode === 'receipt' && active.slice(ended).some(a => a.key === j.key) ? 'running' : undefined); return state ? [[j.key, state] as const] : []; }));
        },
        poll: (job: Job) => { polled.push(job.key); return null; }, launch: (job: Job) => { launched.push(job.key); return 70001 + launched.length; } };
      const report = dispatchOnce(store, kinds, deps);
      const first = { launches: report.launched.length, launchedQueued: launched.every(k => queued.some(j => j.key === k)), active: active.map(j => store.read(j.key)?.status), waited: (clock - now) / 1000, asks, polled: [...polled] };
      if (mode === 'receipt') dispatchOnce(store, kinds, deps);
      return { first, retried: active.slice(0, ended).every(j => polled.filter(k => k === j.key).length >= 2), queued: queued.map(j => store.read(j.key)?.status) };
    };
    const c = exercise('c1', 1, 0, 1, 'receipt');
    let error = check('C1 ended seat starts waiting check in same pass', [1, true, 'running'], [c.first.launches, c.first.launchedQueued, c.first.active[0]]);
    if (error) return { ok: false, diff: error };
    for (const mode of ['running', 'unknown', 'no-answer', 'failure'] as const) {
      const e = exercise(`e1-${mode}`, 0, 1, 1, mode);
      error = check(`E1 ${mode} keeps its seat and waiting check`, [0, 'running', 'queued'], [e.first.launches, e.first.active[0], e.queued[0]]);
      if (error) return { ok: false, diff: error };
    }
    for (const [ended, running, waiting] of [[1, 0, 1], [2, 0, 1], [2, 0, 2], [2, 0, 3], [2, 1, 3]] as const) {
      const u = exercise(`u1-${ended}-${running}-${waiting}`, ended, running, waiting, 'receipt');
      error = check(`U1 receipt ${ended} ended ${running} running ${waiting} waiting`,
        [Math.min(ended, waiting), true, Array(ended + running).fill('running'), 0, 1, true],
        [u.first.launches, u.first.launchedQueued, u.first.active, u.first.waited, u.first.asks, u.retried]);
      if (error) return { ok: false, diff: error };
    }
    return result.ok && result.scenarios.length === 1 && row?.verdict === 'pass'
      ? { ok: true }
      : { ok: false, diff: `Existing scene expected pass, observed ${row?.diffFirstLine ?? row?.verdict ?? 'no result'}` };
  },
}];
