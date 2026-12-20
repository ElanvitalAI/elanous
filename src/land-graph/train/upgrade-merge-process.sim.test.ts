// RAIL-WAIT-TRAIN-MERGE-IDLE — the merge is a REAL spawned process here (live.ts `landMergeLocked` → `sh` → a script), not a fake port.
// 1 upgrade seen mid-merge: the merge child is never signalled · it exits 0 · runLandTrain lands the car (landed 1 · sentBack 0 ·
//   refused 0) · the serve restarts only after the merge's own `done` mark.
// 2 the 12-15 failure: the same merge cut by a swap (its process group gets SIGTERM, the script exits rc=1) → `landHeld(…,1)` is false →
//   refused 1 · sentBack 0 · nothing landed — what arm 1 exists to prevent.
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyTrainResult, runLandTrain, type TrainPorts } from './body.js';
import { landMergeLocked } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { parseQueue, serveQueue, type QueueLine } from './queue.js';

const policyText = readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8');
const head = 'b'.repeat(40);
const car = (pr: number) => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `${pr}-${head.slice(0, 12)}-aws2` });
const until = async (ok: () => boolean, ms = 8000) => { for (let i = 0; i < ms / 10 && !ok(); i++) await Bun.sleep(10); return ok(); };

function fixture(ticks: number, gated = false) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-proc-'));
  const mark = (n: string) => join(dir, n);
  const script = join(dir, 'land.sh');
  // «merge»: marks start, works ticks×0.1 s, marks done, exit 0 · SIGTERM → exit 1 (the rc=1 of 12-15 #45363)
  writeFileSync(script, `#!/bin/sh
trap 'echo "STOP merge killed mid-way"; touch "${mark('killed')}"; exit 1' TERM
echo "OK batch-preflight"
echo $$ > "${mark(`pid.$1`)}"
touch "${mark(`start.$1`)}"
${gated ? `while [ ! -f "${mark('release')}" ]; do sleep 0.02; done` : ''}
i=0; while [ $i -lt ${ticks} ]; do sleep 0.1; i=$((i+1)); done
touch "${mark(`done.$1`)}"
exit 0
`, { mode: 0o755 });
  return { dir, mark, script, lock: join(dir, 'land.lk') };
}

function ports(f: ReturnType<typeof fixture>): TrainPorts {
  return {
    now: () => Date.now(), async main() { return 'm0'; },
    async build(main, cars) { return { commit: `${main}+h`, merged: [...cars], conflicts: [] }; },
    async check() { return { verdict: 'green', detail: 'green' }; },
    async land(c) { return landMergeLocked({ lockFile: f.lock, argv: ['sh', f.script, String(c.pr)], env: process.env, timeoutMs: 20_000, retryMs: 10, killGraceMs: 500 }); },
    ledger: () => {}, predictor: () => ({ cars: {}, paths: {} }),
  };
}

async function serve(f: ReturnType<typeof fixture>, onMerging: () => Promise<void> | void) {
  const policy = parseLandTrainPolicy(policyText);
  policy.intake = { ...policy.intake, workers: 1, idleSec: 0.01 };
  const outcomes: { landed: number; sentBack: number; refused: number }[] = [];
  let lines: QueueLine[] = parseQueue('1|p1\n');
  let asked = false; let restartSawDone: boolean | null = null;
  const root = join(f.dir, 'train');
  const served = serveQueue({
    ledger: () => {}, wait: (ms) => Bun.sleep(ms),
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((q) => !prs.includes(q.pr)); }, requeue: (x) => { lines = [...x, ...lines]; } },
    resolve: async (prs) => ({ cars: prs.map(car), skipped: [] }),
    runTrain: async (cars) => {
      const r = await runLandTrain(cars, ports(f), policy, { root });
      outcomes.push({ landed: r.landed.length, sentBack: r.sentBack.length, refused: r.refused.length });
      return { ...emptyTrainResult(), ...r };
    },
    upgrade: { pending: () => (asked ? { from: 'old', to: 'new' } : null), restart: () => { restartSawDone = existsSync(f.mark('done.1')); } },
  }, policy);
  expect(await until(() => existsSync(f.mark('start.1')))).toBe(true);
  asked = true;
  await onMerging();
  await served;
  // set inside the restart callback — widen past TS's closure narrowing to `null`
  return { outcomes, restartSawDone: restartSawDone as boolean | null, queue: lines.map((q) => q.pr) };
}

