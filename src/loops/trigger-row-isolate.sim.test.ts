// TRIGGER-ROW-ISOLATE (대표 12-08 장치 ① 트리거별 격리). 12-08 HQ: 164 rows · 41 s per pass · `idle-with-work-wake` alone 32.6 s
// (synchronous probe). Scenes on a real registry db: a row that blocks synchronously is struck, isolated behind its own
// `--only` process, its child is stopped past the cap and restarted, it comes back after fast own-process runs, and a failed
// spawn never loses the row. Literals are independent of the shipped pack (row_isolate block parsed separately).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTriggerRegistry, registerTrigger, tickTriggers, type RowIsolateDeps, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';
import { parseRowIsolatePolicy, readIsolation, recordChild, recordIsolatedRun, rowIsolatePolicy } from './trigger-row-isolate.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const T0 = Date.parse('2026-12-08T09:00:30Z');
// 출처: #44264 — scene-scaled copy of graphs/policies/trigger-registry.yaml row_isolate (budget 10 s → 600 ms so scenes stay fast).
const POLICY = { budgetMs: 600, quarantineAfter: 2, releaseAfter: 3, childTimeoutMs: 240_000 };

function decl(graphId: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 5, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 };
}

function world() {
  const state = mkdtempSync(join(tmpdir(), 'row-isolate-')); dirs.push(state);
  const db = openTriggerRegistry(state);
  registerTrigger(db, decl('sim-slow'), { now: new Date(T0) });
  registerTrigger(db, decl('sim-fast'), { now: new Date(T0) });
  const ran: string[] = []; const launched: string[] = []; const stopped: number[] = [];
  let alive = new Set<number>(); let nextPid = 7000; let launchFails = false;
  const isolate: RowIsolateDeps = {
    policy: POLICY,
    launch: async (id) => { if (launchFails) throw new Error('spawn EAGAIN'); launched.push(id); const pid = nextPid++; alive.add(pid); return { pid, pidStartedAt: new Date(T0).toISOString() }; },
    alive: (pid) => alive.has(pid),
    stop: (pid) => { stopped.push(pid); alive.delete(pid); return 'SIGTERM process group'; },
  };
  const tick = (min: number, only?: string) => tickTriggers(db, {
    now: () => new Date(T0 + min * 60_000), vars: { seatState: state, stateRoot: state }, postCard: async () => 'card', scheduleAction: async () => {},
    runGraph: async (d, _i, runId) => { ran.push(`${min}:${d.graphId}`); if (d.graphId === 'sim-slow') Bun.sleepSync(1200); return { status: 'done', runId }; },
    isolate,
  } as TriggerTickDeps, only ? { only } : {});
  return { db, state, tick, ran, launched, stopped, kill: (pid: number) => alive.delete(pid), fail: (v: boolean) => { launchFails = v; }, set alive(s: Set<number>) { alive = s; } };
}

test('shipped pack: row_isolate reads budget 10 s · 2 strikes · 3 fast runs · child cap 300 s; zero refused', () => {
  expect(rowIsolatePolicy()).toEqual({ budgetMs: 10_000, quarantineAfter: 2, releaseAfter: 3, childTimeoutMs: 300_000, noTurnMs: 300_000, noTurnPeriods: 3, extraSeatFor: ['train-manager', 'release-rocket'] });
  expect(() => parseRowIsolatePolicy('row_isolate: { row_budget_sec: 0, quarantine_after: 1, release_after: 1, child_timeout_sec: 1 }'))
    .toThrow('row_isolate.row_budget_sec must be a positive number');
  expect(() => parseRowIsolatePolicy('row_isolate: { row_budget_sec: 1, quarantine_after: 0.1, release_after: 1, child_timeout_sec: 1 }'))
    .toThrow('row_isolate.quarantine_after must be a positive integer');
  expect(() => parseRowIsolatePolicy('row_isolate: { row_budget_sec: 1, quarantine_after: 1, release_after: 1.4, child_timeout_sec: 1 }'))
    .toThrow('row_isolate.release_after must be a positive integer');
});

