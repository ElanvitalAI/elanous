// LAND-TRAIN-BUNDLE v1 — live ports of graphs/land/train.yaml. They wrap what the landing lane proved by hand on 12-04 05:59–06:13
// (scratch train.sh: 4 trains · 17 lands): merge-tree train commit on main · ONE ratchet ⊕ tsc ⊕ isolation preflight on it ·
// op-direct-land-v2.sh per car with LAND_BATCH_RECEIPT (its TRAIN-LIGHT branch skips the per-PR preflights when the receipt names
// this PR@head, a main that is an ancestor of the current main, and is younger than the policy age). Every other guard of the land
// command (base · stale-base revert · name diff · waiver · JUD hold at merge · squash --match-head-commit) still runs per car.
// v2 absorbs the preflight scripts into graph nodes (map-reduce check units on the worker pool).
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { loadavg, cpus, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultLandDeps, refreshLandLocalGit } from '../../cli/land-graph-cli.js';
import { appendLedger, readHolds, readLedger, reviewHoldOf, security4Hits, vetoFor, type LandDeps, type PrInfo } from '../land-graph.js';
import { appendRepairRow, noteRepairWake, readRepairRows, readRepairWake, repairLedgerPath, repairWakePath } from '../../kit/smart-merge/repair-lane.js';
import { liveSecurityReviewState } from '../security-review-policy.js';
import { liveCapacityRanking } from '../land-check-hosts.js';
import { cachedSlotProbe, loadLandChecksPolicy, orderByTscMemory, SLOT_PROBE, type LandChecksPolicy } from '../land-checks-remote.js';
import { readGreenSmartMergeParent } from '../smart-merge/body.js';
import { elanousCliArgv } from '../../instance/cli-bin.js';
import { parseTrainSituations, type TrainSituations } from './adapt.js';
import { seatStateRoot } from '../../loops/trigger-cli.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../kit/receipt-identity/index.js';
import type { Car, LandTrainPolicy, ShardKind, TrainBoardingEnvelope } from './plan.js';
import { dispatchTrainReview, reviewSettledOn, trainReviewVerdict } from './review-dispatch.js';
import { fileReviewLedgerStore, projectReviewLedger, REVIEW_STAGE, type ReviewLedgerProjection } from '../../kit/stage-ledger/review.js';
import { stageLedgerPath } from '../../kit/stage-ledger/index.js';
import { REVIEW_PLACEMENT_FAILED } from '../../agent-substrate/review-placement.js';
import { LAND_TRAIN_GRAPH, LAND_TRAIN_SITUATIONS, type ReviewResult, type ShardResult, type TrainPorts, type TrainPredictor, type TrainAutopsyCard } from './body.js';

import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { indexPregateReceiptDirs } from '../../kit/receipt/index.js';
import { greenIntakeReviewOverCap } from '../../agent-substrate/self-review-cli.js';
import { greenReceiptIn, type GreenPr } from './green-intake.js';

function greenGitHub(paths: LivePaths) {
  const d = defaultLandDeps();
  return {
    listPrs: () => d.listPrs(),
    prNow: (pr: number) => d.prNow(pr),
    heads: (prs: readonly number[]) => fetchPrHeads(paths.repo, prs),
    head: (pr: number) => fetchPrHead(paths.repo, pr),
    view: (pr: number) => runGhCliWithResult(['api', `repos/{owner}/{repo}/pulls/${pr}`], { cwd: paths.repo }),
  };
}

export interface GreenGitHub {
  listPrs(): Promise<readonly { number: number }[]>;
  prNow(pr: number): Promise<Omit<GreenPr, 'roundCap'> | null>;
  heads(prs: readonly number[]): ReadonlyMap<number, string>;
  head(pr: number): string | null;
  view(pr: number): { ok: boolean; stdout: Buffer };
}

export function liveGreenSource(paths: LivePaths, github: GreenGitHub = greenGitHub(paths), env = process.env) {
  const readCurrent = (pr: number) => {
    const result = github.view(pr);
    if (!result.ok) return;
    const row = JSON.parse(result.stdout.toString()) as { head?: { sha?: string }; state?: string; draft?: boolean; merged_at?: string | null };
    if (row.head?.sha && row.state && typeof row.draft === 'boolean') {
      return { head: row.head.sha, state: row.merged_at ? 'MERGED' : row.state.toUpperCase(), draft: row.draft };
    }
  };
  return {
    dir: liveGreenDir(paths.seatState, env),
    readCurrent,
    async facts(prs: readonly number[], checkRounds = true) {
      const open = new Set((await github.listPrs()).map(pr => pr.number));
      const heads = github.heads(prs.filter(n => open.has(n)));
      const facts = new Map<number, GreenPr>();
      for (const n of prs) {
        const listed = open.has(n);
        // Snapshot pagination can omit an open PR. A direct GitHub read supplies its state and head.
        const pr = (listed ? await github.prNow(n) : null) ?? readCurrent(n);
        if (!pr) continue;
        const head = listed && pr.state === 'OPEN' ? heads.get(n) ?? github.head(n) : pr.head;
        if (head) facts.set(n, { ...pr, head, roundCap: checkRounds && pr.state === 'OPEN' && greenIntakeReviewOverCap(n, head, paths.stateRoot) });
      }
      return facts;
    },
  };
}

export const LAND_TRAIN_POLICY = LAND_TRAIN_GRAPH.replace(/graphs\/land\/train\.yaml$/, 'graphs/policies/land-train.yaml');

export interface LivePaths { seatState: string; repo: string; tools: string; stateRoot: string; ledgerFile: string; landLock: string; predictorFile: string; knowhowFile: string }

export function livePaths(env: NodeJS.ProcessEnv = process.env): LivePaths {
  const seatState = seatStateRoot();
  const stateRoot = defaultLandDeps().stateRoot;
  return {
    seatState,
    // The train commit is built in this checkout (any clone of the repo with origin = GitHub): LAND_TRAIN_REPO, else the cwd.
    repo: resolve(env.LAND_TRAIN_REPO ?? process.cwd()),
    tools: join(seatState, 'OP', 'tools'),
    stateRoot,
    ledgerFile: join(stateRoot, 'land-graph', 'train.jsonl'),
    predictorFile: join(stateRoot, 'land-graph', 'train-predictor.json'),
    // The landing knowhow ledger (the OP seat's LANDING-KNOWHOW.md) — autopsy lessons are appended one line each.
    knowhowFile: env.LAND_TRAIN_KNOWHOW ?? join(seatState, 'OP', 'LANDING-KNOWHOW.md'),
    landLock: env.LAND_TRAIN_LOCK ?? join(stateRoot, 'land-graph', 'land.lk'),
  };
}

const gitEnv = () => { const e = { ...process.env }; delete e.GIT_DIR; delete e.GIT_WORK_TREE; delete e.GIT_COMMON_DIR; return e; };
function git(repo: string, args: string[]): { ok: boolean; out: string; status: number | null } {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, status: r.status, out: (r.stdout ?? '').trim() };
}

/** Async child with a wall-clock cap · rc 124 on timeout. */
function sh(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ rc: number; out: string }> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (b: Buffer) => { out += b.toString(); if (out.length > 400_000) out = out.slice(-200_000); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    child.on('close', (code, signal) => { clearTimeout(timer); done({ rc: signal ? 124 : code ?? 1, out }); });
    child.on('error', (e) => { clearTimeout(timer); done({ rc: 127, out: String(e) }); });
  });
}

function repairDiversions(stateRoot: string): Map<string, number> {
  const times = new Map<string, number>();
  const rows = [
    ...(readRepairWake(stateRoot)?.prs ?? []).filter(r => r.freshness),
    ...readRepairRows(stateRoot).filter(r => r.result === 'rework' && r.cause === 'train-pretsc' && !r.synthetic),
  ];
  for (const row of rows) {
    const key = row.pr + '@' + row.head;
    times.set(key, Math.max(times.get(key) ?? 0, Date.parse(row.at) || 0));
  }
  return times;
}

