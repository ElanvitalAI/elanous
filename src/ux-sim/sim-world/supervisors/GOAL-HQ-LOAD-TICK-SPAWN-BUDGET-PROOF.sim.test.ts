import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickDeps, liveTickLockProcess } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type RowIsolateDeps } from '../../../loops/trigger-registry.js';
import { finishLaunch } from '../../../loops/trigger-launch.js';
import { readIsolation, recordInProcessDurations } from '../../../loops/trigger-row-isolate.js';
import { acquireTickLock, tickLockPath } from '../../../loops/trigger-tick-guard.js';
import { idleCpuObserver, tickLoadPolicy } from '../../../loops/tick-load.js';
import { spawnTick, stopTick, tickAlive } from '../../../loops/tick-process.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

function scene(n: number, isolated = 0) {
  const root = mkdtempSync(join(tmpdir(), 'tick-budget-'));
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const alive = new Set<number>();
  let now = Date.parse('2026-12-20T01:50:00Z'), pid = 1000, peak = 0;
  const launch = async () => {
    alive.add(++pid);
    peak = Math.max(peak, alive.size);
    return { pid, pidStartedAt: new Date(now).toISOString() };
  };
  const isolate: RowIsolateDeps = {
    // Source: #44264 — scaled isolation scene with one strike and a five-minute child timeout.
    policy: { budgetMs: 60000, quarantineAfter: 1, releaseAfter: 2, childTimeoutMs: 300000 },
    alive: id => alive.has(id), launch, stop: id => { alive.delete(id); return 'stopped'; },
  };
  const deps = tickDeps({ now: () => new Date(now), isolate, postCard: async () => 'card',
    launcher: { root, timeouts: { hqMax: 100, defaultSec: 300, perGraph: {}, lagWarnSec: 60, deferSec: 30 },
      start: launch, alive: isolate.alive, stop: isolate.stop } }, root, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
  for (let i = 0; i < n; i++) {
    const graphId = 'sim-' + i, file = 'graphs/triggers/' + graphId + '.yaml';
    writeFileSync(join(root, file), 'graph_id: ' + graphId);
    registerTrigger(db, { graphId, file, owner: graphId, cron: '* * * * *', timeZone: 'UTC',
      // Source: #41669 — two-attempt nonblocking trigger fixture.
      goal: { kind: 'file-mtime', path: '{stateRoot}/goal' }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30],
      cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(now - 60000) });
    if (i < isolated) recordInProcessDurations(db, new Map([[graphId, 100000]]), isolate.policy, new Date(now).toISOString());
  }
  return { db, root, deps, isolate, alive, peak: () => peak, advance: (ms: number) => { now += ms; },
    tick: () => tickTriggers(db, deps) };
}

// The shipped ordinary limit: max_children less the slots its from_ordinary shares take.
const { max: FLOOR } = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' });
for (const isolated of [0, 3, 30]) test(`30 simultaneous fires, ${isolated} isolated, the ordinary slots shared across lanes`, async () => {
  const w = scene(30, isolated);
  const first = await w.tick();
  expect(w.peak()).toBe(FLOOR);
  expect(first.filter(e => e.event === 'deferred')).toHaveLength(30 - FLOOR);
  w.advance(60000);
  const second = await w.tick();
  expect(second.filter(e => e.detail === 'skipped: previous tick running')).toHaveLength(FLOOR);
  expect(w.peak()).toBe(FLOOR);
  w.alive.clear();
  w.advance(60000);
  await w.tick();
  expect(w.alive.size).toBe(FLOOR);
}, 30000);

test('isolated-slots-self-starvation: the owners run their graphs and the next wave progresses', async () => {
  const w = scene(10, 10);
  const ran = new Set<string>();
  for (const wave of [1, 2]) {
    w.advance(60000);
    const handoffs = (await w.tick()).filter(e => e.event === 'row-isolate-launched');
    expect(handoffs).toHaveLength(FLOOR);
    const owners = readIsolation(w.db);
    // Keep all wrappers AND their detached runners alive throughout admission.
    for (const { graphId } of handoffs) {
      const child = openTriggerRegistry(w.root);
      try {
        const isolate = { ...w.isolate, selfPid: owners.get(graphId)!.childPid! };
        const events = await tickTriggers(child, { ...w.deps, isolate }, { only: graphId });
        if (events.some(e => e.event === 'launched')) ran.add(graphId);
      } finally { child.close(); }
    }
    expect(ran.size).toBe(wave * FLOOR);
    expect(w.alive.size).toBe(2 * FLOOR);
    expect((await w.tick()).some(e => e.event === 'row-isolate-launched')).toBe(false);
    w.alive.clear();
  }
});

