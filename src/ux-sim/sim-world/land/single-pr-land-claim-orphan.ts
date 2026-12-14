import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { finish, submit, type JobStatus } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { appendLedger, graphLandingClaims, readLedger, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SINGLE-PR-LAND-CLAIM-ORPHAN',
    title: 'Train intake releases orphaned single-PR landing claims',
    async run(ctx) {
      const stateRoot = ctx.universeRoot;
      const repo = join(stateRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q');
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'main', '--allow-empty');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const head = git('rev-parse', 'HEAD');

      const now = Date.now();
      const old = now - 46 * 60_000;
      const deadPid = 2_147_483_647;
      const numbers = [11, 12, 13, 14, 15, 16, 17, 18];
      const snapshot: LocalGitLatestState = {
        v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha: head, prRefPrefix: 'refs/remotes/origin/pr',
        prHeads: Object.fromEntries(numbers.map(pr => [pr, head])), lastOkAt: now, lastTryAt: now, lastError: null,
        lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0,
      };
      const snapshotPath = localGitLatestPath(stateRoot, { slug: null, cwd: repo });
      mkdirSync(dirname(snapshotPath), { recursive: true });
      writeFileSync(snapshotPath, JSON.stringify(snapshot));

      const desk = liveDeskStore(stateRoot);
      const kinds = loadJobKinds();
      const reserve = (pr: number, at: number) => appendLedger(stateRoot, { at: new Date(at).toISOString(), pr, head, mode: 'live', event: 'landing' });
      const job = (pr: number, status: JobStatus, { pid = deadPid, n = 1, retry = '0' } = {}) => {
        const { job: queued } = submit(desk, kinds, { kind: 'land-run', by: 'land-graph', params: { pr: String(pr), head, n: String(n), retry } }, old);
        if (status === 'queued') return;
        const running = { ...queued, runner: { host: hostname(), pid }, startedAt: queued.queuedAt };
        if (status === 'lost') {
          desk.write({ ...running, status: 'lost', endedAt: new Date(now).toISOString() });
          return;
        }
        desk.write({ ...running, status: 'running' });
        if (status === 'done' || status === 'failed') finish(desk, queued.key, 1, { rc: status === 'done' ? 10 : null, failed: status === 'failed' }, now);
      };

      // Freeze the graph tick after reserve. Only train intake runs after the fake worker outcomes.
      for (const pr of numbers) reserve(pr, pr >= 14 ? old : now - 60_000);
      job(11, 'running', { pid: process.pid });
      job(12, 'failed');
      job(13, 'lost');
      job(14, 'running');
      job(15, 'running', { pid: process.pid });
      job(16, 'done');
      job(16, 'queued', { retry: '1' });
      job(17, 'done');
      reserve(17, now);
      job(17, 'queued', { n: 2 });

      const paths: LivePaths = {
        seatState: stateRoot, stateRoot, repo, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
        landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md'),
      };
      const deps: Pick<LandDeps, 'stateRoot' | 'now' | 'prNow' | 'receipt' | 'reviewHold'> = {
        stateRoot, now: () => new Date(now),
        async prNow(number): Promise<PrInfo> { return { number, head, base: 'main', draft: false, state: 'OPEN', title: 'Sim PR', author: 'sim', files: [] }; },
        receipt: () => ({ dir: join(stateRoot, 'green'), head, host: 'sim', focused: [], rawDir: stateRoot }),
        reviewHold: () => ({ admit: true, via: 'clear', why: 'Sim review cleared' }),
      };
      const intake = (prs: readonly number[]) => resolveCars(prs, paths, deps as LandDeps, undefined, () => null);
      const first = await intake([11]);
      const transient = desk.list().find(j => j.params.pr === '11')!;
      finish(desk, transient.key, 1, { rc: 10 }, now);
      const next = await intake(numbers);
      await intake(numbers); // replay with the same frozen graph tick
      const ledger = readLedger(stateRoot);
      const claims = graphLandingClaims(ledger);
      const released = ledger.filter(row => row.event === 'landing-claim-released');
      const observed = {
        heldBeforeFinish: first.skipped.map(row => row.hold ? row.pr : null),
        boarded: next.cars.map(car => car.pr),
        stillHeld: next.skipped.map(row => row.hold ? row.pr : null),
        orphanClaims: [11, 12, 13, 14, 18].filter(pr => claims.has(pr)).length,
        releaseRows: released.map(row => row.pr),
        staleReason: released.find(row => row.pr === 14)?.why,
        uncollected: Object.keys(desk.collected('land-graph')).length,
      };
      const expected = {
        heldBeforeFinish: [11], boarded: [11, 12, 13, 14, 18], stillHeld: [15, 16, 17],
        orphanClaims: 0, releaseRows: [11, 12, 13, 14, 18],
        staleReason: 'landing claim exceeded the 45m land-run timeout: runner PID 2147483647 is gone', uncollected: 0,
      };
      ctx.recorder.event('land.claim-reconciliation', observed);
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
    },
  },
];
