// TRAIN-SERVE-STALL-WATCHDOG (TRAIN-WORKER-NETWORK-HANG · 12-10 05:47 KST HQ Wi-Fi drop): one serve await never settled for 2h8m —
// no socket · no child · 0 lands. Scene: an await that never settles is injected into the serve loop → the watchdog sees no beat for
// intake.stall_sec with no train in flight → `train.serve-stall` row → exit hook (live: exit 75 → launchd) → a fresh serve over the
// same queue file lands every car (0 lost). Healthy loops (slow waits · a long train in flight) never trip it.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from './plan.js';
import { parseQueue, serveQueue, type QueueLine, type ServeDeps } from './queue.js';

const live = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const fast: LandTrainPolicy = { ...live, intake: { ...live.intake, stallSec: 0.2 } };

const car = (pr: number): Car => ({ pr, head: pr.toString(16).padStart(40, 'a'), files: [`src/stall-${pr}.ts`], changedLines: 1,
  priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });
const never = new Promise<never>(() => {});
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function world(queue: string) {
  const file = { lines: parseQueue(queue) };
  const store = {
    read: () => file.lines,
    take: (prs: readonly number[]) => { file.lines = file.lines.filter(({ pr }) => !prs.includes(pr)); },
    requeue: (back: readonly QueueLine[]) => { file.lines = [...back, ...file.lines]; },
  };
  const landed: number[] = [];
  const events: Record<string, unknown>[] = [];
  const runTrain = async (cars: readonly Car[]) => {
    const r = emptyTrainResult(); r.status = 'done';
    for (const c of cars) { r.landed.push({ pr: c.pr, head: c.head, train: 1 }); landed.push(c.pr); }
    return r;
  };
  return { file, store, landed, events, runTrain };
}

test('an await that never settles → serve-stall row → exit hook · the restarted serve lands every queued car (0 lost)', async () => {
  const w = world('44901\n44902|p1 green-intake\n44903');
  let resolves = 0;
  let stalled: Record<string, unknown> | undefined;
  const stalledSeen = new Promise<void>((done) => {
    const deps: ServeDeps = {
      queue: w.store, ledger: (e) => { w.events.push(e); }, runTrain: w.runTrain, wait: () => sleep(5),
      // the first pick resolves (44901 boards and lands) · every later resolve hangs like the 05:47 GitHub/git read
      resolve: async (prs) => (++resolves === 1 ? { cars: [car(prs[0]!)], skipped: [] } : never),
      onStall: (row) => { stalled = row; done(); },
    };
    void serveQueue(deps, { ...fast, intake: { ...fast.intake, window: 1 } });
  });
  await stalledSeen;
  expect(stalled).toMatchObject({ event: 'train.serve-stall', stage: 'pick', stallSec: 0.2 });
  expect(Number(stalled!.quietSec)).toBeGreaterThanOrEqual(0);
  expect(w.events.filter((e) => e.event === 'train.serve-stall')).toHaveLength(1);
  expect(w.landed).toEqual([44901]);
  // nothing the stuck pick saw left the queue file
  expect(w.file.lines.map((l) => l.pr)).toEqual([44902, 44903]);

  // launchd restart: a fresh serve over the same queue file
  const restarted = await serveQueue({
    queue: w.store, ledger: (e) => { w.events.push(e); }, runTrain: w.runTrain, wait: async () => {},
    resolve: async (prs) => ({ cars: prs.map(car), skipped: [] }),
    stop: () => w.file.lines.length === 0,
    onStall: () => { throw new Error('a healthy serve must not stall'); },
  }, fast);
  expect(restarted.landed.sort()).toEqual([44902, 44903]);
  expect(w.landed.sort()).toEqual([44901, 44902, 44903]);
});

test('a hung unpark (resolve of parked cars) is a stall too · the stage names it', async () => {
  const w = world('44910');
  let first = true;
  const row = await new Promise<Record<string, unknown>>((done) => {
    void serveQueue({
      queue: w.store, ledger: (e) => { w.events.push(e); }, wait: () => sleep(5),
      // the car is sent back parked (needs-merge) · the next unpark resolve hangs
      runTrain: async (cars) => { const r = emptyTrainResult(); r.status = 'done'; r.sentBack.push({ pr: cars[0]!.pr, why: 'conflict', park: { head: cars[0]!.head } }); return r; },
      resolve: async (prs) => { if (first) { first = false; return { cars: prs.map(car), skipped: [] }; } return never; },
      onStall: done,
    }, fast);
  });
  expect(row).toMatchObject({ event: 'train.serve-stall', stage: 'unpark' });
  // the parked car is still a line in the queue file — a restart sees it
  expect(w.file.lines.map((l) => l.pr)).toEqual([44910]);
});