test('completed-before-pid-record: a live group holds the slot across early completion', async () => {
  const w = scene(2);
  w.deps.tickLimit = 1;
  const other = openTriggerRegistry(w.root);
  cleanup.push(() => other.close());
  const launcher = w.deps.launcher!;
  const start = launcher.start;
  let blocked = false;
  launcher.start = async row => {
    launcher.start = start;
    const proc = await start(row);
    if (!finishLaunch(other, row.runId, 'done', w.deps.now().toISOString())) throw new Error('completion failed');
    const overlap = await tickTriggers(other, w.deps, { only: 'sim-1' });
    blocked = overlap.some(e => e.event === 'deferred' && e.detail?.includes('1/1 children'));
    return proc;
  };
  const first = await tickTriggers(w.db, w.deps, { only: 'sim-0' });
  expect(first.some(e => e.event === 'launched')).toBe(true);
  expect(w.peak()).toBe(1);
  expect(blocked).toBe(true);
  const retry = () => tickTriggers(other, w.deps, { only: 'sim-1' });
  expect((await retry()).some(e => e.event === 'deferred')).toBe(true);
  w.alive.clear();
  expect((await retry()).some(e => e.event === 'launched')).toBe(true);
  expect(w.peak()).toBe(1);
});

test('an overlapping --only connection counts a pending spawn before its PID arrives', async () => {
  const w = scene(2);
  w.deps.tickLimit = 1;
  const launcher = w.deps.launcher!;
  const start = launcher.start;
  let unblock!: () => void, entered!: () => void;
  const pending = new Promise<void>(resolve => { unblock = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  launcher.start = async row => { launcher.start = start; entered(); await pending; return start(row); };
  const other = openTriggerRegistry(w.root);
  const first = w.tick();
  await started;
  try {
    const events = await tickTriggers(other, w.deps, { only: 'sim-1' });
    expect(events.some(e => e.event === 'deferred' && e.detail?.includes('1/1 children'))).toBe(true);
  } finally { unblock(); other.close(); await first; }
  expect(w.peak()).toBe(1);
});

test('unreadable or out-of-range budget stays finite', async () => {
  const w = scene(3);
  w.deps.tickLimit = tickLoadPolicy(() => { throw new Error('unreadable'); }).max;
  await w.tick();
  expect(w.peak()).toBe(1);
  expect(tickLoadPolicy(() => 'max_children: -1').max).toBe(1);
  expect(tickLoadPolicy(() => 'max_children: 999999').max).toBe(64);
});

test('failure returns a slot in the same pass, timeout retains it until confirmed dead', async () => {
  const w = scene(3, 3);
  w.deps.tickLimit = 1;
  const launch = w.isolate.launch;
  w.isolate.launch = async id => { w.isolate.launch = launch; throw new Error('spawn ' + id); };
  w.deps.launcher = undefined;
  w.deps.runGraph = async (_, __, runId) => ({ status: 'done', runId });
  expect((await w.tick()).some(e => e.event === 'row-isolate-error')).toBe(true);
  expect(w.alive.size).toBe(1);
  const stop = w.isolate.stop;
  w.isolate.stop = () => 'still busy';
  w.advance(300001);
  expect((await w.tick()).some(e => e.event === 'row-isolate-timeout')).toBe(true);
  expect(w.peak()).toBe(1);
  w.isolate.stop = stop;
  await w.tick();
  expect(w.alive.has(1001)).toBe(false);
  expect(w.alive.size).toBe(1);
});

test('Windows uses positive PID liveness with the same slot counter', async () => {
  const w = scene(2, 2);
  w.deps.tickLimit = 1;
  w.isolate.alive = (pid, at) => tickAlive(pid, at, 'win32', id => w.alive.has(id));
  await w.tick();
  expect((await w.tick()).filter(e => e.event === 'skipped-in-flight')).toHaveLength(1);
  expect(w.peak()).toBe(1);
});

for (const kind of ['side', 'loop view'] as const) test(kind + ' reports one hot idle episode and resets on attach or cooling', () => {
  const rows: object[] = [];
  const observe = idleCpuObserver(kind, tickLoadPolicy(), row => rows.push(row));
  let micros = 0;
  for (let age = 0; age <= 1200; age += 30) {
    observe(age, micros += age === 600 ? 0 : 6000000, age === 300);
    if (age < 900) expect(rows).toHaveLength(0);
  }
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind, owner: 'guardian', pid: process.pid, ageSec: 900, cpuPercent: 20 });
});

