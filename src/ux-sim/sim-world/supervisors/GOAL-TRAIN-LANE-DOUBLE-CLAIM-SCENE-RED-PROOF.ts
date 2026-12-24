// GOAL-TRAIN-LANE-DOUBLE-CLAIM-SCENE-RED-PROOF — the proof scene for TRAIN-LANE-DOUBLE-CLAIM-SCENE-RED.
// Synthetic clock + synthetic ledgers at the real entry points (`tickLand` mode:'live' · `resolveCars`). No shadow mode.
// U1: a PR boarded on an in-flight train is held by the single lane («boarded on a land train») with zero
//     landing rows and zero `land` calls for it, while a served-back car and an unboarded PR still land.
// U2: a PR the single-PR land graph already claims (an in-flight `landing` row) is skipped by the train
//     («claimed by the single-PR land graph (landing in flight)») while an unclaimed PR is boarded.
// U3 (discrimination control): with the train ledger emptied (no `train.take`), the same lane lands all
//     three PRs — so U1's hold can only be the exclusion itself, not some unrelated gate.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import {
  appendLedger,
  readLedger,
  tickLand,
  type LandDeps,
  type PrInfo,
  type Receipt,
} from '../../../land-graph/land-graph.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;

function makePr(n: number, head: string): PrInfo {
  return {
    number: n,
    head,
    base: 'main',
    draft: false,
    state: 'OPEN',
    title: `feat: double-claim proof #${n}`,
    author: 'HAND-24',
    files: [`src/sim-dc-${n}/mod.ts`],
    headRef: `hand24/sim-dc-${n}`,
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

function setupTinyRepo(repoDir: string): { mainSha: string; prSha: string } {
  mkdirSync(repoDir, { recursive: true });
  const git = (args: string[]): string => {
    const r = spawnSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'sim',
        GIT_AUTHOR_EMAIL: 'sim@example.test',
        GIT_COMMITTER_NAME: 'sim',
        GIT_COMMITTER_EMAIL: 'sim@example.test',
      },
    });
    if (r.status !== 0 || r.error) throw new Error(`git ${args.join(' ')} failed: ${r.stderr ?? String(r.error)}`);
    return r.stdout.trim();
  };
  git(['init', '-b', 'main']);
  writeFileSync(join(repoDir, 'base.txt'), 'base\n');
  git(['add', 'base.txt']);
  git(['commit', '-m', 'base']);
  const mainSha = git(['rev-parse', 'HEAD']);
  git(['update-ref', 'refs/remotes/origin/main', mainSha]);
  git(['checkout', '-b', 'pr-ready']);
  writeFileSync(join(repoDir, 'pr.txt'), 'pr change\n');
  git(['add', 'pr.txt']);
  git(['commit', '-m', 'pr change']);
  const prSha = git(['rev-parse', 'HEAD']);
  return { mainSha, prSha };
}

const appendTrainRow = (stateRoot: string, ev: unknown): void => {
  const dir = join(stateRoot, 'land-graph');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'train.jsonl'), `${JSON.stringify(ev)}\n`);
};

interface LaneHoldObserved {
  readonly boardedPr: number;
  readonly servedPr: number;
  readonly freePr: number;
  readonly landed: readonly number[];
  readonly boardedLandingRows: number;
  readonly decision: { readonly action: string; readonly why: string } | null;
}

/** U1/U3 — the single lane ticks against three PRs; the only difference is the train ledger. */
async function laneTick(
  ctx: { readonly universeRoot: string; readonly engine: string; readonly seed: number },
  variant: 'u1' | 'u3',
): Promise<LaneHoldObserved> {
  const root = join(ctx.universeRoot, `tl-dc-${variant}-${ctx.engine}-s${ctx.seed}`);
  const baseNum = 46000 + ctx.seed * 100;
  const boardedPr = baseNum + 1;
  const servedPr = baseNum + 2;
  const freePr = baseNum + 3;
  if (variant === 'u1') appendTrainRow(root, { at: '2026-12-21T00:12:00Z', event: 'train.take', prs: [boardedPr, servedPr] });
  appendTrainRow(root, { at: '2026-12-21T00:13:00Z', event: 'train.serve-done', cars: [servedPr] });

  const prs = [boardedPr, servedPr, freePr].map((n) => makePr(n, sha('a', n)));
  const receipts = new Map<number, Receipt>(prs.map((p) => [p.number, makeReceipt(p.number, p.head)]));
  const landed: number[] = [];
  const deps: LandDeps = {
    now: () => new Date('2026-12-21T00:14:00Z'),
    stateRoot: root,
    mode: 'live',
    slots: 4,
    listPrs: async () => prs,
    prNow: async (n) => prs.find((p) => p.number === n) ?? null,
    receipt: (n, head) => {
      const r = receipts.get(n);
      return r && r.head === head ? r : null;
    },
    olderReceiptHead: () => null,
    focused: () => ({ pass: 1, fail: 0 }),
    security: () => [],
    staleRevert: () => ({ ok: true }),
    land: async (p) => {
      landed.push(p.number);
      return { rc: 0, text: 'merged' };
    },
    post: () => {},
    record: () => {},
  };

  const tick = await tickLand(deps);
  const boardedDec = tick.decisions.find((d) => d.pr === boardedPr) ?? null;
  const boardedLandingRows = readLedger(root).filter((r) => r.pr === boardedPr && (r.event === 'landing' || r.event === 'landed')).length;
  return {
    boardedPr,
    servedPr,
    freePr,
    landed: [...landed].sort((a, b) => a - b),
    boardedLandingRows,
    decision: boardedDec ? { action: boardedDec.action, why: boardedDec.why } : null,
  };
}