test('healthy loops never trip it: idle waits beat · a long train in flight is not a stall', async () => {
  const w = world('44920');
  let stalls = 0;
  const sum = await serveQueue({
    queue: w.store, ledger: (e) => { w.events.push(e); }, wait: () => sleep(20),
    resolve: async (prs) => ({ cars: prs.map(car), skipped: [] }),
    // the train runs 3× stall_sec — in flight, so the watchdog waits
    runTrain: async (cars) => { await sleep(600); return w.runTrain(cars); },
    stop: () => w.landed.length === 1,
    onStall: () => { stalls++; },
  }, fast);
  expect(sum.landed).toEqual([44920]);
  expect(stalls).toBe(0);
  expect(w.events.some((e) => e.event === 'train.serve-stall')).toBe(false);
});

test('policy: stall_sec is read from land-train.yaml · 0 turns it off', () => {
  expect(live.intake.stallSec).toBe(900);
  const off = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8').replace(/stall_sec: \d+/, 'stall_sec: 0'));
  expect(off.intake.stallSec).toBeUndefined();
});

test('real worker preserves its parked queue and exits 75 after an infinite await', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-stall-'));
  try {
    const queuePath = join(dir, 'queue.json');
    const ledgerPath = join(dir, 'ledger.jsonl');
    const code = String.raw`
      import { writeFileSync, appendFileSync } from 'node:fs';
      import { serveQueue } from ${JSON.stringify(new URL('./queue.ts', import.meta.url).href)};
      import { parseLandTrainPolicy } from ${JSON.stringify(new URL('./plan.ts', import.meta.url).href)};
      const queuePath = ${JSON.stringify(queuePath)}, ledgerPath = ${JSON.stringify(ledgerPath)};
      let lines = [{ pr: 91, note: 'p0 operator-memo' }];
      const save = () => writeFileSync(queuePath, JSON.stringify(lines));
      save();
      const queue = {
        read: () => lines.slice(),
        take: (prs) => { lines = lines.filter(l => !prs.includes(l.pr)); save(); },
        requeue: (back) => { lines = [...back, ...lines]; save(); },
      };
      const car = { pr: 91, head: 'abc123', base: 'main', files: ['a.ts'], p: 0.99, receipt: 'r' };
      let calls = 0;
      const policy = parseLandTrainPolicy(require('node:fs').readFileSync('graphs/policies/land-train.yaml', 'utf8'));
      policy.intake.workers = 1; policy.intake.idleSec = 0.05; policy.intake.stallSec = 0.2;
      // The production watchdog is unref'd; model a worker with another live handle.
      setInterval(() => {}, 1000);
      serveQueue({ queue, ledger: row => appendFileSync(ledgerPath, JSON.stringify(row) + '\n'),
        resolve: async () => ++calls === 1 ? { cars: [car], skipped: [] } : await new Promise(() => {}),
        runTrain: async () => ({ status: 'done', landed: [], culprits: [], refused: [],
          sentBack: [{ pr: 91, why: 'await review', park: { head: 'abc123' } }], rounds: 1, checks: [] }),
        wait: ms => new Promise(r => setTimeout(r, ms)) }, policy);
    `;
    const child = Bun.spawnSync({ cmd: [process.execPath, '-e', code], timeout: 5000, stdout: 'pipe', stderr: 'pipe' });
    if (child.exitCode !== 75) throw new Error(`worker exit ${child.exitCode}: ${child.stderr.toString()}`);
    const lines = JSON.parse(readFileSync(queuePath, 'utf8')) as { pr: number; note: string }[];
    expect(lines.map(l => l.pr)).toEqual([91]);
    expect(lines[0]!.note).toContain('operator-memo');
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.filter(row => row.event === 'train.serve-stall')).toHaveLength(1);
    expect(rows.find(row => row.event === 'train.serve-stall').stage).toBe('unpark');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('synchronous green sweep exceeding stall exits 75 and preserves queue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-scan-'));
  try {
    const queuePath = join(dir, 'queue');
    const ledgerPath = join(dir, 'ledger');
    const code = `
      import { writeFileSync, appendFileSync } from 'node:fs';
      import { serveQueue } from ${JSON.stringify(new URL('./queue.ts', import.meta.url).href)};
      import { parseLandTrainPolicy } from ${JSON.stringify(new URL('./plan.ts', import.meta.url).href)};
      const queuePath = ${JSON.stringify(queuePath)}, ledgerPath = ${JSON.stringify(ledgerPath)};
      writeFileSync(queuePath, '91|memo\\n');
      const policy = parseLandTrainPolicy(require('node:fs').readFileSync('graphs/policies/land-train.yaml', 'utf8'));
      policy.intake.stallSec = 0.2;
      const until = Date.now() + policy.intake.stallSec * 2000;
      await serveQueue({ queue: { read: () => [{pr: 91, note:'memo'}], take: () => {}, requeue: () => {} },
        ledger: row => appendFileSync(ledgerPath, JSON.stringify(row) + '\\n'),
        greenIntake: async () => { while (Date.now() < until) {} },
        resolve: async () => ({cars: [], skipped: []}), runTrain: async () => { throw Error('unexpected'); },
        wait: async () => {}, stop: () => true }, policy);
    `;
    const child = Bun.spawnSync({ cmd: [process.execPath, '-e', code], timeout: 5000, stdout: 'pipe', stderr: 'pipe' });
    expect(child.exitCode).toBe(75);
    expect(readFileSync(queuePath, 'utf8')).toBe('91|memo\n');
    expect(readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.event === 'train.serve-stall')).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function synchronousSweepFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'train-scan-live-'));
  const ledgerPath = join(dir, 'ledger');
  const queuePath = join(dir, 'queue');
  const version = 'fixture';
  const entryDir = join(dir, 'versions', version, 'node_modules', 'elanous', 'src', 'land-graph', 'train');
  mkdirSync(entryDir, { recursive: true });
  const entry = join(entryDir, 'upgrade-worker.ts');
  writeFileSync(queuePath, '91|memo\n');
  const code = `
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    import { serveQueue } from ${JSON.stringify(new URL('./queue.ts', import.meta.url).href)};
    import { superviseTrainServe, trainWorker } from ${JSON.stringify(new URL('./upgrade-handoff.ts', import.meta.url).href)};
    import { parseLandTrainPolicy } from ${JSON.stringify(new URL('./plan.ts', import.meta.url).href)};
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    policy.intake.stallSec = ${fast.intake.stallSec};
    const ledger = row => appendFileSync(${JSON.stringify(ledgerPath)}, JSON.stringify(row) + '\\n');
    if (!process.send) {
      process.exit(await superviseTrainServe({ lock: ${JSON.stringify(queuePath + '.serve.lk')},
        versions: ${JSON.stringify(join(dir, 'versions'))}, runningDir: ${JSON.stringify(version)}, runningId: ${JSON.stringify(version)},
        args: [], startupTimeoutMs: 5000, handoffTimeoutMs: 5000, preserveCleanExit: true, stallSec: policy.intake.stallSec,
        requeueStalled: back => { if (back.length) writeFileSync(${JSON.stringify(queuePath)}, back.map(l => l.pr + '|' + l.note).join('\\n') + '\\n'); }, ledger }));
    }
    const handoff = trainWorker({ identity: ${JSON.stringify(version)}, installed: () => undefined, retryMs: 1000, ledger });
    await handoff.ready;
    if (process.env.FIXTURE_READY) writeFileSync(process.env.FIXTURE_READY, 'ready');
    let sweeps = 0;
    const car = { pr: 91, head: 'abc123', files: ['a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true };
    await serveQueue({ handoff,
      queue: { read: () => readFileSync(${JSON.stringify(queuePath)}, 'utf8').trim() ? [{ pr: 91, note: 'memo' }] : [],
        take: () => writeFileSync(${JSON.stringify(queuePath)}, ''),
        requeue: back => { if (back.length) writeFileSync(${JSON.stringify(queuePath)}, back.map(l => l.pr + '|' + l.note).join('\\n') + '\\n'); } }, ledger,
      greenIntake: async () => {
        if (process.env.FIXTURE_FAST) { const end = Date.now() + policy.intake.stallSec * 500; while (Date.now() < end) {} return; }
        if (++sweeps > (process.env.FIXTURE_SECOND ? 1 : 3)) { const end = Date.now() + policy.intake.stallSec * 10000; while (Date.now() < end) {} }
      },
      resolve: async () => ({ cars: [car], skipped: [] }),
      runTrain: async () => ({ status: 'done', landed: [], culprits: [], refused: [], sentBack: [{ pr: 91, why: 'review', park: { head: car.head } }], rounds: 1, checks: [] }),
      wait: async () => {}, stop: () => Boolean(process.env.FIXTURE_FAST),
    }, policy);
    if (process.env.FIXTURE_FAST) await new Promise(resolve => setTimeout(resolve, policy.intake.stallSec * 1500));
    process.exit(0);
  `;
  writeFileSync(entry, code);
  return { dir, entry, ledgerPath, queuePath };
}

