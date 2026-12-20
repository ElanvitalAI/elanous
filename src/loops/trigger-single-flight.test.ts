// TRIGGER-SINGLE-FLIGHT (11-30 착지 정지 둘째 바퀴): the land graph's condition trigger fired a new run every tick while the
// previous tick was still running — 7 land ticks at once. A run whose ledger says running AND whose runner PID is alive now
// holds the graph (one «skipped: in-flight» event, no new run); a dead runner never holds it; past 2 × goal_deadline_min a
// live-looking run is stale (new run + «stale-in-flight» event). Liveness is read from a real process (sleep) through `ps`.
import { afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { psProcessStartMs } from '../harness/harness-stop.js';
import type { ConditionProbes } from './trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TickEvent, type TriggerTickDeps } from './trigger-registry.js';

const REPO = resolve(import.meta.dir, '../..');
const T0 = Date.parse('2026-11-30T01:00:00Z');
const MIN = 60_000; // 출처: #41024 — one minute in ms (the scenario clock unit, not a bound)
const dirs: string[] = [];
const procs: ChildProcess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); // exact child, never pkill
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function sleeper(): Promise<{ pid: number; startedAt: string; kill: () => Promise<void> }> {
  const child = spawn('sleep', ['300'], { stdio: 'ignore' });
  procs.push(child);
  const pid = child.pid!;
  let started: number | null = null;
  for (let i = 0; i < 50 && started === null; i++) { started = psProcessStartMs(pid); if (started === null) await Bun.sleep(20); }
  if (started === null) throw new Error(`cannot read start time of pid ${pid}`);
  return { pid, startedAt: new Date(started).toISOString(),
    kill: () => new Promise<void>(done => { child.once('exit', () => done()); child.kill('SIGKILL'); }) };
}

/** Quiet land-graph world: no pregate receipt changes, so the trigger fires on its 10-min max-wait clock. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'trigger-single-flight-'));
  dirs.push(root);
  const stateRoot = join(root, 'state'); const seatState = join(root, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  let clock = T0;
  registerTrigger(db, { ...readTriggerDecl(join('graphs', 'triggers', 'land-graph.yaml'), REPO), goalDeadlineMin: 45 }, { now: new Date(clock) });
  const probes: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null, readJson: () => undefined, readLines: () => [], mtimeMs: () => null,
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [], installedVersion: async () => null,
  };
  const runs: string[] = [];
  /** The next run's behaviour: `hang` writes a running ledger owned by `owner` and does not return until released. */
  let next: { owner: { pid: number; startedAt: string } } | null = null;
  const releases: Array<() => void> = [];
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { seatState, stateRoot }, probes,
    runGraph: async (_d, _input, runId) => {
      runs.push(runId);
      const hang = next; next = null;
      if (!hang) return { status: 'done', runId };
      const dir = join(stateRoot, 'graph-runs', 'land-graph');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${runId}.json`), JSON.stringify({ graphId: 'land-graph', runId, status: 'running', pid: hang.owner.pid,
        pidStartedAt: hang.owner.startedAt, startedAt: new Date(clock).toISOString(), executed: 0, nodes: [], path: ['tick'] }));
      await new Promise<void>(done => releases.push(done));
      return { status: 'done', runId };
    },
    postCard: async () => 'card', scheduleAction: async () => {},
  };
  const tick = (m: number): Promise<TickEvent[]> => { clock = T0 + m * MIN; return tickTriggers(db, deps, { only: 'land-graph' }); };
  return { runs, tick, hangNext: (owner: { pid: number; startedAt: string }) => { next = { owner }; },
    releaseAll: () => { for (const r of releases.splice(0)) r(); }, close: () => db.close() };
}

const kinds = (events: TickEvent[]) => events.filter(e => e.event === 'skipped-in-flight' || e.event === 'stale-in-flight')
  .map(e => `${e.event} ${e.detail}`);

test('previous run alive (real pid) → the second fire is skipped with «skipped: in-flight <runId> <age>»', async () => {
  const w = world(); const owner = await sleeper();
  try {
    w.hangNext(owner);
    const first = w.tick(1); // register-time max-wait fire: run 1 starts and stays running
    await Bun.sleep(50);
    expect(w.runs.length).toBe(1);
    const second = await w.tick(11); // max-wait fires again 10 min later
    expect(w.runs.length).toBe(1);
    expect(kinds(second)).toEqual([`skipped-in-flight skipped: in-flight ${w.runs[0]} 10m`]);
    w.releaseAll(); await first;
  } finally { w.releaseAll(); w.close(); }
});

test('previous run dead (pid gone) → a new run starts on the next tick, and the held edge is not lost', async () => {
  const w = world(); const owner = await sleeper();
  try {
    w.hangNext(owner);
    const first = w.tick(1);
    await Bun.sleep(50);
    expect(kinds(await w.tick(11))).toEqual([`skipped-in-flight skipped: in-flight ${w.runs[0]} 10m`]);
    await owner.kill(); // the runner died mid-run (its fire row still says running)
    const third = await w.tick(13);
    expect(kinds(third)).toEqual([]);
    expect(w.runs.length).toBe(2);
    w.releaseAll(); await first;
  } finally { w.releaseAll(); w.close(); }
});

test('previous run alive past 2 × goal_deadline_min (45 → 90 min) → stale: new run + one stale-in-flight event', async () => {
  const w = world(); const owner = await sleeper();
  try {
    w.hangNext(owner);
    const first = w.tick(1);
    await Bun.sleep(50);
    const stale = await w.tick(92); // 91 min after the run started
    expect(kinds(stale)).toEqual([`stale-in-flight stale: in-flight ${w.runs[0]} 1h31m > 1h30m (2 × goal_deadline 45m) — new run allowed`]);
    expect(w.runs.length).toBe(2);
    w.releaseAll(); await first;
  } finally { w.releaseAll(); w.close(); }
});