test('upgrade seen mid-merge: the spawned merge finishes, car lands, sentBack 0, restart only after the merge is done', async () => {
  const f = fixture(8);
  try {
    const r = await serve(f, async () => { await Bun.sleep(150); expect(existsSync(f.mark('done.1'))).toBe(false); });
    expect(existsSync(f.mark('killed'))).toBe(false);
    expect(existsSync(f.mark('done.1'))).toBe(true);
    expect(r.outcomes).toEqual([{ landed: 1, sentBack: 0, refused: 0 }]);
    expect(r.restartSawDone).toBe(true);
    expect(r.queue).toEqual([]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}, 30_000);

test('historical rc=1: a merge cut by the swap exits 1 → refused 1 · sentBack 0 · nothing landed (what the wait prevents)', async () => {
  const f = fixture(30);
  try {
    const r = await serve(f, async () => {
      process.kill(-Number(readFileSync(f.mark('pid.1'), 'utf8').trim()), 'SIGTERM'); // the rail swaps the install under a merge that is not waited for
    });
    expect(existsSync(f.mark('killed'))).toBe(true);
    expect(existsSync(f.mark('done.1'))).toBe(false);
    expect(r.outcomes).toEqual([{ landed: 0, sentBack: 0, refused: 1 }]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}, 30_000);

// The holder is a real separate worker, not this test process. Kill only that worker,
// then race a successor against the still-running detached merge.
test('SIGKILL worker: zsh landing child with external sleep retains flock until it exits', async () => {
  const f = fixture(20);
  const workerFile = join(f.dir, 'worker.ts');
  const live = join(import.meta.dir, 'live.ts');
  const workerBound = { timeoutMs: 15_000, retryMs: 10 }; // 출처: #47397 — the worker's merge bound; the sibling waits on it
  writeFileSync(workerFile, `import { landMergeLocked } from ${JSON.stringify(live)};
await landMergeLocked({ lockFile: ${JSON.stringify(f.lock)}, argv: ['/bin/zsh', ${JSON.stringify(f.script)}, '1'], env: process.env, timeoutMs: ${workerBound.timeoutMs}, retryMs: ${workerBound.retryMs} });`);
  const worker = spawn(process.execPath, [workerFile], { stdio: 'ignore' });
  try {
    expect(await until(() => existsSync(f.mark('start.1')))).toBe(true);
    worker.kill('SIGKILL');
    await new Promise<void>((resolve) => worker.once('exit', () => resolve()));
    const blocked = await landMergeLocked({ lockFile: f.lock, argv: ['sh', f.script, '2'], env: process.env, timeoutMs: 300, retryMs: 10 });
    expect(blocked.held).toBe(true);
    expect(existsSync(f.mark('start.2'))).toBe(false);
    expect(await until(() => existsSync(f.mark('done.1')))).toBe(true);
    const after = await landMergeLocked({ lockFile: f.lock, argv: ['sh', f.script, '2'], env: process.env, timeoutMs: 10000, retryMs: 10 });
    expect(after.landed).toBe(true);
    expect(existsSync(f.mark('done.2'))).toBe(true);
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
    rmSync(f.dir, { recursive: true, force: true });
  }
}, 30000);

test('two real merge children serialize while an install upgrade drains both before restart', async () => {
  const f = fixture(0, true);
  const policy = parseLandTrainPolicy(policyText);
  policy.intake = { ...policy.intake, workers: 2, idleSec: 0.01 };
  policy.train = { ...policy.train, minCars: 1, maxCars: 1 };
  let lines: QueueLine[] = parseQueue('1|p1\n2|p1\n');
  let upgrade = false;
  let restartSawBothDone = false;
  let resolveCount = 0;
  const outcomes: number[] = [];
  try {
    const served = serveQueue({
      ledger: () => {}, wait: (ms) => Bun.sleep(ms),
      queue: { read: () => lines, take: (prs) => { lines = lines.filter((q) => !prs.includes(q.pr)); }, requeue: (items) => { lines = [...items, ...lines]; } },
      resolve: async (prs) => { resolveCount++; return { cars: prs.map(car), skipped: [] }; },
      runTrain: async (cars) => { const result = await runLandTrain(cars, ports(f), policy, { root: join(f.dir, 'train') }); outcomes.push(...result.landed.map((x) => x.pr)); return { ...emptyTrainResult(), ...result }; },
      upgrade: { pending: () => upgrade ? { from: 'old', to: 'new' } : null, restart: () => { restartSawBothDone = existsSync(f.mark('done.1')) && existsSync(f.mark('done.2')); } },
    }, policy);
    // Either build can finish first. Hold the winning child inside the lock until the upgrade is pending.
    const started = (pr: number) => existsSync(f.mark(`start.${pr}`));
    expect(await until(() => (started(1) || started(2)) && resolveCount >= 2)).toBe(true);
    const first = started(1) ? 1 : 2;
    const second = first === 1 ? 2 : 1;
    upgrade = true;
    await Bun.sleep(150);
    expect(started(second)).toBe(false);
    expect(restartSawBothDone).toBe(false);
    writeFileSync(f.mark('release'), '');
    expect(await until(() => started(second))).toBe(true);
    expect(existsSync(f.mark(`done.${first}`))).toBe(true);
    await served;
    expect(outcomes.sort()).toEqual([1, 2]);
    expect(restartSawBothDone).toBe(true);
    expect(lines).toEqual([]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}, 30_000);
