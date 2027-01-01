import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { cancel, dispatchOnce, fileDeskStore, finish, submit, type Job } from '../../../kit/gate-desk/index.js';
import { launchScript, runStates } from '../../../kit/gate-desk/detached.js';
import { deskRoot, jobKindsPath, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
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

/** Real launched runs behind a stand-in `ssh` that runs the command here. Three servers answer, `gone` does not. */
async function askTogether(root: string): Promise<{ polled: number[]; ssh: number; asked: unknown }> {
  const kinds = loadJobKinds(), now = Date.now(), store = fileDeskStore(join(root, 'desk'), () => now);
  const bin = join(root, 'bin'), log = join(root, 'ssh.log'); mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile [ $# -gt 2 ]; do shift; done\necho "$1" >> '${log}'\n[ "$1" != gone ] || exit 255\nELANOUS_GATE_RUNS_DIR='${root}/'"$1" exec sh -c "$2"\n`); chmodSync(join(bin, 'ssh'), 0o755);
  const DIES = 'kill -KILL $PPID'; // the process that holds the lease is the parent of the run
  const rows: { pr: number; host: string; does: string | null }[] = [
    { pr: 1, host: 'a', does: 'sleep 60' }, { pr: 2, host: 'a', does: 'sleep 60' }, { pr: 3, host: 'b', does: 'sleep 60' }, // at work
    { pr: 4, host: 'b', does: 'true' }, { pr: 5, host: 'c', does: null }, { pr: 6, host: 'gone', does: 'sleep 60' }, // over · never started · no answer
    { pr: 7, host: 'c', does: DIES }];                                                                                       // its keeper was killed: a lease nobody holds
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }, leaders: string[] = [];
  const id = (pr: number) => String(pr).padStart(32, '0');
  for (const r of rows) {
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(r.pr), head: String(r.pr).padStart(40, '0') } }, now);
    store.write({ ...job, status: 'running', host: r.host, startedAt: new Date(now).toISOString(), remoteRun: { id: id(r.pr) } as Job['remoteRun'] });
    if (r.does === null) continue;
    const dir = join(root, r.host);
    Bun.spawnSync(['sh', '-s'], { stdin: Buffer.from(launchScript(id(r.pr), `echo $$ > pid; ${r.does === DIES ? '' : 'exec '}${r.does}`, { keepDays: 1, deadlineMs: now + 60_000, box: null })), env: { ...env, ELANOUS_GATE_RUNS_DIR: dir } });
    const file = join(dir, id(r.pr), r.does === 'true' ? 'receipt' : 'pid');
    for (let i = 0; i < 200; i++) { try { if (readFileSync(file, 'utf8').trim()) break; } catch { /* not yet */ } await Bun.sleep(25); } // the run starts by itself
    if (r.does.startsWith('sleep')) leaders.push(readFileSync(file, 'utf8').trim());
  }
  const polled: number[] = [];
  try {
    dispatchOnce(store, kinds, { nowMs: now, runnerHost: HOST, alive: () => false, kill: () => {}, loadPerCore: () => 0, room: () => [], launch: () => null,
      poll: j => { polled.push(Number(j.params.pr)); return 70_000; },
      runStates: jobs => {
        const byHost = new Map<string, string[]>();
        for (const j of jobs) byHost.set(j.host!, [...byHost.get(j.host!) ?? [], j.remoteRun!.id]);
        const ids = runStates(byHost, 10, env);
        return new Map(jobs.flatMap(j => { const state = ids.get(j.remoteRun!.id); return state ? [[j.key, state] as const] : []; }));
      } });
  } finally { for (const p of leaders) try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ } }
  const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('asked-together')).map(l => JSON.parse(l) as { asked: number; running: number; ended: number });
  return { polled: polled.sort(), ssh: readFileSync(log, 'utf8').trim().split('\n').length, asked: events.map(e => [e.asked, e.running, e.ended]) };
}

const scene = (id: string, title: string, run: SimWorldScenario['run']): SimWorldScenario => ({ id, title, run });
/** The night of 12-28 at one server: it takes a check at 15:10, gives no answer from `quietFrom` and answers again from `backAt`. HQ looks every four minutes through its real
 *  collector and desk pass. Every word sent to the server is kept, with its answer decided by the clock. */