function greenAfterDiversion(paths: LivePaths): (pr: PrInfo, at: number) => boolean {
  let index: Map<number, string[]> | undefined;
  return (pr, at) => {
    index ??= indexPregateReceiptDirs(paths.seatState, 'PREGATE-GREEN', liveGreenDir(paths.seatState));
    return index.get(pr.number)?.some(dir => {
      const receipt = greenReceiptIn(dir, pr.number);
      return receipt?.head === pr.head && receipt.at > at;
    }) ?? false;
  };
}

function boardingBlock(d: LandDeps, pr: PrInfo, diverted: ReadonlyMap<string, number>, newerGreen: (pr: PrInfo, at: number) => boolean) {
  if (pr.state !== 'OPEN') return { why: `state ${pr.state}` };
  if (pr.draft) return { why: 'draft' };
  if (pr.base !== 'main') return { why: `base ${pr.base}` };
  const veto = vetoFor(d, readHolds(d.stateRoot), pr);
  if (veto) return { why: `held: ${veto}`.slice(0, 200), hold: { head: pr.head } };
  const divertedAt = diverted.get(`${pr.number}@${pr.head}`);
  if (divertedAt !== undefined && !newerGreen(pr, divertedAt)) return { why: 'freshness diverted this head to the repair lane', hold: { head: pr.head } };
  return null;
}

/** Both readers validate the current receipt and review lane. Only the Git-derived own diff can be reused. */
function boardingEnvelope(d: LandDeps, repo: string, pr: PrInfo, boarded?: TrainBoardingEnvelope): TrainBoardingEnvelope {
  const receipt = trainReceipt(d, pr.number, pr.head);
  const green = receipt && !('red' in receipt && receipt.red) ? receipt.dir : null;
  const review = reviewHoldOf(d, pr, green === null ? null : receipt);
  const base = green === null ? null : git(repo, ['merge-base', 'origin/main', pr.head]);
  const mergeBase = base?.ok ? base.out : null;
  const fingerprint = createHash('sha256').update(JSON.stringify([pr.number, pr.head, mergeBase, green, review])).digest('hex');
  if (boarded?.fingerprint === fingerprint) return boarded;

  // A miss uses the legacy receipt, review and merge-base diff readers. Never treat a stale envelope as admission.
  const facts = { fingerprint, receipt: green, ownDiff: null };
  if (review && !review.admit && review.cls === 'receipt-security-repair') return { ...facts, lane: 'repair', why: review.why };
  if (green === null) return { ...facts, lane: 'receipt', why: `no same-head GREEN receipt @${pr.head.slice(0, 12)}` };
  if (!mergeBase) return { ...facts, lane: 'unreadable', why: 'head diff unreadable (merge-base missing)' };
  const added = git(repo, ['diff', '-U0', '--no-color', mergeBase, pr.head]);
  if (!added.ok) return { ...facts, lane: 'unreadable', why: 'head diff unreadable (merge-base missing)' };
  if (hasConflictMarkers(added.out)) return { ...facts, lane: 'conflict', why: 'Conflict markers in the head prevent boarding' };
  const stat = git(repo, ['diff', '--numstat', mergeBase, pr.head]);
  const changedLines = stat.ok ? stat.out.split('\n').filter(Boolean).reduce((sum, line) => {
    const [added, removed] = line.split('\t');
    return sum + (Number(added) || 0) + (Number(removed) || 0);
  }, 0) : 0;
  const measured = { fingerprint, receipt: green, ownDiff: { mergeBase, changedLines } };
  if (!review) return { ...measured, lane: 'held', why: 'Receipt review information could not be verified' };
  if (review.admit) return { ...measured, lane: 'board', reviewCleared: review.via === 'clear' || review.via === 'carried' };
  if (review.cls === 'review-required') return { ...measured, lane: 'review', reviewCleared: false };
  return { ...measured, lane: 'held', why: review.why };
}

/** PR numbers → cars (same-head GREEN receipt = admission ticket · base main · not draft). Refusals come back with a reason. */
export async function resolveCars(prs: readonly number[], paths: LivePaths = livePaths(), d = defaultLandDeps(), refresh = refreshLandLocalGit): Promise<{ cars: Car[]; skipped: { pr: number; why: string; transient?: boolean; hold?: { head: string } }[] }> {
  const refusals = new Map<number, number>();
  try { for (const r of readLedger(d.stateRoot)) if (r.event === 'refused' && !r.synthetic) refusals.set(r.pr, (refusals.get(r.pr) ?? 0) + 1); } catch { /* no ledger yet */ }
  // 12-04 07:5x live lesson: prNow reads the local git latest and fails closed once it is stale; only the land graph's listPrs
  // refreshed it, and listPrs is refused during a GitHub cooldown → every PR was «pr unreadable». Refresh it here for exactly
  // these PRs (git fetch only, API 0 — works through a cooldown).
  try { refresh(prs); } catch { /* prNow still fails closed on its own → transient skip */ }
  const diverted = repairDiversions(paths.stateRoot);
  const newerGreen = greenAfterDiversion(paths);
  const cars: Car[] = []; const skipped: { pr: number; why: string; transient?: boolean; hold?: { head: string } }[] = [];
  // 12-04 14:0x live lesson: one fetch round trip per PR (24 per pick, synchronous) held the serve loop ~70 s per pick and the
  // trains in flight waited behind it (intake → compose 2+ min). All window heads come in ONE fetch; a miss falls back per PR.
  const fetched = fetchPrHeads(paths.repo, prs);
  for (const n of prs) {
    let pr = await d.prNow(n).catch(() => null);
    if (!pr) { skipped.push({ pr: n, why: 'pr unreadable', transient: true }); continue; }
    if (pr.state !== 'OPEN') { skipped.push({ pr: n, why: `state ${pr.state}` }); continue; }
    if (pr.draft) { skipped.push({ pr: n, why: 'draft' }); continue; }
    if (pr.base !== 'main') { skipped.push({ pr: n, why: `base ${pr.base}` }); continue; }
    // The head is read fresh from GitHub's ref (a cached PR view may be minutes old · 12-04 07:21 lane lesson): the fetched ref wins.
    const head = fetched.get(n) ?? fetchPrHead(paths.repo, n);
    if (head === null) { skipped.push({ pr: n, why: 'PR head ref unreadable (fetch failed)', transient: true }); continue; }
    if (head !== pr.head) pr = { ...pr, head };
    const blocked = boardingBlock(d, pr, diverted, newerGreen);
    if (blocked) { skipped.push({ pr: n, ...blocked }); continue; }
    const verdict = boardingEnvelope(d, paths.repo, pr);
    if ('why' in verdict) {
      skipped.push({ pr: n, why: verdict.why,
        ...(verdict.lane === 'repair' || verdict.lane === 'unreadable' ? { transient: true } : {}),
        ...(verdict.lane === 'held' ? { hold: { head: pr.head } } : {}) });
      continue;
    }
    cars.push({ pr: n, head: pr.head, files: pr.files.length ? pr.files : null, changedLines: verdict.ownDiff.changedLines,
      priorRefusals: refusals.get(n) ?? 0, receipt: verdict.receipt, boarding: verdict,
      ...(verdict.lane === 'review' ? { reviewRequired: true } : {}),
      ...(verdict.reviewCleared ? { reviewCleared: true } : {}) });
  }
  return { cars, skipped };
}

/** TRAIN-REBOARD-RECEIPT-MISS: the ONE receipt lookup of the train — the intake (resolveCars) and the pre-land check (verifyReceipt)
 *  ask the same question the same way: a same-head GREEN receipt, else the one a smart-merge child carries. The land deps' lane
 *  index re-reads a changed lane (kit/receipt freshPregateReceiptIndex), so the long-lived serve sees a receipt written after it started. */