// Bound worker startup separately from the unchanged watchdog exit bound.
async function waitSweepReady(path: string) {
  const deadline = Date.now() + 5000;
  while (!existsSync(path) && Date.now() < deadline) await sleep(10);
  expect(existsSync(path)).toBe(true);
}

test('a healthy synchronous green sweep does not trip the watchdog', async () => {
  const { dir, entry, ledgerPath, queuePath } = synchronousSweepFixture();
  const healthy = Bun.spawn([process.execPath, entry], { env: { ...process.env, FIXTURE_FAST: '1' }, stdout: 'pipe', stderr: 'pipe' });
  try {
    const healthyExit = await healthy.exited;
    if (healthyExit !== 0) throw new Error(`healthy exit ${healthyExit}: ${await new Response(healthy.stderr).text()} ledger=${readFileSync(ledgerPath, 'utf8')}`);
    expect(healthyExit).toBe(0);
    expect(readFileSync(queuePath, 'utf8')).toBe('91|memo · parked: review\n');
    expect(readFileSync(ledgerPath, 'utf8')).not.toContain('train.serve-stall');
  } finally { healthy.kill(); await healthy.exited; rmSync(dir, { recursive: true, force: true }); }
});

test('watchdog interrupts a synchronous green sweep before it returns', async () => {
  const { dir, entry, ledgerPath, queuePath } = synchronousSweepFixture();
  writeFileSync(ledgerPath, '');
  const secondReady = join(dir, 'second-ready');
  const second = Bun.spawn([process.execPath, entry], { env: { ...process.env, FIXTURE_SECOND: '1', FIXTURE_READY: secondReady }, stdout: 'pipe', stderr: 'pipe' });
  try {
    await waitSweepReady(secondReady);
    const secondExit = await Promise.race([second.exited, sleep(fast.intake.stallSec! * 5000).then(() => null)]);
    expect(secondExit).toBe(75);
    expect(readFileSync(queuePath, 'utf8')).toBe('91|memo\n');
    expect(readFileSync(ledgerPath, 'utf8').split('\n').filter(line => line.includes('train.serve-stall'))).toHaveLength(1);
  } finally { second.kill(); await second.exited; rmSync(dir, { recursive: true, force: true }); }
});

test('watchdog interrupts a later synchronous green sweep without losing the queue', async () => {
  const { dir, entry, ledgerPath, queuePath } = synchronousSweepFixture();
  writeFileSync(ledgerPath, '');
  const childReady = join(dir, 'child-ready');
  const child = Bun.spawn([process.execPath, entry], { env: { ...process.env, FIXTURE_READY: childReady }, stdout: 'pipe', stderr: 'pipe' });
  try {
    await waitSweepReady(childReady);
    const exit = await Promise.race([child.exited, sleep(fast.intake.stallSec! * 5000).then(() => null)]);
    if (exit !== 75) throw new Error(`exit ${exit} · queue ${readFileSync(queuePath, 'utf8')} · ledger ${readFileSync(ledgerPath, 'utf8')}`);
    expect(exit).toBe(75);
    expect(readFileSync(queuePath, 'utf8')).toContain('91|memo');
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.filter(row => row.event === 'train.serve-stall')).toHaveLength(1);
    expect(rows.find(row => row.event === 'train.serve-stall').requeued).toEqual([]);
  } finally {
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
});