function silentServer(root: string, o: { quietFrom: string; backAt: string; hqCut?: boolean }) {
  const at = (hm: string): number => Date.parse(`2026-12-28T${hm}:00Z`), QUIET = 'spot-quiet', OTHER = 'spot-other', id = '1'.repeat(32), kinds = loadJobKinds();
  let now = at('15:10'); const store = fileDeskStore(deskRoot(root), () => now), sent: string[] = [], log: string[] = [];
  const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: '1'.repeat(40) } }, now);
  store.write({ ...job, status: 'running', host: QUIET, startedAt: new Date(now).toISOString(), remoteRun: { id, delta: null } });
  if (o.hqCut) { mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true }); writeFileSync(join(root, 'loop-agents', 'guardian', 'hq-network.json'), JSON.stringify({ since: new Date(now).toISOString() })); }
  const answers = (): boolean => now < at(o.quietFrom) || now >= at(o.backAt);
  const runner = { local() { throw Error('no local command'); }, ssh: (host: string, script: string) => {
    sent.push(`${host} ${script}`);
    return answers() ? { rc: 0, stdout: 'running\n', stderr: '' } : { rc: 255, stdout: '', stderr: 'Operation timed out' };
  } };
  const collect = (attempt: number) => runJobOnce(root, job.key, () => now, { expectedAttempt: attempt, pregateBoundary: { runner: runner as never, seatState: root, pull: false }, onPregateLightDone() {} });
  let polls: number[] = [];
  for (; now <= at('15:30'); now += 4 * 60_000) {
    polls = [];
    dispatchOnce(store, kinds, { nowMs: now, runnerHost: hostname(), alive: () => false, kill: () => { throw Error('something was ended'); }, loadPerCore: () => 0,
      room: () => [{ host: QUIET, free: 4 }, { host: OTHER, free: 4 }], runStates: jobs => new Map(jobs.flatMap(j => j.host === QUIET && answers() ? [[j.key, 'running'] as const] : [])),
      poll: j => { polls.push(j.attempt); return 70_000; }, launch: () => 70_001 });
    for (const attempt of polls) collect(attempt);
    const row = store.read(job.key)!;
    log.push(`${new Date(now).toISOString().slice(11, 16)} ${row.attempt} ${row.host ?? '-'}`);
    if (row.attempt > 1) break;
  }
  // Now the quiet server speaks again: its collector of the first attempt, and its result.
  const before = JSON.stringify(store.read(job.key));
  if (store.read(job.key)!.attempt > 1) { collect(1); finish(store, job.key, 1, { rc: 0 }, now); }
  const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { ev: string; reason?: string; host?: string });
  return { log, took: events.filter(e => e.ev === 'infra_interrupted').map(e => `${e.reason} ${e.host}`), lateChanged: JSON.stringify(store.read(job.key)) !== before,
    done: events.filter(e => e.ev === 'done').length, avoids: store.read(job.key)!.params.avoid_hosts ?? '', touched: sent.filter(s => /\b(kill|rm|unlink|rmdir)\b/u.test(s)).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DESK-TAKES-BACK-FROM-A-SILENT-SERVER', 'A check whose server has not answered for some minutes goes to another server once; a short silence, a server that is back and a cut at HQ take nothing back', async ({ universeRoot, recorder }) => {
    const r = { silent: silentServer(join(universeRoot, 'silent'), { quietFrom: '15:14', backAt: '16:00' }), blink: silentServer(join(universeRoot, 'blink'), { quietFrom: '15:14', backAt: '15:17' }),
      back: silentServer(join(universeRoot, 'back'), { quietFrom: '15:14', backAt: '15:26' }), hqCut: silentServer(join(universeRoot, 'cut'), { quietFrom: '15:14', backAt: '16:00', hqCut: true }) };
    recorder.event('desk-pass', r);
    const stays = [r.blink, r.back, r.hqCut].every(s => s.took.length === 0 && s.log.length === 6 && s.log.every(l => l.endsWith('1 spot-quiet')));
    return { ok: stays && JSON.stringify(r.silent) === JSON.stringify({ log: ['15:10 1 spot-quiet', '15:14 1 spot-quiet', '15:18 1 spot-quiet', '15:22 1 spot-quiet', '15:26 2 spot-other'],
      took: ['host-silent spot-quiet'], lateChanged: false, done: 0, avoids: 'spot-quiet', touched: 0 }), diff: JSON.stringify(r) };
  }),
  scene('DESK-COLLECT-FINISHED', 'Forty-eight ended checks whose pids other processes now have do not stop the desk from collecting a finished one', async ({ universeRoot, recorder }) => {
    const cap = loadJobKinds().desk.admission!.laneCap;
    const r = collectorsStarted(universeRoot, { state: 'ended', n: cap + 16 });
    recorder.event('desk-pass', { ...r, cap });
    return { ok: r.polled === 1 && r.held === '0' && r.recorded === BORN, diff: `The finished check was not collected: ${JSON.stringify(r)}` };
  }),
  scene('DESK-ASKS-RUNNING-ONCE', 'The desk asks each server once which checks are still at work and starts a collector only for the others', async ({ universeRoot, recorder }) => {
    const r = await askTogether(universeRoot);
    recorder.event('desk-pass', r);
    return { ok: JSON.stringify(r) === JSON.stringify({ polled: [4, 5, 6, 7], ssh: 4, asked: [[7, 3, 1]] }), diff: `Seven runs on four servers: ${JSON.stringify(r)}` };
  }),
  scene('DESK-STARTS-IN-GROUPS', 'A pass with many checks to collect and to start never starts more than one group of processes at once, and starts them all', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds(), { n, sec } = kinds.desk.admission!.startsTogether!, t0 = Date.parse('2026-12-23T06:01:00Z');
    let clock = t0; const store = fileDeskStore(join(universeRoot, 'desk'), () => t0), at: number[] = [];
    const start = () => { at.push(clock); clock += 50; return 70_000; };
    for (let i = 1; i <= 30; i++) {
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(i), head: String(i).padStart(40, '0') } }, t0);
      if (i <= 15) store.write({ ...job, status: 'running', host: `body-${i}`, startedAt: new Date(t0).toISOString(), remoteRun: { id: String(i).padStart(32, '0') } as Job['remoteRun'] });
    }
    const r = dispatchOnce(store, kinds, { nowMs: t0, clockMs: () => clock, passStartedMs: t0, runnerHost: HOST, alive: () => true, kill: () => {}, loadPerCore: () => 0,
      room: () => Array.from({ length: 15 }, (_, i) => ({ host: `free-${i}`, free: 1 })), pause: ms => { clock += ms; }, poll: start, launch: start });
    const most = Math.max(...at.map(a => at.filter(b => b >= a && b < a + sec * 1000).length));
    recorder.event('desk-pass', { starts: at.length, launched: r.launched.length, most, seconds: (clock - t0) / 1000 });
    return { ok: at.length === 30 && most === n && clock - t0 < kinds.desk.passSecMax! * 1000 / 2, diff: `${at.length} starts, ${most} within ${sec} s, ${(clock - t0) / 1000} s in all` };
  }),
  scene('DESK-REFILLS-AFTER-COLLECT', 'The seat of a check its server calls ended goes to the next one in the same pass, before the result comes; a run at work or one not known keeps its seat', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds(), t0 = Date.parse('2026-12-23T08:23:14Z');
    const pass = (name: string, state: 'running' | 'ended' | null, fails = false) => {
      let clock = t0, polled = 0; const store = fileDeskStore(join(universeRoot, name), () => t0);
      const add = (pr: number) => submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(pr), head: String(pr).padStart(40, '0') } }, t0).job;
      const first = add(1); store.write({ ...first, status: 'running', host: 'body', startedAt: new Date(t0).toISOString(), remoteRun: { id: '1'.repeat(32) } as Job['remoteRun'] });
      add(2); add(3);
      const slots = kinds.kinds.get('pregate-light')!.slots;
      const r = dispatchOnce(store, kinds, { nowMs: t0, clockMs: () => clock, passStartedMs: t0, runnerHost: HOST, alive: () => true, kill: () => {}, loadPerCore: () => 0,
        room: () => [{ host: 'body', free: slots, slotCap: slots }], pause: ms => { clock += ms; }, // one seat in all, taken by the first check
        runStates: () => { if (fails) throw Error('no answer'); return new Map(state ? [[first.key, state] as const] : []); }, poll: () => { polled++; return 70_000; }, launch: () => 70_001 });
      return { launched: r.launched.length, polled, first: store.read(first.key)!.status, waited: (clock - t0) / 1000 };
    };
    const r = { ended: pass('ended', 'ended'), atWork: pass('at-work', 'running'), unknown: pass('unknown', null), unread: pass('unread', 'ended', true) };
    recorder.event('desk-pass', r);
    const kept = { launched: 0, polled: 1, first: 'running', waited: 0 };
    return { ok: JSON.stringify(r) === JSON.stringify({ ended: { ...kept, launched: 1 }, atWork: { ...kept, polled: 0 }, unknown: kept, unread: kept }), diff: JSON.stringify(r) };
  }),
  scene('DESK-PLACES-EVERY-PASS', 'A pass whose reads or late results used its time still hands out checks, and ends before it would be killed', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds(), { passSecMax, placeSec } = kinds.desk, t0 = Date.parse('2026-12-23T07:25:30Z'), KILLED_AT = 120; // not-policy: recipes.yaml gate-desk-dispatch
    // As at 16:26 KST: twenty runs asked for results, seats free on other servers, forty checks waiting. `before` = seconds the reads took before the desk's own work.
    const pass = (name: string, before: number, roomRead: number, answers: number) => {
      let clock = t0 + before * 1000; const store = fileDeskStore(join(universeRoot, name), () => t0), polled: Job[] = [];
      for (let i = 1; i <= 60; i++) {
        const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(i), head: String(i).padStart(40, '0') } }, t0);
        if (i <= 20) store.write({ ...job, status: 'running', host: `late-${i}`, startedAt: new Date(t0).toISOString(), remoteRun: { id: String(i).padStart(32, '0') } as Job['remoteRun'] });
      }
      const r = dispatchOnce(store, kinds, { nowMs: t0, clockMs: () => clock, passStartedMs: t0, runnerHost: HOST, alive: () => true, kill: () => {}, loadPerCore: () => 0,
        room: () => { clock += roomRead * 1000; return Array.from({ length: 12 }, (_, i) => ({ host: `free-${i}`, free: 1 })); },
        pause: ms => { clock += ms; for (const j of polled.splice(0, answers)) finish(store, j.key, j.attempt, { rc: 0 }, clock); },
        poll: j => { polled.push(j); clock += 50; return 70_000; }, launch: () => { clock += 700; return 70_001; } });
      return { launched: r.launched.length, onLate: r.launched.filter(l => l.host.startsWith('late-')).length, sec: Math.round((clock - t0) / 1000) };
    };
    const r = { late: pass('late', 40, 20, 0), slowReads: pass('slow-reads', 78, 15, 0), quick: pass('quick', 5, 2, 20), hopeless: pass('hopeless', 110, 5, 0) };
    recorder.event('desk-pass', r);
    const ends = [r.late, r.slowReads, r.quick].every(p => p.launched === 12 && p.onLate === 0 && p.sec < KILLED_AT);
    return { ok: ends && r.late.sec <= 40 + 20 + placeSec! && r.hopeless.launched === 0 && r.hopeless.sec < KILLED_AT && passSecMax! + placeSec! < KILLED_AT, diff: JSON.stringify(r) };
  }),
  scene('DESK-LANE-CAP-FROM-LEDGER', 'How many checks of a lane run at once follows the ledger value in the next pass; a refused value changes nothing', async ({ universeRoot, recorder }) => {
    // As at 17:24 KST on 12-23: 29 checks at work, seats free on many servers, more checks waiting than seats.
    const t0 = Date.parse('2026-12-23T08:24:32Z'), AT_WORK = 29, KEY = 'job-kinds.yaml#desk.admission.lane_cap', state = join(universeRoot, 'state'); // not-policy: the measured pass
    mkdirSync(state, { recursive: true });
    const pass = (name: string): number => {
      const kinds = loadJobKinds(jobKindsPath(), state), store = fileDeskStore(join(universeRoot, name), () => t0);
      for (let i = 1; i <= 120; i++) {
        const { job } = submit(store, kinds, { kind: 'pregate-light', by: `sim-${i}`, params: { pr: String(i), head: String(i).padStart(40, '0') } }, t0);
        if (i <= AT_WORK) store.write({ ...job, status: 'running', host: `busy-${i}`, startedAt: new Date(t0).toISOString(), runner: { host: HOST, pid: i } });
      }
      const r = dispatchOnce(store, kinds, { nowMs: t0, clockMs: () => t0, runnerHost: HOST, alive: () => true, kill: () => {}, loadPerCore: () => 0,
        room: () => Array.from({ length: 30 }, (_, i) => ({ host: `free-${i}`, free: 2 })), pause: () => {}, launch: () => 70_001 });
      return AT_WORK + r.launched.length;
    };
    const set = (value: number) => setOpsValue({ key: KEY, value, by: 'OP', why: 'scene' }, { stateRoot: state });
    const shipped = loadJobKinds(jobKindsPath(), state).desk.admission!.laneCap;
    const before = pass('before'), raised = await set(48), after = pass('after'), tooMany = await set(500), kept = pass('kept'), low = await set(20), lowered = pass('lowered');
    const r = { shipped, before, raised: raised.ok, after, tooMany: tooMany.ok, kept, low: low.ok, lowered };
    recorder.event('desk-pass', r);
    const oldDir = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    try {
      const liveState = join(universeRoot, 'live-state'); mkdirSync(liveState, { recursive: true });
      process.env.ELANOUS_STATE_DIR = liveState; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      const store = fileDeskStore(deskRoot(liveState), () => t0);
      process.env.RESOURCE_FACTS_LEDGER = join(liveState, 'hosts.jsonl');
      recordWorldEvents(Array.from({ length: 80 }, (_, i) => ({ event: 'world-actor' as const, at: new Date(t0).toISOString(), by: 'loop:guardian', actor: { id: `host:scene-${i}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host: `scene-${i}`, owner: 'RES', meta: { health: 'healthy', registryState: 'active', registryHealth: 'ready', roles: ['gate'], ncpu: 64, load1: 0, memAvailGb: 256, diskFreeMb: 1000000, factsAt: new Date(t0).toISOString(), readiness: { verdict: 'ready', at: new Date(t0).toISOString(), failed: [], passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name'] } } } })), process.env.RESOURCE_FACTS_LEDGER);
      const boundary = { room: () => Array.from({ length: 80 }, (_, i) => ({ host: `scene-${i}`, free: 1 })), laneCap: () => 1000, launch: () => 2_147_483_647 };
      let serial = 0;
      const livePass = (count: number) => {
        const kinds = loadJobKinds(jobKindsPath(), liveState);
        for (let i = 0; i < count; i++) {
          const n = ++serial;
          submit(store, kinds, { kind: i % 2 ? 'receipt-probe' : 'pregate-light', by: `scene-${n}`, params: { pr: String(n), host: `scene-${n}`, main: 'main', head: String(n).padStart(40, '0') } }, t0);
        }
        const report = liveDispatch(liveState, t0, boundary);
        const jobs = store.open();
        return { launched: report.launched.length, running: jobs.filter(j => j.status === 'running').length, queued: jobs.filter(j => j.status === 'queued').length, kinds: [...new Set(report.launched.map(j => j.kind))].length, waiting: report.waiting?.slice(0, 2), stalled: report.stalled };
      };
      const clear = () => { for (const j of store.open()) if (j.status === 'running') finish(store, j.key, j.attempt, { rc: 0 }, t0); };
      const baseline = livePass(32); clear();
      const lower = await setOpsValue({ key: KEY, value: 20, by: 'OP', why: 'scene lower lane' }, { stateRoot: liveState });
      const second = livePass(21); clear();
      // The requester withdraws the excess job before the next pass.
      for (const j of store.open()) if (j.status === 'queued') cancel(store, j.key, t0);
      const change = await setOpsValue({ key: KEY, value: 12, by: 'OP', why: 'scene lower again' }, { stateRoot: liveState });
      const third = livePass(13); clear();
      liveDispatch(liveState, t0, boundary); clear();
      const raise = await setOpsValue({ key: KEY, value: 48, by: 'OP', why: 'scene mixed lane' }, { stateRoot: liveState });
      const mixed = livePass(49);
      recorder.event('ledger-lane-rows', { baseline, raise: raise.ok, mixed, lower: lower.ok, second, change: change.ok, third });
      if (!(before === shipped && raised.ok && after === 48 && !tooMany.ok && kept === 48 && low.ok && lowered === AT_WORK)) return { ok: false, diff: `C1 expected original cap ${shipped}, raised 48, refused 500 and lowered ${AT_WORK}; observed ${JSON.stringify(r)}` };
      if (!raise.ok || mixed.running !== 48 || mixed.queued !== 1 || mixed.kinds !== 2) return { ok: false, diff: `E1 expected 48 running across 2 kinds and 1 queued, observed ${JSON.stringify(mixed)} (ledger accepted ${raise.ok})` };
      if (baseline.running !== 32 || baseline.queued !== 0 || !lower.ok || second.running !== 20 || second.queued !== 1 || !change.ok || third.running !== 12 || third.queued !== 1) return { ok: false, diff: `U1 expected running/queued 32/0, 20/1, 12/1, observed ${JSON.stringify({ baseline, second, third, lower: lower.ok, change: change.ok })}` };
      return { ok: true };
    } finally {
      if (oldDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldDir;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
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