export function trainReceipt<R extends { dir: string }>(d: { stateRoot: string; receipt(pr: number, head: string): R | null }, pr: number, head: string): R | { dir: string } | null {
  return d.receipt(pr, head) ?? smartMergeCarried(d, pr, head);
}
/** A smart-merge head (merge commit of main into the PR, verify green: markers · revert guard · stale base · changed-file tsc ⊕
 *  focused on remote hosts) carries the same-head GREEN receipt of the head it merged into — the PR's own diff was proven there
 *  and the merge was verified on top (receipt survives a main merge · 대표 11-28). The train's combined check still runs on it. */
export function smartMergeCarried(d: { stateRoot: string; receipt(pr: number, head: string): { dir: string } | null }, pr: number, head: string): { dir: string } | null {
  const root = join(d.stateRoot, 'land-graph');
  const parent = readGreenSmartMergeParent(root, pr, head);
  if (!parent) return null;
  const receipt = d.receipt(pr, parent);
  if (receipt) return receipt;
  // One more hop when a car merged twice while parked.
  const grandparent = readGreenSmartMergeParent(root, pr, parent);
  return grandparent ? d.receipt(pr, grandparent) : null;
}

/** Live edges of the stack-release node: base landed = a squash commit `(#N)` on origin/main · retarget = gh pr edit · green = a
 *  same-head GREEN receipt for the freshly fetched child head. needsMerge goes to the ledger (smart-merge picks it up when wired). */
export function liveStackEdges(paths: LivePaths = livePaths()): { baseLanded(pr: number): boolean | null; retarget(child: number): boolean; green(child: number): boolean | null; fetchMain(): boolean } {
  const d = defaultLandDeps();
  return {
    fetchMain: () => git(paths.repo, ['fetch', '-q', 'origin', 'main']).ok,
    baseLanded(pr) {
      const r = git(paths.repo, ['log', 'origin/main', '-n', '1', '--format=%H', '--fixed-strings', `--grep=(#${pr})`, '--since=30.days']);
      return r.ok ? r.out.length > 0 : null;
    },
    retarget(child) {
      // Through the governed gh door (quota ledger · cooldown), never a direct gh child.
      try { return runGhCliWithResult(['pr', 'edit', String(child), '--base', 'main'], { cwd: paths.repo, timeoutMs: 60_000 }).exitCode === 0; } catch { return false; }
    },
    green(child) {
      const head = fetchPrHead(paths.repo, child);
      return head === null ? null : d.receipt(child, head) !== null;
    },
  };
}

/** The needs-merge repair edge: one `eln land smart-merge-graph <pr> --json` child (graphs/land/smart-merge.yaml · its verify runs
 *  changed-file tsc via land-checks-remote and focused tests on the test-run hosts — remote, capacity ranked, never HQ). */
export function liveRepair(timeoutMs: number): (car: { pr: number; head: string }) => Promise<{ outcome: string; head?: string; detail?: string }> {
  const bin = resolve(import.meta.dir, '../../../bin/elanous.mjs');
  return async ({ pr }) => {
    const r = await sh(process.execPath, [bin, 'land', 'smart-merge-graph', String(pr), '--json'], { timeoutMs });
    const line = r.out.split('\n').reverse().find((l) => l.trim().startsWith('{')) ?? '';
    try {
      const j = JSON.parse(line) as { outcome?: string; headAfter?: string; cls?: string; detail?: string };
      return { outcome: j.outcome ?? `rc=${r.rc}`, ...(j.headAfter ? { head: j.headAfter } : {}), ...(j.cls || j.detail ? { detail: `${j.cls ?? ''} ${j.detail ?? ''}`.trim() } : {}) };
    } catch { return { outcome: r.rc === 124 ? 'timeout' : `rc=${r.rc}`, detail: r.out.split('\n').filter(Boolean).slice(-2).join(' | ') }; }
  };
}

/** Fetch every refs/pull/<n>/head in one round trip (private refs) · the heads read back (a PR missing here = fetch it alone). */
export function fetchPrHeads(repo: string, prs: readonly number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (!prs.length || !git(repo, ['fetch', '-q', 'origin', ...prs.map((n) => `+refs/pull/${n}/head:refs/land-train/pr-${n}`)]).ok) return out;
  for (const n of prs) {
    const r = git(repo, ['rev-parse', '--verify', `refs/land-train/pr-${n}^{commit}`]);
    if (r.ok && /^[0-9a-f]{40}$/.test(r.out)) out.set(n, r.out);
  }
  return out;
}

/** Fetch refs/pull/<n>/head into a private ref and read it (null = unreadable). */
export function fetchPrHead(repo: string, n: number): string | null {
  const ref = `refs/land-train/pr-${n}`;
  if (!git(repo, ['fetch', '-q', 'origin', `+refs/pull/${n}/head:${ref}`]).ok) return null;
  const r = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
  return r.ok && /^[0-9a-f]{40}$/.test(r.out) ? r.out : null;
}

/** The verdict of one combined check from the three preflights' exit codes and outputs (pure · sims feed real output text). */
export function classifyCheck(r: { ratchet: { rc: number; out: string }; tsc: { rc: number; out: string }; isolation: { rc: number; out: string } }):
  { verdict: 'green' | 'red' | 'unmeasured'; detail: string; signature: string; failingFiles?: string[] } {
  const { ratchet, tsc, isolation: iso } = r;
  const tail = (o: string) => o.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300);
  const detail = `ratchet=${ratchet.rc} tsc=${tsc.rc} iso=${iso.rc} · ${tail(tsc.out)} · ${tail(ratchet.out)} · ${tail(iso.out)}`;
  const all = [ratchet.rc, tsc.rc, iso.rc];
  // Failure signature: which checks failed ⊕ their first failure lines with commit ids removed — equal across probes when the
  // same failure repeats (main itself red · a shared collision), different when the culprit left.
  const failLines = (o: string) => o.split('\n').filter((l) => /TSC_ERR|result=failed|✗|\bFAIL\b|\(fail\)|timed out/.test(l)).slice(0, 3)
    .map((l) => l.replace(/\b[0-9a-f]{7,40}\b/g, '<sha>').trim());
  const signature = JSON.stringify(Object.entries({ ratchet, tsc, isolation: iso }).filter(([, x]) => x.rc !== 0).map(([k, x]) => [k, x.rc, failLines(x.out)]));
  if (all.every((rc) => rc === 0)) return { verdict: 'green', detail, signature };
  // rc 2 = unmeasured (no slot · host · bundle) · 124 = our timeout · 127 = could not start · 255 = ssh dropped — never a verdict.
  const unmeasured = (rc: number) => rc === 2 || rc === 124 || rc === 127 || rc === 255;
  if (all.every((rc) => rc === 0 || unmeasured(rc))) return { verdict: 'unmeasured', detail, signature };
  // Repo paths the failing outputs name (TSC_ERR file · ratchet / isolation offenders) — the cars that changed them leave first.
  const failingFiles = [...new Set([ratchet, tsc, iso].filter((x) => x.rc !== 0 && !unmeasured(x.rc))
    .flatMap((x) => x.out.match(/(?:src|scripts|test|docs|graphs|apps|catalog)\/[A-Za-z0-9_.\/-]+\.(?:tsx?|ya?ml|json|md|mjs)/g) ?? []))];
  return { verdict: 'red', detail, signature, failingFiles };
}

/**
 * A land that failed for a transport reason — never a verdict on the car (HOLD · requeue): the merge API failed, our timeout, the
 * command could not start, or the base lookup came back EMPTY (12-04 06:49 #42540 «REFUSE base=»: the open-PR snapshot was missing
 * and the gh fallback returned nothing — a PR whose base really is not main says its base name).
 */