test('TRIGGER-ROW-ISOLATE: a row blocking synchronously (1.2 s · budget 0.6 s) is struck twice, then runs in its own process — the full pass stays fast and the other trigger keeps firing', async () => {
  const w = world();
  const e0 = await w.tick(0);
  expect(e0.filter(e => e.event.startsWith('row-')).map(e => `${e.graphId}:${e.event}`)).toEqual(['sim-slow:row-slow']);
  const e1 = await w.tick(1);
  expect(e1.filter(e => e.event.startsWith('row-')).map(e => `${e.graphId}:${e.event}`)).toEqual(['sim-slow:row-isolated']);
  const t = Date.now();
  const e2 = await w.tick(2);
  expect(Date.now() - t).toBeLessThan(900); // the 1200 ms synchronous row is no longer inside this pass
  expect(e2.filter(e => e.event.startsWith('row-')).map(e => `${e.graphId}:${e.event}`)).toEqual(['sim-slow:row-isolate-launched']);
  expect(w.launched).toEqual(['sim-slow']);
  expect(w.ran.filter(r => r.startsWith('2:'))).toEqual(['2:sim-fast']);
  // a live child is left alone (no second child) on the next pass
  await w.tick(3);
  expect(w.launched).toEqual(['sim-slow']);
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: true, childPid: 7000 });
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: a child past child_timeout_sec is stopped by exact pid and a new one starts · a failed spawn keeps the row in-process (never lost)', async () => {
  const w = world();
  await w.tick(0); await w.tick(1); await w.tick(2); // isolated · child 7000 started at T0
  const late = await w.tick(9); // T0 + 9 min > 240 s cap, child 7000 still alive
  expect(late.filter(e => e.event.startsWith('row-isolate')).map(e => e.event)).toEqual(['row-isolate-timeout', 'row-isolate-launched']);
  expect(w.stopped).toEqual([7000]);
  w.kill(7001); w.fail(true);
  const e = await w.tick(10);
  expect(e.find(x => x.event === 'row-isolate-error')?.detail).toBe('launch failed — runs in-process this tick: spawn EAGAIN');
  expect(w.ran).toContain('10:sim-slow');
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: an isolated row whose own-process pass is fenced out or fails is NOT counted as fast — it stays isolated', async () => {
  const w = world();
  await w.tick(0); await w.tick(1);
  const base = { vars: { seatState: w.state, stateRoot: w.state }, postCard: async () => 'c', scheduleAction: async () => {},
    runGraph: async (_d: unknown, _i: unknown, runId: string) => ({ status: 'done', runId }),
    isolate: { policy: POLICY, launch: async () => ({ pid: 1, pidStartedAt: '' }), alive: () => false, stop: () => '' } };
  // fenced out: the HQ gate leaves the hq-scoped row to the HQ — this pass never ran it
  const fenced = (min: number) => tickTriggers(w.db, { ...base, now: () => new Date(T0 + min * 60_000), hqGate: async () => ({ run: false, reason: 'not the HQ' }) } as unknown as TriggerTickDeps, { only: 'sim-slow' });
  // failed: the binding and the retry-wait write both fail → the row's step rejects
  const bindRoot = join(w.state, 'broken'); mkdirSync(join(bindRoot, 'graph-trigger-registry.db'), { recursive: true });
  const failing = (min: number) => tickTriggers(w.db, { ...base, vars: { seatState: w.state, stateRoot: bindRoot }, now: () => new Date(T0 + min * 60_000),
    writeFire: () => { throw new Error('database is locked'); } } as unknown as TriggerTickDeps, { only: 'sim-slow' }).catch(() => []);
  for (const m of [10, 11]) await fenced(m);
  for (const m of [12, 13]) await failing(m);
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: true, fastRuns: 0 });
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE (real CLI entry): `loop trigger tick --only <id>` registers its own pid ⊕ start with no parent record — the next full pass starts no second child', async () => {
  const w = world();
  await w.tick(0); await w.tick(1); // isolated, no child recorded yet (the parent «died» before spawning one)
  const selfStart = Date.parse('2026-12-08T09:02:00Z');
  const proc = { startMs: (pid: number) => (pid === process.pid ? selfStart : null), command: () => 'bun elanous.mjs loop trigger tick', kill: () => {}, toleranceMs: 5_000 };
  const p = new Command().exitOverride();
  const quiet = console.log; console.log = () => {};
  try {
    registerTriggerCommands(p.command('loop'), { stateRoot: w.state, now: () => new Date(T0 + 2 * 60_000), launcher: null, hqGate: null, outcomes: {},
      runGraph: async (_d: unknown, _i: unknown, runId: string) => ({ status: 'done', runId }), postCard: async () => 'c', tickLockProcess: proc,
      isolate: { policy: POLICY, launch: async () => { throw new Error('a child must not spawn a child'); }, alive: (pid: number) => pid === process.pid, stop: () => '' } } as never);
    await p.parseAsync(['loop', 'trigger', 'tick', '--only', 'sim-slow', '--state-root', w.state, '--json'], { from: 'user' });
  } finally { console.log = quiet; }
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: true, childPid: process.pid, childStartedAt: new Date(selfStart).toISOString() });
  w.alive = new Set([process.pid]);
  await w.tick(3);
  expect(w.launched).toEqual([]);
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: a parent that dies after the launch marker but before any pid record → no second child inside child_timeout_sec; after it, one new child', async () => {
  const w = world();
  await w.tick(0); await w.tick(1);
  recordChild(w.db, 'sim-slow', null, new Date(T0 + 2 * 60_000).toISOString(), new Date(T0 + 2 * 60_000).toISOString()); // marker only
  await w.tick(3);
  expect(w.launched).toEqual([]);
  await w.tick(7); // marker older than 240 s → launch again
  expect(w.launched).toEqual(['sim-slow']);
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: released while its child still runs → the full pass does not run it beside that child', async () => {
  const w = world();
  await w.tick(0); await w.tick(1); await w.tick(2); // isolated · child 7000 live
  for (const m of [3, 4, 5]) recordIsolatedRun(w.db, 'sim-slow', 10, POLICY, new Date(T0 + m * 60_000).toISOString()); // the child's own fast passes
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: false, childPid: 7000 });
  await w.tick(6);
  expect(w.ran.filter(r => r.startsWith('6:'))).toEqual(['6:sim-fast']);
  w.kill(7000);
  await w.tick(7);
  expect(w.ran).toContain('7:sim-slow'); // the child is gone → back in the full pass
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: fast · fast · child timeout · fast → still isolated (a timeout or a failed own pass breaks the streak)', async () => {
  const w = world();
  await w.tick(0); await w.tick(1); await w.tick(2); // isolated · child 7000 (started T0)
  recordIsolatedRun(w.db, 'sim-slow', 10, POLICY, new Date(T0 + 3 * 60_000).toISOString());
  recordIsolatedRun(w.db, 'sim-slow', 10, POLICY, new Date(T0 + 3 * 60_000).toISOString());
  await w.tick(9); // child 7000 past the 240 s cap → stopped, new child
  recordIsolatedRun(w.db, 'sim-slow', 10, POLICY, new Date(T0 + 10 * 60_000).toISOString());
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: true, fastRuns: 1 });
  recordIsolatedRun(w.db, 'sim-slow', Number.POSITIVE_INFINITY, POLICY, new Date(T0 + 11 * 60_000).toISOString()); // a failed own pass
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: true, fastRuns: 0 });
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: the child started but its pid record failed → the row is NOT also run in-process this tick', async () => {
  const w = world();
  await w.tick(0); await w.tick(1);
  const real = w.db.query.bind(w.db);
  let armed = true;
  // the first isolation write after the spawn fails once (the marker write before it succeeds)
  (w.db as unknown as { query: typeof w.db.query }).query = ((sql: string) => {
    if (armed && sql.includes('INSERT INTO graph_trigger_isolation') && w.launched.length > 0) { armed = false; throw new Error('database is locked'); }
    return real(sql);
  }) as typeof w.db.query;
  const ev = await w.tick(2);
  (w.db as unknown as { query: typeof w.db.query }).query = real;
  expect(w.launched).toEqual(['sim-slow']);
  expect(w.ran.filter(r => r.startsWith('2:'))).toEqual(['2:sim-fast']);
  expect(ev.find(e => e.event === 'row-isolate-error')?.detail).toContain('started but not recorded (it registers itself): database is locked');
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE (real CLI entry): an operator\'s manual --only beside the live child keeps the child\'s ownership', async () => {
  const w = world();
  await w.tick(0); await w.tick(1); await w.tick(2); // isolated · child 7000 live
  const proc = { startMs: (pid: number) => (pid === process.pid ? Date.parse('2026-12-08T09:03:00Z') : null), command: () => 'bun elanous.mjs loop trigger tick', kill: () => {}, toleranceMs: 5_000 };
  const p = new Command().exitOverride();
  const quiet = console.log; console.log = () => {};
  try {
    registerTriggerCommands(p.command('loop'), { stateRoot: w.state, now: () => new Date(T0 + 3 * 60_000), launcher: null, hqGate: null, outcomes: {},
      runGraph: async (_d: unknown, _i: unknown, runId: string) => ({ status: 'done', runId }), postCard: async () => 'c', tickLockProcess: proc,
      isolate: { policy: POLICY, launch: async () => { throw new Error('no'); }, alive: (pid: number) => pid === 7000 || pid === process.pid, stop: () => '' } } as never);
    await p.parseAsync(['loop', 'trigger', 'tick', '--only', 'sim-slow', '--state-root', w.state, '--json'], { from: 'user' });
  } finally { console.log = quiet; }
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ childPid: 7000 });
  await w.tick(4);
  expect(w.launched).toEqual(['sim-slow']); // still only the one child
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: a slow OUTCOME probe is the row\'s own time — it earns the strikes', async () => {
  const w = world();
  const slowOutcome = { 'sim-fast': () => { Bun.sleepSync(1200); return { summary: 'slow probe', bad: false, holdMin: 0, detail: 'fine' }; } };
  const tick = (min: number) => tickTriggers(w.db, { now: () => new Date(T0 + min * 60_000), vars: { seatState: w.state, stateRoot: w.state }, postCard: async () => 'c',
    scheduleAction: async () => {}, runGraph: async (_d: unknown, _i: unknown, runId: string) => ({ status: 'done', runId }), outcomes: slowOutcome,
    isolate: { policy: POLICY, launch: async () => ({ pid: 1, pidStartedAt: new Date(T0).toISOString() }), alive: () => false, stop: () => '' } } as unknown as TriggerTickDeps);
  const ev = [...await tick(0), ...await tick(1)].filter(e => e.event.startsWith('row-')).map(e => `${e.graphId}:${e.event}`);
  expect(ev).toEqual(['sim-fast:row-slow', 'sim-fast:row-isolated']);
  w.db.close();
});

test('TRIGGER-ROW-ISOLATE: an isolated row whose own-process passes run under budget three times comes back into the full pass', async () => {
  const w = world();
  await w.tick(0); await w.tick(1);
  expect(readIsolation(w.db).get('sim-slow')?.isolated).toBe(true);
  // own-process passes (`--only`) of a row that got fast: replace the slow runner by marking runs fast via a non-slow id
  const fast = (min: number) => tickTriggers(w.db, { now: () => new Date(T0 + min * 60_000), vars: { seatState: w.state, stateRoot: w.state }, postCard: async () => 'c',
    scheduleAction: async () => {}, runGraph: async (_d, _i, runId) => ({ status: 'done', runId }), isolate: { policy: POLICY, launch: async () => ({ pid: 1, pidStartedAt: '' }), alive: () => false, stop: () => '' } } as TriggerTickDeps, { only: 'sim-slow' });
  const r = [await fast(10), await fast(11), await fast(12)].map(ev => ev.filter(e => e.event === 'row-released').length);
  expect(r).toEqual([0, 0, 1]);
  expect(readIsolation(w.db).get('sim-slow')).toMatchObject({ isolated: false, strikes: 0 });
  w.db.close();
});
