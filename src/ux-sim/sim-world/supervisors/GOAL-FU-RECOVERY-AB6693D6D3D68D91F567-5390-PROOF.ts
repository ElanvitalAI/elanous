import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { FlowRow } from '../../../kit/flow-step/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AB6693D6D3D68D91F567-5390-PROOF',
  title: 'A dispatch queue change stays visible without opening a repair',
  async run(ctx) {
    const start = Date.parse('2026-12-28T01:00:00Z');
    const store = liveDeskStore(ctx.universeRoot);
    const kinds = loadJobKinds();
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const main = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '5390', head, merged: 'true', on_main: main } }, start).job;
    let remoteCalls = 0;
    const refuseRemote = () => { remoteCalls++; throw new Error('unexpected remote execution'); };
    let recoveryStatus: string | undefined;
    const report = dispatchOnce(store, kinds, {
      nowMs: start, runnerHost: 'hq', alive: () => true, kill: () => {},
      room: () => [{ host: 'vm1', free: 1, tags: [] }], registryHosts: () => new Set(['vm1']),
      launch: running => {
        const prior = { ...running, mainMeasurements: [{ host: 'vm1', head, measuredOn: main, tests: ['synthetic.test.ts'], scenes: [], verdict: 'green', results: [{ name: 'synthetic.test.ts', exit: 0 }], why: 'synthetic prior measurement' }] };
        store.write(prior);
        recoveryStatus = runJobOnce(ctx.universeRoot, running.key, () => start, {
          expectedAttempt: running.attempt,
          pregateBoundary: { seatState: ctx.universeRoot, pull: false, runner: { local: refuseRemote, ssh: refuseRemote } },
        })?.status;
        return 7;
      },
    });
    const late = runJobOnce(ctx.universeRoot, job.key, () => start, {
      expectedAttempt: 1,
      pregateBoundary: { seatState: ctx.universeRoot, pull: false, runner: { local: refuseRemote, ssh: refuseRemote } },
    });
    const runnerObservation = { recoveryStatus, status: late?.status, storedStatus: store.read(job.key)?.status, remoteCalls };
    ctx.recorder.event('late-runner', runnerObservation);
    if (JSON.stringify(runnerObservation) !== JSON.stringify({ recoveryStatus: 'queued', status: 'queued', storedStatus: 'queued', remoteCalls: 0 }))
      return { ok: false, reason: 'a late runner must not execute a job returned to the queue', diff: JSON.stringify(runnerObservation) };
    const worker = `import { runJobOnce } from ${JSON.stringify(new URL('../../../kit/gate-desk/live.js', import.meta.url).href)};
let executions = 0;
const remote = () => { executions++; throw new Error('unexpected remote execution'); };
const result = runJobOnce(process.argv[1], process.argv[2], () => ${start}, { expectedAttempt: 1, pregateBoundary: { seatState: process.argv[1], pull: false, runner: { local: remote, ssh: remote } } });
console.log(JSON.stringify({ status: result?.status, executions }));`;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', worker, ctx.universeRoot, job.key], { stdout: 'pipe', stderr: 'pipe' }));
    const concurrent = await Promise.all(children.map(async child => ({ exit: await child.exited, stdout: (await new Response(child.stdout).text()).trim(), stderr: (await new Response(child.stderr).text()).trim() })));
    ctx.recorder.event('concurrent-late-runners', { concurrent });
    if (JSON.stringify(concurrent) !== JSON.stringify([{ exit: 0, stdout: '{"status":"queued","executions":0}', stderr: '' }, { exit: 0, stdout: '{"status":"queued","executions":0}', stderr: '' }]))
      return { ok: false, reason: 'concurrent late runners must not execute a queued job', diff: JSON.stringify(concurrent) };
    const cutRoot = join(ctx.universeRoot, 'cut-recovery');
    const cutStore = liveDeskStore(cutRoot);
    const cutJob = submit(cutStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '5391', head, merged: 'true', on_main: main } }, start).job;
    const cutDeps = { nowMs: start, runnerHost: 'hq', alive: () => false, kill: () => {}, registryHosts: () => new Set(['vm1', 'vm2']) };
    dispatchOnce(cutStore, kinds, { ...cutDeps, room: () => [{ host: 'vm1', free: 1, tags: [] }], launch: () => 7 });
    const cutWorker = `import { runJobOnce } from ${JSON.stringify(new URL('../../../kit/gate-desk/live.js', import.meta.url).href)};
let enqueued = 0;
const remote = () => { throw new Error('unexpected remote execution'); };
const gateway = { enqueue: () => { enqueued++; if (process.argv[3] === 'cut') process.exit(77); } };
const result = runJobOnce(process.argv[1], process.argv[2], () => ${start}, { expectedAttempt: Number(process.argv[4]), pregateBoundary: { seatState: process.argv[1], pull: false, runner: { local: remote, ssh: remote }, gateway } });
console.log(JSON.stringify({ status: result?.status, attempt: result?.attempt, enqueued }));`;
    const cut = Bun.spawn([process.execPath, '-e', cutWorker, cutRoot, cutJob.key, 'cut', '1'], { stdout: 'pipe', stderr: 'pipe' });
    const cutExit = await cut.exited;
    const cutError = await new Response(cut.stderr).text();
    const cutRow = cutStore.read(cutJob.key);
    if (cutExit !== 77 || cutRow?.status !== 'running' || !cutRow.remoteRun)
      return { ok: false, reason: 'runner must be cut after recording its remote launch', diff: JSON.stringify({ cutExit, cutError, cutRow }) };
    dispatchOnce(cutStore, kinds, { ...cutDeps, spotSignal: () => 'interrupt', room: () => [], launch: () => null });
    const afterCut = cutStore.read(cutJob.key);
    const partial = JSON.parse(readFileSync(join(cutStore.root, 'receipts', cutJob.key, '1.partial.json'), 'utf8')) as { partial: boolean; outcome: string; attempt: number };
    let launches = 0;
    dispatchOnce(cutStore, kinds, { ...cutDeps, room: () => [{ host: 'vm2', free: 1, tags: [] }], launch: () => { launches++; return 7; } });
    const resumed = Bun.spawn([process.execPath, '-e', cutWorker, cutRoot, cutJob.key, 'resume', '2'], { stdout: 'pipe', stderr: 'pipe' });
    const resumedExit = await resumed.exited;
    const resumedOut = (await new Response(resumed.stdout).text()).trim();
    const resumedError = (await new Response(resumed.stderr).text()).trim();
    const cutObservation = { queued: afterCut?.status, attempt: afterCut?.attempt, partial: partial.partial, outcome: partial.outcome, partialAttempt: partial.attempt, launches, resumedExit, resumedOut, resumedError };
    ctx.recorder.event('cut-and-resume', cutObservation);
    if (JSON.stringify(cutObservation) !== JSON.stringify({ queued: 'queued', attempt: 2, partial: true, outcome: 'infra-retry', partialAttempt: 1, launches: 1, resumedExit: 0, resumedOut: '{"status":"running","attempt":2,"enqueued":1}', resumedError: '' }))
      return { ok: false, reason: 'a cut runner must retain its interruption and resume once on another host', diff: JSON.stringify(cutObservation) };
    // source: src/kit/gate-desk/verdict-wait.test.ts
    const policy = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
    let row: FlowRow | null = null;
    const observations = [];
    // source: src/kit/gate-desk/verdict-wait.test.ts — observe past repeated repair intervals.
    for (const minutes of [20, 80, 500, 920]) {
      const verdict = lookAtVerdicts([store.read(job.key)!], report, [], row, policy, new Date(start + minutes * 60_000));
      observations.push({ held: verdict.row.held, steps: verdict.steps });
      row = verdict.row;
    }
    ctx.recorder.event('queue-change-verdicts', { waiting: report.waiting, observations });
    if (report.waiting?.find(w => w.key === job.key)?.why !== 'queue changed during dispatch' || observations.some(o => o.held?.['queue changed during dispatch'] !== 1 || o.steps.length !== 0))
      return { ok: false, reason: 'queue change must remain visible without repair or doctor', diff: JSON.stringify({ waiting: report.waiting, observations }) };
    return { ok: true };
  },
}];