export function landHeld(out: string, rc: number): boolean {
  return /STOP merge rc/.test(out) // merge API (GitHub down · quota · head moved after the check → the next intake re-resolves it)
    || /^REFUSE base=\s*$/m.test(out) || /^HOLD /m.test(out) || rc === 75 // base lookup unavailable (empty · governor cooldown)
    // op-waiver.sh form of the same empty base lookup: «REFUSE PR base= (main 아님 · …) 3» then «STOP waiver rc=3»
    || /^REFUSE PR base=\s*(\(|$)/m.test(out)
    // A per-PR preflight that ran because the batch receipt was refused (missing · expired · main not an ancestor) and came back
    // unmeasured (no slot · host down · ssh drop) — not a verdict on the car.
    || /^STOP (preflight|tsc-preflight|isolation-gate) rc=(2|124|127|255)\b/m.test(out)
    || rc === 124 || rc === 127;
}

/** Lines the PR adds (a `git diff -U0 base head` text) that are merge conflict markers — such a head never boards. */
export function hasConflictMarkers(addedDiff: string): boolean {
  return addedDiff.split('\n').some((l) => /^\+(<{7}|>{7})( |$)/.test(l));
}

// Failure signature lines with commit ids removed — equal across probes when the same failure repeats.
const failLines = (o: string) => o.split('\n').filter((l) => /TSC_ERR|result=failed|✗|\bFAIL\b|\(fail\)|timed out/.test(l)).slice(0, 3)
  .map((l) => l.replace(/\b[0-9a-f]{7,40}\b/g, '<sha>').trim());
const namedFiles = (o: string) => o.match(/(?:src|scripts|test|docs|graphs|apps|catalog)\/[A-Za-z0-9_.\/-]+\.(?:tsx?|ya?ml|json|md|mjs)/g) ?? [];
// rc 2 = unmeasured (no slot · host · bundle) · 124 = our timeout · 127 = could not start — never a verdict on a car.
const unmeasuredRc = (rc: number) => rc === 2 || rc === 124 || rc === 127 || rc === 255;

// LAND-CHECKS-REMOTE-BY-CAPACITY in the train graph (대표 12-04 13:52 «랜딩 때 CPU 자원을 봐서 병렬성» · 13:56 «열차는 그래프»):
// the check node (handler:land-train-check) places shard i on pool host i; the pool = policy check.tsc_hosts when pinned, else the
// guardian's capacity ranking (src/land-graph/land-check-hosts.ts · resource facts · HQ never listed). Each shard starts on its
// placed host and falls back down the same ranking: tsc = the preflight's product runner · isolation = the same runner
// (src/land-graph/land-checks-remote.ts · it ran on the HQ host via isolation-merge-check.sh) · ratchet = the remote ratchet
// preflight with host ⊕ fallback from the ranking (it took the ledger's first host for every shard).
const REMOTE_RUNNER = resolve(import.meta.dir, '..', 'land-checks-remote.ts');
function capacityHosts(): string[] { try { return liveCapacityRanking().ordered; } catch { return []; } }
export function shardCommand(paths: LivePaths, kind: ShardKind, pr: string, commit: string, main: string, placed: string, ranked: () => string[] = capacityHosts, excluded: ReadonlySet<string> = new Set()): [string, string[], Record<string, string>] {
  const order = (placed ? [placed, ...ranked().filter((h) => h !== placed)] : ranked()).filter(h => !excluded.has(h));
  if (kind === 'tsc') return ['zsh', [join(paths.tools, 'enqueue-tsc-preflight.sh'), pr, commit, main, paths.repo], { LAND_TSC_HOSTS: order.join(' ') }];
  if (kind === 'isolation') return [process.execPath, [REMOTE_RUNNER, 'isolation', pr, commit, main, '--repo', paths.repo, ...(order.length ? ['--hosts', order.join(' ')] : [])], {}];
  return ['zsh', [join(paths.tools, 'enqueue-ratchet-preflight.sh'), pr, commit, main, paths.repo],
    { ...(order[0] ? { LAND_RATCHET_HOST: order[0] } : {}), ...(order[1] ? { LAND_RATCHET_FALLBACK: order[1] } : {}) }];
}

// TSC-HOST-RANK-MEM (12-08): capacityHosts() ranks by free CPU only — minim5 (17–21 GB available < tsc 9 GB ⊕ reserve 16 GB) came
// first and each pre-tsc lost 120–300 s there before rc=2 no-free-slot / 124 (22 in 3 h). The pool is re-ordered by one SLOT_PROBE
// per host (land-checks-remote.ts · same read and same YAML floor as the slot gate). Every host short → the old pool and the old
// wait (a slot may free up), with the reason in the train ledger. A host whose probe fails keeps its place.
// 세 얼굴: 관측 = train.jsonl `train.pretsc-host-mem` (floorGb · short hosts) · 판단 근거 = SLOT_PROBE ⊕ slots.mem_gb.tsc ⊕
//          slots.mem_reserve_gb · 수복과 인계 = next host by capacity; all short → the slot gate's wait, then hold (next tick).
export const NO_TSC_MEMORY = 'no host with tsc memory';
export interface PretscPool { hosts: string[]; row: { event: 'train.pretsc-host-mem'; reason: string; floorGb: number; short: { host: string; availGb: number }[] } | null }
export async function pretscHostsByMemory(pool: readonly string[], probe: (host: string) => Promise<{ status: number | null; stdout: string }>,
  slots: NonNullable<LandChecksPolicy['slots']> | null = loadSlots()): Promise<PretscPool> {
  if (!slots || !pool.length) return { hosts: [...pool], row: null };
  const m = await orderByTscMemory(pool, probe, slots);
  if (!m.short.length) return { hosts: m.ordered, row: null };
  const row = { event: 'train.pretsc-host-mem' as const, floorGb: m.floorGb, short: m.short };
  return m.ordered.length ? { hosts: m.ordered, row: { ...row, reason: 'tsc memory short' } } : { hosts: [...pool], row: { ...row, reason: NO_TSC_MEMORY } };
}
function loadSlots(): NonNullable<LandChecksPolicy['slots']> | null { try { return loadLandChecksPolicy().slots ?? null; } catch { return null; } }
/** ELIGIBLE-EMPTY: the memory-ranked pool after runShard's eligibility (ledger rule-out · repeated unmeasured). Empty there → the
 *  pre-memory pool through the same filter, so the slot gate's wait still gets a host instead of «no eligible shard host» at once. */
export const NO_TSC_MEMORY_ELIGIBLE = 'memory-ranked pool not eligible';
export function eligiblePretscOrder(memPool: readonly string[], prePool: readonly string[], eligible: (h: string) => boolean): { hosts: string[]; fellBack: boolean } {
  const kept = memPool.filter(eligible);
  if (kept.length || memPool.length === prePool.length) return { hosts: kept, fellBack: false };
  const back = prePool.filter(eligible);
  return { hosts: back, fellBack: back.length > 0 };
}
/** The slot gate's probe (SLOT_PROBE over ssh · stdout only), async so every pool host is read at once · one answer per host per
 *  slots.probe_cache_sec (process-wide). */
let sharedProbe: ((host: string) => Promise<{ status: number | null; stdout: string }>) | null = null;
function liveSlotProbe(): (host: string) => Promise<{ status: number | null; stdout: string }> {
  if (sharedProbe) return sharedProbe;
  let connect = 10; let ttl = 0;
  try { const p = loadLandChecksPolicy(); connect = p.sshConnectTimeoutSec; ttl = p.slots?.probeCacheSec ?? 0; } catch { /* default */ }
  const raw = (host: string) => new Promise<{ status: number | null; stdout: string }>((done) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connect}`, host, SLOT_PROBE], { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
    const timer = setTimeout(() => child.kill('SIGTERM'), connect * 3000);
    child.on('close', (code, signal) => { clearTimeout(timer); done({ status: signal ? 124 : code, stdout }); });
    child.on('error', () => { clearTimeout(timer); done({ status: null, stdout: '' }); });
  });
  sharedProbe = ttl > 0 ? cachedSlotProbe(raw, ttl) : raw;
  return sharedProbe;
}

/** Repeated unmeasured attempts are scoped to the exact cars and shard; a green attempt resets the count. */
export function repeatedUnmeasuredHosts(lines: string, kind: ShardKind, cars: readonly Car[]): Set<string> {
  const key = JSON.stringify(cars.map(c => [c.pr, c.head]).sort((a, b) => Number(a[0]) - Number(b[0])));
  const counts = new Map<string, number>();
  for (const line of lines.split('\n')) {
    try {
      const row = JSON.parse(line) as { event?: string; shard?: string; carsKey?: string; host?: string; verdict?: string };
      if (row.event !== 'train.shard-attempt' || row.shard !== kind || row.carsKey !== key || !row.host) continue;
      counts.set(row.host, row.verdict === 'unmeasured' ? (counts.get(row.host) ?? 0) + 1 : 0);
    } catch { /* ignore incomplete ledger lines */ }
  }
  return new Set([...counts].filter(([, n]) => n >= 2).map(([host]) => host));
}

/** One check shard (the v1 preflight scripts, one per shard) on one pool host · a spot host that dies under it = preempted. */
async function runShard(paths: LivePaths, policy: LandTrainPolicy, kind: ShardKind, host: { host: string; spot: boolean }, commit: string, main: string, cars: readonly Car[], pretscHosts?: readonly string[], pretscPrePool?: readonly string[]): Promise<ShardResult> {
  let lines = '';
  try { lines = readFileSync(paths.ledgerFile, 'utf8'); } catch { /* first attempt */ }
  const excluded = repeatedUnmeasuredHosts(lines, kind, cars);
  const eligible = (h: string) => h && !excluded.has(h) && !ledgerRulesOut(h);
  let pretscOrder = pretscHosts?.filter(eligible);
  if (pretscHosts && pretscPrePool) {
    const e = eligiblePretscOrder(pretscHosts, pretscPrePool, (h) => Boolean(eligible(h)));
    pretscOrder = e.hosts;
    if (e.fellBack) try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.pretsc-host-mem', pr: cars[0]?.pr, head: cars[0]?.head, reason: NO_TSC_MEMORY_ELIGIBLE, memPool: pretscHosts, hosts: e.hosts }) + '\n'); } catch { /* observation only */ }
  }
  const chosen = pretscOrder ? pretscOrder[0] : [host.host, ...capacityHosts()].find(eligible);
  if (!chosen) return { verdict: 'unmeasured', detail: `${kind}: no eligible shard host`, signature: `${kind}:no-eligible-host` };
  const pr = String(cars[0]?.pr ?? 1);
  const env = { ...process.env, LAND_TSC_NO_CACHE: '1', LAND_RATCHET_FALLBACK: '' };
  const timeoutMs = (pretscOrder ? policy.freshness.pretscTimeoutSec : policy.check.timeoutSec) * 1000;
  const [cmd, args, extra] = shardCommand(paths, kind, pr, commit, main, chosen, () => pretscOrder ?? [], excluded);
  const startedAt = Date.now();
  const r = await sh(cmd, args, { env: { ...env, ...extra }, timeoutMs });
  // PRETSC-TIMEOUT-MEASURED (12-08): the attempt row carries its wall time, so a host's p50 and its tail are read from the ledger.
  const sec = Math.round((Date.now() - startedAt) / 1000);
  const errors = failLines(r.out);
  const detail = `${pretscOrder ? 'pre-' : ''}${kind}@${chosen} rc=${r.rc} · ${r.out.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300)}`;
  const verdict = r.rc === 0 ? 'green' : unmeasuredRc(r.rc) || (pretscOrder && (r.rc !== 1 || !/^TSC_PREFLIGHT result=failed\b/m.test(r.out))) ? 'unmeasured' : 'red';
  const carsKey = JSON.stringify(cars.map(c => [c.pr, c.head]).sort((a, b) => Number(a[0]) - Number(b[0])));
  try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt', shard: kind, host: chosen, carsKey, verdict, sec, timeoutSec: timeoutMs / 1000 }) + '\n'); } catch { /* next attempt starts without this history */ }
  if (verdict === 'green') return { verdict, detail };
  if (verdict === 'unmeasured') return { verdict: host.spot && chosen === host.host && r.rc !== 2 ? 'preempted' : verdict, detail, signature: `${kind}:${r.rc}` };
  return { verdict, detail: pretscOrder ? `${detail} · ${errors.join(' | ').slice(0, 600)}` : detail, signature: JSON.stringify([kind, r.rc, errors]), failingFiles: [...new Set(namedFiles(r.out))] };
}

/** LAND-TRAIN-BATCH-RESTORE: the code revision this process LOADED (a file swapped under it later does not change it). */
const LOADED_REVISION: string | null = (() => { try { return (require('../../version/code-revision.js') as typeof import('../../version/code-revision.js')).codeRevision() ?? null; } catch { return null; } })();


/** LAND-REFUSAL-PATTERN: the guardian ledger's verdict on one host (receipt-rehome hostUnavailable · unreadable ledger = not ruled out). */
function ledgerRulesOut(host: string): boolean {
  try {
    const { hostUnavailable } = require('../receipt-rehome.js') as typeof import('../receipt-rehome.js');
    const rf = require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js');
    const facts = rf.resourceFacts({ fresh: true });
    const fact = facts.hosts.find((h) => h.host.toLowerCase() === host.toLowerCase());
    return hostUnavailable(host, facts.hosts, { unknown: 'rule-out' }) !== null
      || (fact?.registryHealth != null && fact.registryHealth !== 'ready');
  } catch { return true; }
}

/** LAND-REFUSAL-PATTERN — the supervisor's live doors (body.ts TrainPorts.supervise): the land body's ledger tail · one signal-board
 *  line per act (owner = the act's address · receptor vocabulary health.stall — the land lane stalls on one cause · subscribers =
 *  the accountable ⊕ cross-check) · liaison-map up · the KPI file graphs/loop-agents/train-manager/agent.yaml reads. */
function liveSupervise(stateRoot: string): NonNullable<TrainPorts['supervise']> {
  // the accountable = the address of the supervisor train-situations.yaml names (loop:<id>@<n> → graphs/loop-agents/<id>/agent.yaml identity.address)
  const accountable = supervisorAddress();
  let actors: Record<string, { up?: string }> | null = null;
  const upOf = (id: string): string | null => {
    if (!actors) {
      try { actors = ((parseYaml(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/liaison-map.yaml'), 'utf8')) ?? {}) as { actors?: Record<string, { up?: string }> }).actors ?? {}; }
      catch { actors = {}; }
    }
    const u = actors[id]?.up; return typeof u === 'string' && u ? u : null;
  };
  const tail = (file: string, bytes: number): Record<string, unknown>[] => {
    if (!existsSync(file)) return [];
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size; const len = Math.min(size, bytes); const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n'); if (len < size) lines.shift();
      return lines.flatMap((l) => { if (!l.trim()) return []; try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
    } finally { closeSync(fd); }
  };
  return {
    accountable, upOf,
    rows: () => tail(join(stateRoot, 'land-graph', 'ledger.jsonl'), 6_000_000), // not-policy: ~2 h of the land body's ledger (12-06: 9.5 MB/day)
    post(act, detail) {
      const { liveSignalBoardIo } = require('../../nexus/world/guide/live.js') as typeof import('../../nexus/world/guide/live.js');
      const { minimalWorld } = require('../../nexus/world/guide/model.js') as typeof import('../../nexus/world/guide/model.js');
      const { postSignal } = require('../../nexus/world/guide/signals.js') as typeof import('../../nexus/world/guide/signals.js');
      const io = liveSignalBoardIo(stateRoot, accountable);
      if (!io || !act.to) throw new Error('signal board unavailable');
      const base = minimalWorld(act.to);
      const subscribers = [...new Set([accountable, ...crossCheck()])].filter((x) => x !== act.to);
      const model = { ...base, coordinator: upOf(accountable) ?? accountable,
        signals: { ...base.signals, 'health.stall': { owner: act.to, subscribers, basis: 'train-situations.yaml refusals ⊕ liaison-map 착지-거절꼴' } } };
      const r = postSignal(io, model, null, { kind: 'health.stall', elan: accountable, ref: `land-refusal-pattern:${act.code}:${act.step}`, detail, severity: 'P1' }, new Date());
      if (r.outcome !== 'posted' && r.outcome !== 'merged') throw new Error(r.error ?? `signal ${r.outcome}`);
      return r.key;
    },
    kpi(k, line) {
      const file = join(stateRoot, 'loop-agents', 'train-manager', 'train-supervision.json');
      mkdirSync(join(stateRoot, 'loop-agents', 'train-manager'), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), kpi: k, line }, null, 2)}\n`);
    },
  };
}
function supervisorAddress(): string {
  const ref = (() => { try { return loadTrainSituations().supervisor; } catch { return ''; } })();
  const id = /^loop:([a-z0-9-]+)@/u.exec(ref)?.[1] ?? '';
  try {
    const y = parseYaml(readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents', id, 'agent.yaml'), 'utf8')) as { identity?: { address?: string } };
    if (y?.identity?.address) return y.identity.address;
  } catch { /* fall through */ }
  return id.toUpperCase() || 'LAND-TRAIN';
}
function crossCheck(): string[] { try { return loadTrainSituations().refusals?.crossCheck.slice() ?? []; } catch { return []; } }

/** The train manager's situations (graphs/land/train-situations.yaml). */
export function loadTrainSituations(path = process.env.ELANOUS_LAND_TRAIN_SITUATIONS ?? LAND_TRAIN_SITUATIONS): TrainSituations { return parseTrainSituations(readFileSync(path, 'utf8')); }

export function livePorts(policy: LandTrainPolicy, paths: LivePaths = livePaths(), log: (line: string) => void = (l) => console.error(l), d = defaultLandDeps()): TrainPorts {
  const identity = createReceiptIdentity({ git: gitAt(paths.repo), policy: loadReceiptIdentityPolicy });
  const dispatchReview = liveReviewDispatcher(policy, paths);
  const repairFiles = [repairLedgerPath(paths.stateRoot), repairWakePath(paths.stateRoot)];
  let repairStamp: string | undefined;
  let diverted = new Map<string, number>();
  const tscPool = policy.check.tscHosts.split(/\s+/).filter(Boolean).map((host) => ({ host, spot: policy.check.spotHosts.includes(host) }));
  mkdirSync(join(paths.stateRoot, 'land-graph', 'train-receipts'), { recursive: true });
  // Empty = the tsc preflight resolves its own hosts (the guardian's hosts.pregate fact).
  const tscHosts = policy.check.tscHosts;
  let postLandState: ReturnType<typeof liveSecurityReviewState> | undefined;
  const skippedReviews = new Map<number, string>();
  const hasFlock = spawnSync('flock', ['--version'], { encoding: 'utf8' }).status === 0;
  return {
    postLand() {
      postLandState = liveSecurityReviewState(new Date(this.now()));
      return postLandState.advisory;
    },
    async main() {
      if (!git(paths.repo, ['fetch', '-q', 'origin', 'main']).ok) throw new Error('could not fetch origin/main');
      const m = git(paths.repo, ['rev-parse', 'origin/main']);
      if (!m.ok) throw new Error('origin/main unreadable in ' + paths.repo);
      return m.out;
    },
    freshness: {
      async inspect(car, main) {
        const base = git(paths.repo, ['merge-base', main, car.head]);
        if (!base.ok) throw new Error('freshness merge-base unavailable');
        const count = git(paths.repo, ['rev-list', '--count', `${base.out}..${main}`]);
        const date = git(paths.repo, ['show', '-s', '--format=%ct', base.out]);
        if (!count.ok || !/^\d+$/.test(count.out) || !date.ok || !/^\d+$/.test(date.out)) throw new Error('freshness base facts unavailable');
        const tree = git(paths.repo, ['merge-tree', '--write-tree', main, car.head]);
        if (tree.status !== 0 && tree.status !== 1) throw new Error('freshness merge-tree unavailable');
        // STALE-KEEPER (SMART-RECEIPT §4.6 a): main commits since the base that touched this car's own files (unmeasured = absent ·
        // files unknown or a pathspec too long to pass — the behind / age axis then decides)
        const own = car.files ?? [];
        // the paths go through stdin (`rev-list --stdin` · after `--`) so a car of any size is measured
        const touch = own.length ? spawnSync('git', ['-C', paths.repo, 'rev-list', '--count', '--stdin'], { encoding: 'utf8', env: gitEnv(),
          input: `${base.out}..${main}\n--\n${own.map((f) => `:(literal)${f}`).join('\n')}\n` }) : null;
        const touchOut = (touch?.stdout ?? '').trim();
        const touched = touch?.status === 0 && /^\d+$/.test(touchOut) ? Number(touchOut) : undefined;
        return { base: base.out, behind: Number(count.out), ageH: Math.max(0, (Date.now() - Number(date.out) * 1000) / 3_600_000), conflict: tree.status === 1, ...(touched !== undefined ? { touched } : {}) };
      },
      async pretsc(car, commit, main) {
        const ranked = capacityHosts();
        const pinned = policy.freshness.pretscHosts.split(/\s+/).filter(h => ranked.includes(h));
        // TSC-HOST-RANK-MEM: hosts measured short of tsc RAM leave the pool before the CPU-ranked first pick.
        const pool = await pretscHostsByMemory(pinned.length ? pinned : ranked, liveSlotProbe());
        if (pool.row) try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), pr: car.pr, head: car.head, ...pool.row }) + '\n'); } catch { /* observation only */ }
        // Check the merged car's changed roots against main.
        const prePool = pinned.length ? pinned : ranked;
        const r = await runShard(paths, policy, 'tsc', { host: '', spot: false }, commit, main, [car], pool.hosts, prePool);
        return pool.row?.reason === NO_TSC_MEMORY && r.verdict !== 'green' ? { ...r, detail: `${NO_TSC_MEMORY} · ${r.detail}` } : r;
      },
      divert(row) {
        const at = new Date().toISOString();
        if (row.why === 'pretsc-red') {
          const prior = readRepairRows(paths.stateRoot).some(r => r.pr === row.pr && r.head === row.head && r.result === 'rework');
          if (!prior) appendRepairRow(paths.stateRoot, { at, pr: row.pr, head: row.head, result: 'rework', cause: 'train-pretsc', why: row.detail });
        }
        noteRepairWake(paths.stateRoot, { at, pr: row.pr, head: row.head, freshness: true });
      },
    },
    async build(main, cars) {
      let commit = main; const merged: Car[] = []; const conflicts: { car: Car; why: string; withMain?: boolean }[] = [];
      for (const car of cars) {
        const tree = git(paths.repo, ['merge-tree', '--write-tree', commit, car.head]);
        const id = tree.out.split('\n')[0] ?? '';
        if (!tree.ok || !/^[0-9a-f]{40}$/.test(id)) {
          // With main alone too? The base may be a speculative train (main ⊕ train k), so ask origin/main itself (merge-tree exit code).
          const tip = git(paths.repo, ['rev-parse', 'origin/main']);
          const withMain = tip.ok && !git(paths.repo, ['merge-tree', '--write-tree', tip.out, car.head]).ok;
          conflicts.push({ car, why: `merge-tree conflict with main ⊕ ${merged.map((m) => '#' + m.pr).join(' ') || 'main'}`, withMain });
          continue;
        }
        const c = git(paths.repo, ['commit-tree', id, '-p', commit, '-p', car.head, '-m', `land-train +#${car.pr}`]);
        if (!c.ok) { conflicts.push({ car, why: 'commit-tree failed' }); continue; }
        commit = c.out; merged.push(car);
      }
      return { commit: merged.length ? commit : null, merged, conflicts };
    },
    async check(commit, main, cars, opts) {
      // A plain-main probe (no cars) still needs a PR argument for the preflight scripts' ledgers — 1 marks «main itself».
      const pr = String(cars[0]?.pr ?? 1);
      const timeoutMs = policy.check.timeoutSec * 1000;
      const env = { ...process.env, LAND_TSC_NO_CACHE: '1', ...(tscHosts ? { LAND_TSC_HOSTS: tscHosts } : {}) };
      const run = (kind: ShardKind) => { const [cmd, args, extra] = shardCommand(paths, kind, pr, commit, main, ''); return sh(cmd, args, { env: { ...env, ...extra }, timeoutMs }); };
      const [ratchet, tsc, iso] = await Promise.all([
        run('ratchet'),
        run('tsc'),
        opts.isolation ? run('isolation') : Promise.resolve({ rc: 0, out: 'isolation skipped (scene-only train)' }),
      ]);
      log(`LAND_TRAIN check ${commit.slice(0, 12)} on ${main.slice(0, 12)} ${JSON.stringify({ ratchet: ratchet.rc, tsc: tsc.rc, isolation: iso.rc })}`);
      return classifyCheck({ ratchet, tsc, isolation: iso });
    },
    async land(car, receipt) {
      const file = join(paths.stateRoot, 'land-graph', 'train-receipts', `${receipt.commit.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify({ status: 'passed', main: receipt.main, commit: receipt.commit, epoch: Date.now() / 1000, prs: receipt.prs, checks: receipt.checks, by: 'land-train' }) + '\n');
      const extra = join(paths.stateRoot, 'land-graph', 'train-receipts', 'extra-empty.json');
      writeFileSync(extra, '{}\n');
      const why = `land-train (12-04 05:57 bundled landing) — combined ${receipt.checks} passed on main ${receipt.main.slice(0, 12)} ⊕ train ${receipt.commit.slice(0, 12)} · same-head GREEN ${car.receipt}`;
      // Single writer: every lane that lands (this graph · other trains · the land graph) takes the same lock around the land command.
      // (flock missing — macOS without util-linux — = this run is the only writer it can see; it lands unlocked and says so.)
      const skipLine = skippedReviews.get(car.pr);
      const skipWhy = skipLine ? `${skipLine} · land-train` : null;
      if (skipWhy) appendLedger(paths.stateRoot, {
        at: new Date().toISOString(), pr: car.pr, head: car.head, mode: 'live', event: 'post-land-review-intent', why: skipWhy,
      });
      const landArgv = ['zsh', join(paths.tools, 'op-direct-land-v2.sh'), String(car.pr), car.head, skipLine ? `${why} · ${skipLine}` : why, extra];
      if (!hasFlock) log('LAND_TRAIN flock unavailable — landing without the shared single-writer lock');
      const r = await sh(hasFlock ? 'flock' : landArgv[0]!, hasFlock ? [paths.landLock, ...landArgv] : landArgv.slice(1),
        { env: { ...process.env, LAND_BATCH_RECEIPT: file, ELANOUS_ACTOR: process.env.ELANOUS_ACTOR ?? 'land-train' }, timeoutMs: policy.check.timeoutSec * 1000 });
      const last = r.out.split('\n').filter((l) => /STOP|REFUSE|OK batch-preflight/.test(l)).slice(-1)[0] ?? r.out.split('\n').filter(Boolean).slice(-1)[0] ?? '';
      // The merge API failing (GitHub transport · rate limit) or our timeout is not a verdict on the car → HOLD and requeue.
      if (r.rc !== 0) return { landed: false, held: landHeld(r.out, r.rc), detail: `rc=${r.rc} ${last}` };
      if (skipWhy) {
        const doneAt = new Date().toISOString();
        try {
          appendLedger(paths.stateRoot, { at: doneAt, doneAt, pr: car.pr, head: car.head, mode: 'live', event: 'landed', why: skipWhy });
        } catch (error) {
          log(`LAND_TRAIN #${car.pr} merged; post-land receipt will reconcile from intent: ${String(error)}`);
        }
        skippedReviews.delete(car.pr);
      }
      git(paths.repo, ['fetch', '-q', 'origin', 'main']);
      const sha = git(paths.repo, ['log', 'origin/main', '-n', '1', '--format=%H', `--grep=(#${car.pr})`]);
      return { landed: true, detail: last, ...(sha.ok && sha.out ? { mergeSha: sha.out } : {}) };
    },
    // Map-reduce shards: placed round robin on the policy's tsc hosts · empty = the capacity ranking (no facts = one pseudo host).
    shards: {
      async pool() {
        // LAND-REFUSAL-PATTERN (대표 12-06 09:3x «꺼진 gcp3 — 머신 원장을 보고 결정»): a pinned host the guardian ledger rules out
        // (unknown · retired · unhealthy · reserved) never takes a shard · all ruled out = the capacity ranking below.
        const pinned = tscPool.filter((h) => !ledgerRulesOut(h.host));
        if (pinned.length) return pinned;
        const ranked = capacityHosts().map((host) => ({ host, spot: policy.check.spotHosts.includes(host) }));
        return ranked.length ? ranked : [{ host: '', spot: false }];
      },
      run: (kind, host, commit, main, cars) => runShard(paths, policy, kind, host, commit, main, cars),
    },
    async sameTree(a, b) {
      const ta = git(paths.repo, ['rev-parse', `${a}^{tree}`]); const tb = git(paths.repo, ['rev-parse', `${b}^{tree}`]);
      return ta.ok && tb.ok && ta.out === tb.out;
    },
    brain: async (prompt) => {
      const { buildCliWorkflowDeps } = await import('../../cli/workflow.js');
      return buildCliWorkflowDeps().callLLM({ prompt });
    },
    history() {
      if (!existsSync(paths.ledgerFile)) return [];
      return readFileSync(paths.ledgerFile, 'utf8').split('\n').filter(Boolean).slice(-4000)
        .flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
    },
    // LAND-TRAIN-HOLD-REVIEW-REQUIRED: the intake's admission says whether this head still needs a review (land-review-hold.yaml).
    async verifyReceipt(car) {
      const current = await d.prNow(car.pr).catch(() => null);
      const head = fetchPrHead(paths.repo, car.pr);
      if (!current || !head) return { why: 'Pull request commit could not be verified', reboard: { to: head }, transient: true };
      const pr = { ...current, head };
      let patchId: string | undefined;
      if (pr.head !== car.head) {
        const match = identity.same(car.head, pr.head);
        if (!match.same) return { why: match.reason, reboard: { to: pr.head } };
        patchId = match.patchId;
      }
      // The repair ledger is append-only. Re-read on change, including an atomic wake-file replacement.
      const stamp = repairFiles.map(file => {
        const stat = statSync(file, { throwIfNoEntry: false });
        return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : '-';
      }).join('/');
      if (stamp !== repairStamp) {
        diverted = repairDiversions(paths.stateRoot);
        repairStamp = stamp;
      }
      const blocked = boardingBlock(d, pr, diverted, greenAfterDiversion(paths));
      if (blocked) return { why: blocked.why };
      const verdict = boardingEnvelope(d, paths.repo, pr, car.boarding);
      if (car.boarding && car.boarding.fingerprint !== verdict.fingerprint) {
        this.ledger({ event: 'train.boarding-envelope-fallback', pr: car.pr, head, reason: 'fingerprint mismatch' });
      }
      if ('why' in verdict) {
        if (verdict.lane === 'receipt') return { why: 'no GREEN receipt for current head', reboard: { to: head } };
        return { why: verdict.why };
      }
      if (patchId !== undefined) this.ledger({ event: 'train.car-follow', pr: car.pr, from: car.head, to: pr.head, patch_id: patchId });
      return { reviewRequired: verdict.lane === 'review', head, receipt: verdict.receipt, boarding: verdict };
    },
    securityRequired(car) {
      return car.reviewRequired === true || (postLandState?.advisory === true && (car.files === null || security4Hits(car.files).length > 0));
    },
    async review(car): Promise<ReviewResult> {
      // REVIEW-REFUSAL-NOT-REVIEWER: «no usable reviewer in any tier» names the hold — it never stops the ask (#43148 review: the
      // early return hid the head from REVIEW-LOOP, which owns reviewer choice, shortage cards and waiting).
      let supplyEmpty: string | null = null;
      try {
        const { liveReviewDecision } = await import('../../kit/review-mix/live.js');
        const dec = liveReviewDecision(car.pr, { stateRoot: paths.stateRoot });
        if (dec.reviewer === null) supplyEmpty = dec.line;
      } catch { /* the decision is unreadable: the ask below still goes to REVIEW-LOOP */ }
      // The verdict is the admission over EVERY review of this head (a FAIL stays a FAIL when a later reviewer clears · a CROWN/OP
      // waiver admits), not the latest record alone (12-05 #42831: Terra FAIL, then an ACP WARN on the same head boarded it).
      const pr = await d.prNow(car.pr).catch(() => null);
      const admission = pr ? reviewHoldOf(d, { ...pr, head: car.head }, { dir: car.receipt }) : null;
      const dispatch = await dispatchReview();
      // TRAIN-REVIEW-SELF-DISPATCH: no clearing review on this head → ask REVIEW-LOOP once (the ONE review ledger · via land-train)
      return trainReviewVerdict({
        admission, terra: d.terra?.(car.pr, car.head) ?? null, supplyEmpty,
        dispatch: () => dispatch(car, new Date()),
        record: (disp) => this.ledger({ event: 'train.review-dispatch', pr: car.pr, head: car.head, state: disp.state, line: disp.line.slice(0, 240), host: hostname() }),
      });
    },
    requestFix(car, findings) {
      // The land ledger's refusal row: the train manager (terminal owner of land refusals) cards the author for a stacked fix.
      appendLedger(paths.stateRoot, { at: new Date().toISOString(), pr: car.pr, head: car.head, mode: 'live', event: 'refused', cls: 'security-finding',
        why: `land-train review: security-4 defect — stacked fix on this head requested: ${findings.slice(0, 3).join('; ')}`.slice(0, 400) });
    },
    rememberLesson: trainLessonSink(paths.stateRoot, policy.check.timeoutSec * 1000, log),
    hostLoad() { const n = cpus().length; return n ? Math.round((loadavg()[0]! / n) * 100) / 100 : null; },
    predictor(): TrainPredictor {
      try { const p = JSON.parse(readFileSync(paths.predictorFile, 'utf8')) as TrainPredictor; return { cars: p.cars ?? {}, paths: p.paths ?? {} }; } catch { return { cars: {}, paths: {} }; }
    },
    savePredictor(p) { try { writeFileSync(paths.predictorFile, JSON.stringify(p) + '\n'); } catch { /* the next run starts from the previous file */ } },
    situations: () => loadTrainSituations(),
    supervise: liveSupervise(paths.stateRoot),
    // the measuring code's identity: every ledger event of this process carries it (rev) · the supervisor reads only its own rev
    codeRevision: () => LOADED_REVISION,
    lesson(line) { try { appendFileSync(paths.knowhowFile, line + '\n'); } catch (e) { log(`LAND_TRAIN lesson not written: ${String(e)}`); } },
    now: () => Date.now(),
    ledger(event) {
      // The review node records the skip before landing. Preserve that decision through same-diff head refreshes.
      if (event.event === 'train.review-skipped' && typeof event.pr === 'number' && postLandState?.advisory) {
        skippedReviews.set(event.pr, postLandState.receiptLine);
      } else if (event.event === 'train.review' && typeof event.pr === 'number') {
        skippedReviews.delete(event.pr);
      }
      const line = JSON.stringify({ at: new Date().toISOString(), ...event, ...(LOADED_REVISION ? { rev: LOADED_REVISION } : {}) });
      try { writeFileSync(paths.ledgerFile, line + '\n', { flag: 'a' }); } catch { /* ledger dir missing → stderr only */ }
      log(`LAND_TRAIN ${line}`);
    },
  };
}