interface TrainClaimObserved {
  readonly claimedPr: number;
  readonly readyPr: number;
  readonly skipWhy: string | null;
  readonly boarded: readonly number[];
  readonly skipped: readonly { pr: number; why: string }[];
}

/** U2 — the train resolves its cars against an in-flight single-lane claim. */
async function trainResolvesAgainstClaim(ctx: { readonly universeRoot: string; readonly engine: string; readonly seed: number }): Promise<TrainClaimObserved> {
  const root = join(ctx.universeRoot, `tl-dc-u2-${ctx.engine}-s${ctx.seed}`);
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  const claimedPr = 47000 + ctx.seed * 100 + 10;
  const readyPr = 47000 + ctx.seed * 100 + 11;
  const claimedHead = sha('b', claimedPr);
  const { mainSha, prSha } = setupTinyRepo(repo);

  // The claim is in flight, not an orphan: one clock stamps the row and drives the reconciliation.
  const claimNow = new Date();
  appendLedger(state, { at: claimNow.toISOString(), pr: claimedPr, head: claimedHead, mode: 'live', event: 'landing' });

  const snapState: LocalGitLatestState = {
    v: 1,
    slug: null,
    repo,
    mainRef: 'refs/remotes/origin/main',
    mainSha,
    prRefPrefix: 'refs/remotes/origin/pr',
    prHeads: { [String(readyPr)]: prSha },
    lastOkAt: claimNow.getTime() - 1000,
    lastTryAt: claimNow.getTime() - 1000,
    lastError: null,
    lastFailure: null,
    lastRecovery: null,
    refreshes: 1,
    failures: 0,
  };
  const snapPath = localGitLatestPath(state, { slug: null, cwd: repo });
  mkdirSync(dirname(snapPath), { recursive: true });
  writeFileSync(snapPath, `${JSON.stringify(snapState)}\n`);

  const paths: LivePaths = {
    seatState: state,
    repo,
    tools: state,
    stateRoot: state,
    ledgerFile: join(state, 'land-graph', 'train.jsonl'),
    predictorFile: join(state, 'land-graph', 'train-predictor.json'),
    knowhowFile: join(state, 'LANDING-KNOWHOW.md'),
    landLock: join(state, 'land-graph', 'land.lk'),
  };
  const readyInfo = makePr(readyPr, prSha);
  const readyReceipt = makeReceipt(readyPr, prSha);
  const deps: LandDeps = {
    now: () => claimNow,
    stateRoot: state,
    mode: 'live',
    slots: 1,
    listPrs: async () => [readyInfo],
    prNow: async (n) => (n === readyPr ? readyInfo : null),
    receipt: (n, head) => (n === readyPr && head === prSha ? readyReceipt : null),
    olderReceiptHead: () => null,
    focused: () => ({ pass: 1, fail: 0 }),
    security: () => [],
    reviewHold: () => ({ admit: true, why: 'sim clear', via: 'not-required' }),
    land: async () => ({ rc: 0, text: '' }),
    post: () => {},
    record: () => {},
  };

  const resolved = await resolveCars([claimedPr, readyPr], paths, deps);
  return {
    claimedPr,
    readyPr,
    skipWhy: resolved.skipped.find((s) => s.pr === claimedPr)?.why ?? null,
    boarded: resolved.cars.map((c) => c.pr),
    skipped: resolved.skipped,
  };
}

const scenario: SimWorldScenario = {
  id: 'GOAL-TRAIN-LANE-DOUBLE-CLAIM-SCENE-RED-PROOF',
  title: 'one PR stays on one landing lane: the train-held PR waits, the graph-claimed PR is skipped, and the hold is the exclusion itself',
  async run(ctx) {
    const u1 = await laneTick(ctx, 'u1');
    const control = await laneTick(ctx, 'u3');
    const u2 = await trainResolvesAgainstClaim(ctx);
    const evidence = { u1, u2, control };
    ctx.recorder.event('train.lane.double-claim.scene.red.proof', { seed: ctx.seed, engine: ctx.engine, ...evidence });

    const u1Ok = u1.decision !== null && u1.decision.action === 'wait' && u1.decision.why.includes('boarded on a land train')
      && u1.boardedLandingRows === 0
      && !u1.landed.includes(u1.boardedPr)
      && u1.landed.includes(u1.servedPr)
      && u1.landed.includes(u1.freePr);
    const controlOk = JSON.stringify(control.landed) === JSON.stringify([control.boardedPr, control.servedPr, control.freePr].sort((a, b) => a - b));
    const u2Ok = u2.skipWhy !== null && u2.skipWhy.includes('claimed by the single-PR land graph') && u2.boarded.includes(u2.readyPr);
    if (!u1Ok || !u2Ok || !controlOk) {
      const which = [!u1Ok ? 'boarded-pr-not-held-by-lane' : null, !u2Ok ? 'graph-claimed-pr-not-skipped-by-train' : null, !controlOk ? 'control-lane-failed-to-land' : null].filter(Boolean).join(' · ');
      return { ok: false, reason: `train-lane double-claim proof broke: ${which}`, diff: JSON.stringify(evidence) };
    }
    return { ok: true };
  },
};

export const simWorldScenarios = [scenario] as const;
