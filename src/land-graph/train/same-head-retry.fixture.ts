import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultLandDeps } from '../../cli/land-graph-cli.js';
import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { localGitLatestPath, snapshotSlug } from '../../kit/gh-governor/open-pr-snapshot.js';
import { findSameHeadPregateReceipt, writePregateReceipt } from '../../kit/receipt/index.js';
import { landMergeLocked, livePaths, resolveCars } from './live.js';
import { runLandTrain } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { parseQueue, serveQueue, type QueueLine } from './queue.js';
import { withTrainMergeLock } from './upgrade-handoff.js';

export function sameHeadFixture(root: string, prNumber = 1) {
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
  writeFileSync(join(root, 'a.txt'), 'base\n'); git('add', 'a.txt'); git('commit', '-qm', 'base');
  const main = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', main);
  writeFileSync(join(root, 'a.txt'), 'changed\n'); git('commit', '-qam', 'change');
  const head = git('rev-parse', 'HEAD');
  const now = Date.now();
  // OPEN-PR-ONE-COPY (#50299): a checkout with no origin resolves to this code's repository, so the
  // shared snapshot the train reads is keyed by that slug. Writing `{ slug: null }` lands in a file nobody reads.
  const snapshot = localGitLatestPath(root, { slug: snapshotSlug({ slug: null, cwd: root }), cwd: root });
  mkdirSync(dirname(snapshot), { recursive: true });
  writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo: root, mainRef: 'refs/remotes/origin/main', mainSha: main,
    prRefPrefix: 'refs/remotes/origin/pr', prHeads: { [prNumber]: head }, lastOkAt: now, lastTryAt: now,
    lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
  const pr = { number: prNumber, head, base: 'main', draft: false, state: 'OPEN' as const, title: 'fixture', author: 'fixture', files: ['a.txt'] };
  const paths = { ...livePaths({ ...process.env, LAND_TRAIN_REPO: root }), seatState: root, stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
  return { pr, paths, main, head };
}

export async function exerciseSameHeadRetry(root: string, prNumber = 1) {
  const { pr, paths, main, head } = sameHeadFixture(root, prNumber);
  const deps = defaultLandDeps({ stateRoot: root, prNow: async () => pr, listPrs: async () => [pr],
    receipt: (n, h) => findSameHeadPregateReceipt(root, n, h),
    reviewHold: () => ({ admit: true, via: 'clear', why: 'fixture review' }) });
  const resolve = () => resolveCars([prNumber], paths, deps, undefined, () => null);
  const before = await resolve();
  const dir = join(liveGreenDir(root, { NODE_ENV: 'test' }), `${prNumber}-${head.slice(0, 12)}-fixture`);
  const mark = { pr: prNumber, head, host: 'fixture', status: 'LIGHT_PASS_NOT_FULL_GATE' };
  writePregateReceipt(dir, { ...mark, focused: ['a.test.ts'], steps: [{ name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }],
    security: { scanned: true, status: 'CLEAR', candidates: [] } }, mark);
  const after = await resolve();
  const again = await resolve();

  // Exercise the actual queue -> resolver -> train -> merge lock -> requeue -> resolver path.
  // The receipt is discovered from disk both times, never reconstructed from the note.
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
  policy.intake = { ...policy.intake, workers: 1, idleSec: 0.01, holdBackoffSec: 0.01 };
  let lines: QueueLine[] = parseQueue(`${prNumber}|p0 head=${head} receipt=${prNumber}-${head.slice(0, 12)}-fixture\n`);
  const attempts: { head: string; receipt: string; held: boolean; landed: boolean; detail: string }[] = [];
  const requeues: QueueLine[][] = [];
  const lock = join(root, 'merge.lock');
  let release!: () => void;
  let acquired!: () => void;
  const ready = new Promise<void>((r) => { acquired = r; });
  const gate = new Promise<void>((r) => { release = r; });
  const holder = withTrainMergeLock(lock, async () => { acquired(); await gate; }, { retryMs: 5, timeoutMs: 5000 });
  await ready;
  const resolved: string[] = [];
  try {
    await serveQueue({
      queue: { read: () => lines, take: (prs) => { lines = lines.filter((q) => !prs.includes(q.pr)); },
        requeue: (items) => { requeues.push([...items]); lines = [...items, ...lines]; release(); } },
      resolve: async (prs) => {
        const result = await resolveCars(prs, paths, deps, undefined, () => null);
        return result;
      },
      runTrain: async (cars) => {
        resolved.push(...cars.map(c => c.receipt));
        const result = await runLandTrain(cars, {
          now: Date.now, main: async () => main,
          build: async (m, cs) => ({ commit: m, merged: [...cs], conflicts: [] }),
          check: async () => ({ verdict: 'green', detail: 'fixture' }),
          land: async (c) => {
            const result = await landMergeLocked({ lockFile: lock, argv: ['true'], env: process.env, timeoutMs: attempts.length ? 5000 : 50, retryMs: 5 });
            attempts.push({ head: c.head, receipt: c.receipt!, held: result.held === true, landed: result.landed, detail: result.detail });
            return result;
          },
          ledger: () => {}, predictor: () => ({ cars: {}, paths: {} }),
        }, policy, { root: join(root, 'trains') });
        return result;
      },
      ledger: () => {}, wait: (ms) => Bun.sleep(ms), stop: () => attempts.length >= 2,
    }, policy);
  } finally { release(); await holder; }
  return { before, after, again, head, dir, attempts, requeues, lines, resolved };
}
