import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, submit, type Job } from '../../../kit/gate-desk/index.js';
import { deskRoot, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { processBorn } from '../../../kit/gate-desk/runner.js';
import type { SimWorldScenario } from '../types.js';

const HOST = 'sim-hq', BORN = 'Tue Dec 22 08:00:00 2026', LATER = 'Tue Dec 22 08:20:00 2026';

/** `rows` older pregates that each had a runner, and one whose remote run is over. How many collectors does one desk pass start? */
function collectorsStarted(root: string, rows: { state: 'ended' | 'running'; n: number }, own?: { born: string; now: string | null }): { polled: number; held: string; recorded?: string } {
  const kinds = loadJobKinds();
  const now = Date.parse('2026-12-22T08:30:00Z');
  const store = fileDeskStore(join(root, 'desk'), () => now);
  const add = (pr: number, runner?: Job['runner']): Job => {
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(pr), head: String(pr).padStart(40, '0') } }, now);
    const started: Job = { ...job, status: 'running', host: `body-${pr}`, startedAt: new Date(now).toISOString(),
      remoteRun: { id: String(pr).padStart(32, '0') } as Job['remoteRun'], ...(runner ? { runner } : {}) };
    store.write(started);
    return started;
  };
  for (let i = 1; i <= rows.n; i++) {
    const j = add(i, { host: HOST, pid: i, ...(rows.state === 'running' ? { born: BORN } : {}) });
    if (rows.state === 'ended') finish(store, j.key, j.attempt, { rc: 0 }, now);
  }
  const over = add(9000, own ? { host: HOST, pid: 9000, born: own.born } : undefined);
  const polled: string[] = [];
  // Every pid answers: the ended runners' pids now belong to other processes, as on HQ.
  dispatchOnce(store, kinds, { nowMs: now, runnerHost: HOST, alive: () => true, kill: () => {}, loadPerCore: () => 3, room: () => [],
    processBorn: pid => (own && pid === 9000 ? own.now : BORN), poll: j => { polled.push(j.key); return 70_000; }, launch: () => null });
  const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
  return { polled: polled.filter(k => k === over.key).length, held: String(events.split('"poll-held"').length - 1), recorded: store.read(over.key)?.runner?.born };
}

const scene = (id: string, title: string, run: SimWorldScenario['run']): SimWorldScenario => ({ id, title, run });
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DESK-COLLECT-FINISHED', 'Forty-eight ended checks whose pids other processes now have do not stop the desk from collecting a finished one', async ({ universeRoot, recorder }) => {
    const cap = loadJobKinds().desk.admission!.laneCap;
    const r = collectorsStarted(universeRoot, { state: 'ended', n: cap + 16 });
    recorder.event('desk-pass', { ...r, cap });
    return { ok: r.polled === 1 && r.held === '0' && r.recorded === BORN, diff: `The finished check was not collected: ${JSON.stringify(r)}` };
  }),
  scene('DESK-COLLECT-FINISHED-CAP', 'With the cap full of live collectors one more is still held', async ({ universeRoot, recorder }) => {
    const r = collectorsStarted(universeRoot, { state: 'running', n: loadJobKinds().desk.admission!.laneCap });
    recorder.event('desk-pass', r);
    return { ok: r.polled === 0 && r.held === '1', diff: `The cap did not hold: ${JSON.stringify(r)}` };
  }),
  scene('DESK-COLLECT-FINISHED-REUSED-PID', "A dead collector whose pid went to another process is replaced; its own live or unreadable one is not", async ({ universeRoot, recorder }) => {
    const ask = (name: string, now: string | null) => collectorsStarted(join(universeRoot, name), { state: 'ended', n: 0 }, { born: BORN, now }).polled;
    const r = { reused: ask('reused', LATER), same: ask('same', BORN), unreadable: ask('unreadable', null) };
    recorder.event('desk-pass', r);
    return { ok: r.reused === 1 && r.same === 0 && r.unreadable === 0, diff: `Wrong collector: ${JSON.stringify(r)}` };
  }),
  scene('DESK-COLLECT-FINISHED-CLAIMED', 'A collector that claimed the job for real and died is replaced after its pid goes to another process', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds();
    const now = Date.parse('2026-12-22T08:30:00Z');
    const store = fileDeskStore(deskRoot(universeRoot), () => now);
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: '1'.repeat(40) } }, now);
    store.write({ ...job, status: 'running', host: 'body', startedAt: new Date(now).toISOString(), remoteRun: { id: '1'.repeat(32) } as Job['remoteRun'],
      runner: { host: hostname(), pid: process.pid, born: BORN } });
    let claimed: Job | null = null;
    runJobOnce(universeRoot, job.key, () => now, { execPregateLight: () => { claimed = store.read(job.key); return { rc: null, why: 'infra sim', failed: true }; } });
    const mid = claimed as Job | null;
    if (!mid) return { ok: false, diff: 'The runner did not claim the job' };
    const pass = (born: string | null): number => {
      store.write(mid); // the collector died while it ran: the row stays as its claim wrote it
      let n = 0;
      dispatchOnce(store, kinds, { nowMs: now, runnerHost: hostname(), alive: () => true, kill: () => {}, loadPerCore: () => 0, room: () => [],
        processBorn: () => born, poll: () => { n++; return 70_000; }, launch: () => null });
      return n;
    };
    const r = { recorded: mid.runner?.born === processBorn(process.pid), reused: pass(LATER), same: pass(processBorn(process.pid)) };
    recorder.event('desk-pass', r);
    return { ok: r.recorded && r.reused === 1 && r.same === 0, diff: `Wrong collector after a claim: ${JSON.stringify(r)}` };
  }),
];