/** Use the train manager's existing knowhow writer and instance root. */
export function trainLessonSink(stateRoot: string, timeoutMs: number, log: (line: string) => void) {
  return async (card: TrainAutopsyCard) => {
    const [cli, ...pre] = elanousCliArgv();
    const result = await sh(cli!, [...pre, '--config-dir', stateRoot, 'loop', 'agent', 'train-manager', 'knowhow', 'add',
      '--by', 'OP', '--title', card.title, '--situation', card.situation, '--prescription', card.prescription, '--kind', 'case'], { timeoutMs });
    if (result.rc !== 0) log(`LAND_TRAIN train manager lesson write failed (exit ${result.rc}): ${result.out.trim()}`);
  };
}

/** The last «review placement failed: <why>» line of a `self review` stderr ('' = none). */
export function placementFailureOf(stderr: string): string {
  const line = stderr.split('\n').reverse().find(l => l.startsWith(`${REVIEW_PLACEMENT_FAILED}:`));
  return line ? line.trim().slice(0, 240) : '';
}

export function loadLandTrainPolicyFile(path = process.env.ELANOUS_LAND_TRAIN_POLICY ?? LAND_TRAIN_POLICY): string { return readFileSync(path, 'utf8'); }

function liveReviewDispatcher(policy: LandTrainPolicy, paths: LivePaths) {
  return async () => {
    const { liveReviewIo } = await import('../../kit/stage-ledger/review-live.js');
    return (car: Car, now: Date) => dispatchTrainReview(liveReviewIo(paths.stateRoot), car.pr, car.head, now,
      { refreshAfterMs: policy.intake.holdBackoffSec * 1000, trainRepo: paths.repo });
  };
}

