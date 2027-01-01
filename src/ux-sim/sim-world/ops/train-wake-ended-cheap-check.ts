// TRAIN-WAKE-ENDED-CHEAP-CHECK — Waiting train wakes on next tick after cheap-check ends across program replacement
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapChecks, cheapPending } from '../../../kit/gate-desk/cheap-check.js';
import { fileDeskStore, finish } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, lastCheapParks, serveQueue } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const policy = parseLandTrainPolicy(
  readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'),
);

async function runScene(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd: repo });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'sim@example.invalid');
  const commit = (path: string, content: string) => {
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, path), content);
    git('add', '.');
    git('commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('notes', 'initial');
  const makeCar = (pr: number): Car => {
    git('checkout', '-q', '--detach', base);
    const path = `src/part${pr}.ts`;
    const head = commit(path, `export const value = ${pr};`);
    const receipt = join(root, `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [path], changedLines: 1, priorRefusals: 0 };
  };
  const car5 = makeCar(5);
  const car7 = makeCar(7);
  git('checkout', '-q', 'main');
  const kinds = loadJobKinds();

  async function runScenario(pr: number, car: Car, finishBeforeRestart: boolean) {
    const dir = join(root, `pr-${pr}`);
    mkdirSync(dir, { recursive: true });
    const queueFile = join(dir, 'hq-lane.queue');
    const ledgerFile = join(dir, 'train.jsonl');
    writeFileSync(queueFile, `${pr}|\n`);
    writeFileSync(`${queueFile}.lk`, '');
    const queue = fileQueueStore(queueFile);
    const store = fileDeskStore(dir);
    let tick = 0;
    let lands = 0;
    const now = () => Date.UTC(2026, 11, 22) + tick * 30_000;
    const ledger = (event: Record<string, unknown>) => {
      appendFileSync(ledgerFile, `${JSON.stringify({ ...event, tick, at: new Date(now()).toISOString() })}\n`);
    };
    const ports: TrainPorts = {
      now,
      ledger,
      main: async () => base,
      build: async (_main, cars) => ({ commit: cars[0]!.head, merged: [...cars], conflicts: [] }),
      check: async (_commit, main, cars) => cheapChecks(store, kinds, main, cars, now(), { repo, stateRoot: dir, maxAgeMs: policy.freshness.maxGreenAgeMs }),
      land: async () => { lands++; return { landed: true, detail: 'landed', mergeSha: base }; },
      verifyReceipt: async c => ({ head: c.head, receipt: c.receipt, reviewRequired: false }),
      systemSharePct: () => 10,
    };
    const finishPendingJobs = () => {
      for (const job of store.list()) {
        if (job.status === 'queued') store.write({ ...job, status: 'running', host: 'sim-host' });
        if (job.status === 'queued' || job.status === 'running') {
          const path = join(dir, `${job.key}.json`);
          writeFileSync(path, JSON.stringify({ ...job.params, key: job.key, attempt: job.attempt, rc: 0, verdict: 'GREEN', failures: [] }));
          finish(store, job.key, job.attempt, { rc: 0, receiptPath: path }, now());
        }
      }
    };

    // Program A: boards car, submits cheap-check, parks car, then sees upgrade and exits.
    let upgradeA = false;
    const resA = await serveQueue({
      now,
      ledger,
      workers: () => 1,
      queue,
      resolve: async prs => ({ cars: prs.map(p => (p === pr ? car : car5)), skipped: [] }),
      runTrain: (cars, hooks) => runLandTrain(cars, ports, policy, { ...hooks, root: dir }),
      cheapPending: key => cheapPending(store, key),
      upgrade: {
        pending: () => (upgradeA ? { from: 'v1', to: 'v2' } : null),
        restart: () => {},
      },
      wait: () => new Promise<void>(r => setImmediate(r)),
      stop: () => {
        tick++;
        const parked = existsSync(ledgerFile) && readFileSync(ledgerFile, 'utf8').includes('"train.parked"');
        if (parked) upgradeA = true;
        return false;
      },
    }, policy);

    if (finishBeforeRestart) {
      finishPendingJobs();
    } else {
      for (const job of store.list()) {
        if (job.status === 'queued') store.write({ ...job, status: 'running', host: 'sim-host' });
      }
    }

    // Program B (replacement): restores cheap-check parks from ledger tail, waits if running, wakes on next tick when ended.
    let reboardedWhilePending = false;
    let ticksB = 0;
    await serveQueue({
      now,
      ledger,
      workers: () => 1,
      queue,
      recentCheapParks: () => lastCheapParks(existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8') : ''),
      resolve: async prs => ({ cars: prs.map(p => (p === pr ? car : car5)), skipped: [] }),
      runTrain: (cars, hooks) => {
        if (!finishBeforeRestart && ticksB === 0) reboardedWhilePending = true;
        return runLandTrain(cars, ports, policy, { ...hooks, root: dir });
      },
      cheapPending: key => cheapPending(store, key),
      wait: () => new Promise<void>(r => setImmediate(r)),
      stop: () => {
        if (lands > 0 || ticksB >= 5) return true;
        tick++;
        ticksB++;
        if (!finishBeforeRestart && ticksB === 1) finishPendingJobs();
        return false;
      },
    }, policy);

    const rows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const wakes = rows.filter(r => r.event === 'train.unpark' && r.pr === pr && r.why === 'cheap-check ended');
    const remainingQueue = queue.read();
    return {
      upgraded: Boolean(resA.upgrade),
      lands,
      wakes: wakes.length,
      reboardedWhilePending,
      remainingQueue: remainingQueue.length,
    };
  }

  const afterRestart = await runScenario(5, car5, false);
  const duringRestart = await runScenario(7, car7, true);
  const ok =
    afterRestart.upgraded &&
    afterRestart.lands === 1 &&
    afterRestart.wakes === 1 &&
    !afterRestart.reboardedWhilePending &&
    afterRestart.remainingQueue === 0 &&
    duringRestart.upgraded &&
    duringRestart.lands === 1 &&
    duringRestart.wakes === 1 &&
    duringRestart.remainingQueue === 0;
  return { ok, afterRestart, duringRestart };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-WAKE-ENDED-CHEAP-CHECK',
    title: 'Waiting train wakes on next tick after cheap-check ends across program replacement',
    async run(ctx) {
      const result = await runScene(join(ctx.universeRoot, `train-wake-ended-cheap-check-${ctx.seed}`));
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: Number(result.afterRestart.lands === 1) + Number(result.duringRestart.lands === 1), hints: 0, calls: 2 });
      ctx.recorder.event('train.wake', result);
      if (!result.ok) {
        return simWorldFailure('waiting train did not wake after cheap-check ended across program replacement', JSON.stringify(result));
      }
      return { ok: true };
    },
  },
];