// A real session leader, orphan group and blocking CPU loop. The lock is
// open in this process while the child enumerates its inherited descriptors.
for (const fork of [false, true]) test.skipIf(process.platform !== 'linux')(
  fork ? 'double fork holds group slot past leader exit' : 'setsid busy tick holds slot until timeout, no lock fd',
  async () => {
    const w = scene(2, 2);
    w.deps.tickLimit = 1;
    const now = new Date();
    const lock = acquireTickLock(w.root, { now, self: { pid: process.pid, pidStartedAt: null, at: now.toISOString() },
      proc: liveTickLockProcess(), policy: { lockStaleSec: 600 } });
    if (!lock.acquired) throw new Error(lock.why);
    cleanup.push(lock.release);
    const file = join(w.root, 'ready');
    const script = `import os, time, sys
if sys.argv[2] == 'true':
    if os.fork(): os._exit(0)
    if os.fork(): os._exit(0)
with open(sys.argv[1], 'w') as out:
    print(os.getsid(0), os.getpgrp(), os.getpid(), file=out)
    for fd in os.listdir('/proc/self/fd'):
        print(os.path.realpath('/proc/self/fd/' + fd), file=out)
end = time.monotonic() + 10
while time.monotonic() < end: pass`;
    let starts = 0;
    w.isolate.alive = tickAlive;
    w.isolate.stop = stopTick;
    w.isolate.launch = async () => {
      mkdirSync(join(w.root, 'bin'), { recursive: true });
      writeFileSync(join(w.root, 'bin/elanous.mjs'), `
        import { readdirSync, realpathSync, writeFileSync } from 'node:fs';
        const paths = readdirSync('/proc/self/fd').map(fd => { try { return realpathSync('/proc/self/fd/' + fd); } catch { return ''; } });
        writeFileSync('fds', paths.join('\\n'));
        Bun.spawnSync(['python3', '-c', ${JSON.stringify(script)}, 'ready', '${fork}'], { stdio: ['ignore','ignore','ignore'] });
      `);
      const { pid, pidStartedAt } = await spawnTick(w.root, w.root, ['tick', '--only', 'sim']);
      w.advance(Date.parse(pidStartedAt) - w.deps.now().getTime());
      cleanup.push(() => { stopTick(pid, pidStartedAt); });
      starts++;

      for (let i = 0; i < 100; i++) {
        try { if (readFileSync(file, 'utf8').includes('\n')) break; } catch {}
        await Bun.sleep(10);
      }
      return { pid, pidStartedAt };
    };
    const first = await w.tick();
    const pid = Number(first.find(e => e.event === 'row-isolate-launched')?.detail?.split(' ')[3]);
    const facts = readFileSync(file, 'utf8');
    expect(facts).toStartWith(pid + ' ' + pid + ' ');
    expect(readFileSync(join(w.root, 'fds'), 'utf8')).not.toContain(tickLockPath(w.root));
    if (fork) {
      for (let i = 0; i < 100 && liveTickLockProcess().startMs(pid); i++) await Bun.sleep(10);
      expect(liveTickLockProcess().startMs(pid)).toBeNull();
    }
    w.advance(299999);
    expect((await w.tick()).some(e => e.detail === 'skipped: previous tick running')).toBe(true);
    expect(starts).toBe(1);
    w.advance(2);
    expect((await w.tick()).some(e => e.event === 'row-isolate-timeout')).toBe(true);
    await Bun.sleep(100);
    await w.tick();
    expect(starts).toBe(2);
  });