/** Queue intake sends asks through the same door as the train's review node. */
export function liveReviewAskAhead(policy: LandTrainPolicy, paths: LivePaths) {
  const dispatcher = liveReviewDispatcher(policy, paths);
  return async (car: Car, now: Date) => (await dispatcher())(car, now);
}

/** TRAIN-REVIEW-READBACK-EARLY: the live «review settled on this head» port for serveQueue — the ONE review ledger, re-projected only
 *  when the ledger file changed (size · mtime), so a parked car's per-pass check costs a stat. Unreadable = null (wait the backoff). */
export function liveSameReceiptIdentity(repo: string): (pr: number, oldHead: string, newHead: string) => boolean {
  const identity = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy });
  return (_pr, oldHead, newHead) => identity.same(oldHead, newHead).same;
}

export function liveReviewSettled(stateRoot: string, repo: string = process.cwd()): (pr: number, head: string) => boolean | null {
  const identity = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy });
  let key = ''; let proj: ReviewLedgerProjection | null = null;
  const path = stageLedgerPath(stateRoot, REVIEW_STAGE);
  return (pr, head) => {
    try {
      let k = 'absent';
      try { const st = statSync(path); k = `${st.size}:${st.mtimeMs}`; } catch { /* no ledger yet */ }
      if (k !== key || !proj) {
        const read = fileReviewLedgerStore(stateRoot).read();
        if (!read.ok) return null;
        proj = projectReviewLedger(read.rows); key = k;
      }
      return reviewSettledOn(proj, pr, head, (oldHead, newHead, verdict) =>
        identity.carries(verdict?.toLowerCase() === 'fail' ? 'review-fail' : 'review-clear', oldHead, newHead).same);
    } catch { return null; }
  };
}
