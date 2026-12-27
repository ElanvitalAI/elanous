// TRAIN-LANE-DOUBLE-CLAIM (0.4.10 P0):
// Real-entrypoint SimKit scene exercising one-PR-one-lane exclusion across both lanes and engines:
//   1. U1 / C1: A PR boarded on an active train (`train.take` / `train.intake` without `train.serve-done`)
//      causes `tickLand` (`mode: 'live'`) to decide `wait` («boarded on a land train») with zero `landing`
//      rows and zero `land` calls, while a served-back car and an unboarded PR still land normally.
//   2. E1 / C1: When the single-PR lane already has an open `landing` row in `ledger.jsonl`, `resolveCars`
//      skips that PR (`claimed by the single-PR land graph (landing in flight)`) while boarding un-claimed PRs.
//   3. During the green check, the single lane waits on all 6 cars using the train's own intake ledger.
//      Three cars then become externally merged (`verifyReceipt` returns `state MERGED`), and the shipped train policy drops them
//      (`train.landed-by-other`) and lands the remaining 3 cars in one execution (`sentBack = []`).
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import {
  appendLedger,
  readLedger,
  readTrainLedgerTail,
  tickLand,
  type LandDeps,
  type PrInfo,
  type Receipt,
} from '../../../land-graph/land-graph.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const TRAIN_POLICY = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;

function makePr(n: number, head: string): PrInfo {
  return {
    number: n,
    head,
    base: 'main',
    draft: false,
    state: 'OPEN',
    title: `feat: double-claim sim #${n}`,
    author: 'HAND-100',
    files: [`src/sim-dc-${n}/mod.ts`],
    headRef: `hand100/sim-dc-${n}`,
  };
}

function makeReceipt(pr: number, head: string): Receipt {
  return {
    dir: `/sim/PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`,
    head,
    host: 'sim',
    focused: [`src/sim-dc-${pr}/mod.test.ts`],
    rawDir: '',
    focusedExit: 0,
    grade: 'L2',
  };
}

let cachedTinyRepo: { dir: string; mainSha: string; prSha: string } | null = null;

function setupTinyRepo(repoDir: string, _prBranch: string): { mainSha: string; prSha: string } {
  if (!cachedTinyRepo || !existsSync(cachedTinyRepo.dir)) {
    const tpl = join(tmpdir(), `dc-tiny-tpl-${process.pid}`);
    mkdirSync(tpl, { recursive: true });
    const git = (args: string[]) => {
      const r = spawnSync('git', ['-C', tpl, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'sim',
          GIT_AUTHOR_EMAIL: 'sim@example.test',
          GIT_COMMITTER_NAME: 'sim',
          GIT_COMMITTER_EMAIL: 'sim@example.test',
        },
      });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(['init', '-b', 'main']);
    writeFileSync(join(tpl, 'base.txt'), 'base\n');
    git(['add', 'base.txt']);
    git(['commit', '-m', 'base']);
    const mainSha = git(['rev-parse', 'HEAD']);
    git(['update-ref', 'refs/remotes/origin/main', mainSha]);
    git(['checkout', '-b', 'pr-ready']);
    writeFileSync(join(tpl, 'pr.txt'), 'pr change\n');
    git(['add', 'pr.txt']);
    git(['commit', '-m', 'pr change']);
    const prSha = git(['rev-parse', 'HEAD']);
    cachedTinyRepo = { dir: tpl, mainSha, prSha };
  }
  cpSync(cachedTinyRepo.dir, repoDir, { recursive: true });
  return { mainSha: cachedTinyRepo.mainSha, prSha: cachedTinyRepo.prSha };
}

async function runTrainLaneDoubleClaim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const baseNum = 46000 + ctx.seed * 100;
  const boardedPr = baseNum + 1;
  const servedPr = baseNum + 2;
  const freePr = baseNum + 3;

  // 1) U1 / C1: PR boarded on an in-flight train is held by tickLand ("boarded on a land train") with 0 landing rows.
  const u1Root = join(ctx.universeRoot, `dc-u1-${ctx.engine}-s${ctx.seed}`);
  mkdirSync(join(u1Root, 'land-graph'), { recursive: true });
  writeFileSync(
    join(u1Root, 'land-graph', 'train.jsonl'),
    [
      JSON.stringify({ at: '2026-12-10T00:12:00Z', event: 'train.take', prs: [boardedPr, servedPr] }),
      JSON.stringify({ at: '2026-12-10T00:13:00Z', event: 'train.serve-done', cars: [servedPr] }),
    ].join('\n') + '\n',
  );

  const prsU1 = [boardedPr, servedPr, freePr].map((n) => makePr(n, sha('a', n)));
  const receiptsU1 = new Map<number, Receipt>(prsU1.map((p) => [p.number, makeReceipt(p.number, p.head)]));
  const landedU1: number[] = [];

  const depsU1: LandDeps = {
    now: () => new Date('2026-12-10T00:14:00Z'),
    stateRoot: u1Root,
    mode: 'live',
    slots: 4,
    listPrs: async () => prsU1,
    prNow: async (n) => prsU1.find((p) => p.number === n) ?? null,
    receipt: (n, head) => {
      const r = receiptsU1.get(n);
      return r && r.head === head ? r : null;
    },
    olderReceiptHead: () => null,
    focused: () => ({ pass: 1, fail: 0 }),
    security: () => [],
    staleRevert: () => ({ ok: true }),
    land: async (p) => {
      landedU1.push(p.number);
      return { rc: 0, text: 'merged' };
    },
    post: () => {},
    record: () => {},
  };

  const tickOut = await tickLand(depsU1);
  const boardedDec = tickOut.decisions.find((d) => d.pr === boardedPr);
  const ledgerU1 = readLedger(u1Root);
  const boardedLandingRows = ledgerU1.filter((r) => r.pr === boardedPr && (r.event === 'landing' || r.event === 'landed'));

  if (landedU1.includes(boardedPr) || boardedLandingRows.length > 0) {
    return fail('boarded-pr-landed-by-single-lane', { landedU1, boardedLandingRows });
  }
  if (!boardedDec || boardedDec.action !== 'wait' || !boardedDec.why.includes('boarded on a land train')) {
    return fail('boarded-pr-missing-train-wait-decision', boardedDec);
  }
  if (!landedU1.includes(servedPr) || !landedU1.includes(freePr)) {
    return fail('unboarded-or-served-pr-not-landed', { landedU1, servedPr, freePr });
  }

  // 2) E1 / C1: Single-PR lane started landing before the train took the PR -> resolveCars skips it, boards ready PR.
  const e1Root = join(ctx.universeRoot, `dc-e1-${ctx.engine}-s${ctx.seed}`);
  const e1Repo = join(e1Root, 'repo');
  const e1State = join(e1Root, 'state');
  const claimedPr = baseNum + 10;
  const readyPr = baseNum + 11;
  const claimedHead = sha('b', claimedPr);
  const { mainSha, prSha } = setupTinyRepo(e1Repo, `pr-${readyPr}`);

  // The claim is in flight, not an orphan: use one clock for the row and reconciliation.
  const claimNow = new Date();
  mkdirSync(join(e1State, 'land-graph'), { recursive: true });
  appendLedger(e1State, {
    at: claimNow.toISOString(),
    pr: claimedPr,
    head: claimedHead,
    mode: 'live',
    event: 'landing',
  });

  const snapState: LocalGitLatestState = {
    v: 1,
    slug: null,
    repo: e1Repo,
    mainRef: 'refs/remotes/origin/main',
    mainSha,
    prRefPrefix: 'refs/remotes/origin/pr',
    prHeads: { [String(readyPr)]: prSha },
    lastOkAt: Date.now() - 1000,
    lastTryAt: Date.now() - 1000,
    lastError: null,
    lastFailure: null,
    lastRecovery: null,
    refreshes: 1,
    failures: 0,
  };
  const snapPath = localGitLatestPath(e1State, { slug: null, cwd: e1Repo });
  mkdirSync(dirname(snapPath), { recursive: true });
  writeFileSync(snapPath, `${JSON.stringify(snapState)}\n`);

  const e1Paths: LivePaths = {
    seatState: e1State,
    repo: e1Repo,
    tools: e1State,
    stateRoot: e1State,
    ledgerFile: join(e1State, 'land-graph', 'train.jsonl'),
    predictorFile: join(e1State, 'land-graph', 'train-predictor.json'),
    knowhowFile: join(e1State, 'LANDING-KNOWHOW.md'),
    landLock: join(e1State, 'land-graph', 'land.lk'),
  };
  const readyPrInfo = makePr(readyPr, prSha);
  const readyReceipt = makeReceipt(readyPr, prSha);
  const e1Deps: LandDeps = {
    now: () => claimNow,
    stateRoot: e1State,
    mode: 'live',
    slots: 1,
    listPrs: async () => [readyPrInfo],
    prNow: async (n) => (n === readyPr ? readyPrInfo : null),
    receipt: (n, head) => (n === readyPr && head === prSha ? readyReceipt : null),
    olderReceiptHead: () => null,
    focused: () => ({ pass: 1, fail: 0 }),
    security: () => [],
    reviewHold: () => ({ admit: true, why: 'sim clear', via: 'not-required' }),
    land: async () => ({ rc: 0, text: '' }),
    post: () => {},
    record: () => {},
  };

  const resolved = await resolveCars([claimedPr, readyPr], e1Paths, e1Deps);
  const claimedSkip = resolved.skipped.find((s) => s.pr === claimedPr);
  if (!claimedSkip || !claimedSkip.why.includes('claimed by the single-PR land graph')) {
    return fail('train-did-not-skip-graph-claimed-pr', resolved);
  }
  if (!resolved.cars.some((c) => c.pr === readyPr)) {
    return fail('train-did-not-board-unclaimed-pr', resolved);
  }

  // 3) Tick the single lane against the train's own cars mid-check, then exercise external merge recovery.
  const trainPrs = [0, 1, 2, 3, 4, 5].map((i) => baseNum + 20 + i);
  const mergedUnderTrain = new Set([trainPrs[0]!, trainPrs[1]!, trainPrs[4]!]);
  const expectedRemaining = trainPrs.filter((n) => !mergedUnderTrain.has(n));
  const cars: Car[] = trainPrs.map((pr) => ({
    pr,
    head: sha('c', pr),
    files: [`src/sim-dc-${pr}/mod.ts`],
    changedLines: 25,
    priorRefusals: 0,
    receipt: `PREGATE-GREEN/${pr}-sim`,
  }));

  const tRoot = join(ctx.universeRoot, `dc-train-${ctx.engine}-s${ctx.seed}`);
  const stateDir = join(tRoot, 'land-graph');
  mkdirSync(stateDir, { recursive: true });
  const singleLands: number[] = [];
  const singleTicks: Awaited<ReturnType<typeof tickLand>>[] = [];
  const merged = new Set<number>();
  const checks: number[][] = [];
  const trainLands: number[] = [];
  const trainPorts: TrainPorts = {
    async main() { return sha('m', trainLands.length + 1); },
    async build(_m, batch) { return { commit: sha('d', checks.length + 1), merged: [...batch], conflicts: [] }; },
    async check(_c, _m, batch) {
      checks.push(batch.map((b) => b.pr));
      const prs = batch.map((car) => makePr(car.pr, car.head));
      singleTicks.push(await tickLand({
        ...depsU1,
        stateRoot: tRoot,
        slots: prs.length,
        listPrs: async () => prs,
        prNow: async (n) => prs.find((p) => p.number === n) ?? null,
        receipt: (n, head) => prs.some((p) => p.number === n && p.head === head) ? makeReceipt(n, head) : null,
        land: async (p) => {
          singleLands.push(p.number);
          merged.add(p.number);
          return { rc: 0, text: 'merged' };
        },
      }));
      for (const pr of mergedUnderTrain) merged.add(pr);
      return { verdict: 'green', detail: 'sim green', signature: '' };
    },
    async land(c) {
      trainLands.push(c.pr);
      return { landed: true, detail: 'sim land', mergeSha: sha('e', trainLands.length + 1) };
    },
    async verifyReceipt(c) {
      if (merged.has(c.pr)) return { why: 'state MERGED' };
      return { reviewRequired: false, head: c.head, receipt: c.receipt };
    },
    now: () => Date.parse('2026-12-10T00:12:00Z'),
    ledger: (ev) => {
      appendFileSync(join(stateDir, 'train.jsonl'), JSON.stringify(ev) + '\n');
    },
  };

  const trainRes = await runLandTrain(cars, trainPorts, TRAIN_POLICY, { root: tRoot });
  const trainRows = readTrainLedgerTail(tRoot, 4000);
  const dropped = trainRows.filter((r) => r.event === 'train.landed-by-other').map((r) => r.pr);

  const singleLandingRows = readLedger(tRoot).filter((r) => r.event === 'landing' || r.event === 'landed');
  const waits = singleTicks.flatMap((tick) => tick.decisions)
    .filter((d) => d.action === 'wait' && d.why.includes('boarded on a land train'))
    .map((d) => d.pr);
  if (singleLands.length || singleLandingRows.length) {
    return fail('single-lane-landed-during-train-check', { singleLands, singleLandingRows });
  }
  if (singleTicks.length !== 1 || JSON.stringify(waits) !== JSON.stringify(trainPrs)) {
    return fail('single-lane-did-not-wait-on-checked-train', { ticks: singleTicks.length, waits, trainPrs });
  }
  if (trainRes.status !== 'done' || JSON.stringify(checks) !== JSON.stringify([trainPrs]) || trainRes.sentBack.length !== 0) {
    return fail('train-rechecked-or-sent-back', { status: trainRes.status, checks, sentBack: trainRes.sentBack });
  }
  if (JSON.stringify(trainLands) !== JSON.stringify(expectedRemaining)) {
    return fail('train-landed-set-mismatch', { trainLands, expectedRemaining });
  }
  if (JSON.stringify(dropped) !== JSON.stringify(trainPrs.filter((n) => mergedUnderTrain.has(n)))) {
    return fail('train-landed-by-other-mismatch', { dropped, mergedUnderTrain: [...mergedUnderTrain] });
  }

  const executions = trainRows.filter((r) => r.event === 'train.done');
  if (!trainRes.runId || JSON.stringify(executions.map((r) => r.landed)) !== JSON.stringify([expectedRemaining])) {
    return fail('remaining-cars-missing-from-single-execution', { runId: trainRes.runId, executions, expectedRemaining });
  }

  ctx.recorder.event('train.lane.double-claim', {
    seed: ctx.seed,
    engine: ctx.engine,
    boardedPr,
    landedU1,
    claimedPr,
    boardedByTrain: resolved.cars.map((c) => c.pr),
    checkedPrs: checks[0],
    singleLaneWaits: waits,
    singleLaneLandCalls: singleLands.length,
    singleLaneLandingRows: singleLandingRows.length,
    trainRunId: trainRes.runId,
    trainExecutions: executions.length,
    trainLands,
    droppedByOther: dropped,
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-LANE-DOUBLE-CLAIM',
    title: 'One PR belongs to one landing lane at a time; mid-check merges leave the train while the rest land',
    run: runTrainLaneDoubleClaim,
  },
];
