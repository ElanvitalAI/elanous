// LAND-TRAIN-BUNDLE v1 — live ports of graphs/land/train.yaml. They wrap what the landing lane proved by hand on 12-04 05:59–06:13
// (scratch train.sh: 4 trains · 17 lands): merge-tree train commit on main · ONE ratchet ⊕ tsc ⊕ isolation preflight on it ·
// op-direct-land-v2.sh per car with LAND_BATCH_RECEIPT (its TRAIN-LIGHT branch skips the per-PR preflights when the receipt names
// this PR@head, a main that is an ancestor of the current main, and is younger than the policy age). Every other guard of the land
// command (base · stale-base revert · name diff · waiver · JUD hold at merge · squash --match-head-commit) still runs per car.
// v2 absorbs the preflight scripts into graph nodes (map-reduce check units on the worker pool).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { loadavg, cpus, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultLandDeps, refreshLandLocalGit } from '../../cli/land-graph-cli.js';
import { appendLedger, readHolds, readLedger, reviewHoldOf, vetoFor } from '../land-graph.js';
import { appendRepairRow, noteRepairWake, readRepairRows, readRepairWake } from '../../kit/smart-merge/repair-lane.js';
import { liveCapacityRanking } from '../land-check-hosts.js';
import { readGreenSmartMergeParent } from '../smart-merge/body.js';
import { parseTrainSituations, type TrainSituations } from './adapt.js';
import { seatStateRoot } from '../../loops/trigger-cli.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../kit/receipt-identity/index.js';
import type { Car, LandTrainPolicy, ShardKind } from './plan.js';
import { dispatchTrainReview, reviewSettledOn, trainReviewVerdict } from './review-dispatch.js';
import { fileReviewLedgerStore, projectReviewLedger, REVIEW_STAGE, type ReviewLedgerProjection } from '../../kit/stage-ledger/review.js';
import { stageLedgerPath } from '../../kit/stage-ledger/index.js';
import { REVIEW_PLACEMENT_FAILED } from '../../agent-substrate/review-placement.js';
import { LAND_TRAIN_GRAPH, LAND_TRAIN_SITUATIONS, type ReviewResult, type ShardResult, type TrainPorts, type TrainPredictor } from './body.js';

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

/** PR numbers → cars (same-head GREEN receipt = admission ticket · base main · not draft). Refusals come back with a reason. */
export async function resolveCars(prs: readonly number[], paths: LivePaths = livePaths()): Promise<{ cars: Car[]; skipped: { pr: number; why: string; transient?: boolean; hold?: { head: string } }[] }> {
  const d = defaultLandDeps();
  const refusals = new Map<number, number>();
  try { for (const r of readLedger(d.stateRoot)) if (r.event === 'refused' && !r.synthetic) refusals.set(r.pr, (refusals.get(r.pr) ?? 0) + 1); } catch { /* no ledger yet */ }
  // 12-04 07:5x live lesson: prNow reads the local git latest and fails closed once it is stale; only the land graph's listPrs
  // refreshed it, and listPrs is refused during a GitHub cooldown → every PR was «pr unreadable». Refresh it here for exactly
  // these PRs (git fetch only, API 0 — works through a cooldown).
  try { refreshLandLocalGit(prs); } catch { /* prNow still fails closed on its own → transient skip */ }
  const diverted = new Set([
    ...(readRepairWake(paths.stateRoot)?.prs ?? []).filter(r => r.freshness).map(r => `${r.pr}@${r.head}`),
    ...readRepairRows(paths.stateRoot).filter(r => r.result === 'rework' && r.cause === 'train-pretsc' && !r.synthetic).map(r => `${r.pr}@${r.head}`),
  ]);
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
    // LAND-TRAIN-HOLD-REVIEW-REQUIRED: a land hold / JUD veto boards no train (the land graph honoured it; the train did not).
    const veto = vetoFor(d, readHolds(d.stateRoot), pr);
    if (veto) { skipped.push({ pr: n, why: `held: ${veto}`.slice(0, 200), hold: { head: pr.head } }); continue; }
    // The head is read fresh from GitHub's ref (a cached PR view may be minutes old · 12-04 07:21 lane lesson): the fetched ref wins.
    const head = fetched.get(n) ?? fetchPrHead(paths.repo, n);
    if (head === null) { skipped.push({ pr: n, why: 'PR head ref unreadable (fetch failed)', transient: true }); continue; }
    if (head !== pr.head) pr = { ...pr, head };
    if (diverted.has(`${n}@${pr.head}`)) {
      skipped.push({ pr: n, why: 'freshness diverted this head to the repair lane' });
      continue;
    }
    const receipt = trainReceipt(d, n, pr.head);
    if (!receipt || ('red' in receipt && receipt.red)) {
      const admission = reviewHoldOf(d, pr, null);
      if (admission && !admission.admit && admission.cls === 'receipt-security-repair') {
        skipped.push({ pr: n, why: admission.why, transient: true });
      } else {
        skipped.push({ pr: n, why: `no same-head GREEN receipt @${pr.head.slice(0, 12)}` });
      }
      continue;
    }
    const base = git(paths.repo, ['merge-base', 'origin/main', pr.head]);
    const stat = base.ok ? git(paths.repo, ['diff', '--numstat', base.out, pr.head]) : { ok: false, out: '' };
    const lines = stat.ok ? stat.out.split('\n').filter(Boolean).reduce((s, l) => s + (Number(l.split('\t')[0]) || 0) + (Number(l.split('\t')[1]) || 0), 0) : 0;
    // 12-04 live lesson: a head carrying merge conflict markers (a stale receipt survived a bad main merge) never boards.
    // Only lines the PR itself adds are read (base..head diff) — a marker-shaped literal already on main is not this PR's.
    const added = base.ok ? git(paths.repo, ['diff', '-U0', '--no-color', base.out, pr.head]) : { ok: false, out: '' };
    if (!added.ok) { skipped.push({ pr: n, why: 'head diff unreadable (merge-base missing)', transient: true }); continue; }
    if (hasConflictMarkers(added.out)) { skipped.push({ pr: n, why: 'conflict markers in the head — never boards (repair first)' }); continue; }
    // LAND-TRAIN-HOLD-REVIEW-REQUIRED (12-05 #42826 · #42831): a held mark or a FAIL on this head never boards (definitive skip:
    // the lane re-appends after a new head); no clearing review yet → the car boards and the review node reviews it first.
    const rh = reviewHoldOf(d, pr, receipt);
    if (rh && !rh.admit && rh.cls !== 'review-required' && rh.cls !== 'receipt-security-repair') {
      // TRAIN-INTAKE-REVIEW-PARK: a review FAIL / hold mark can lift on this same head (waiver · policy · reader) — the serve keeps
      // it queued and re-reads this admission every hold backoff instead of dropping it until a new head.
      skipped.push({ pr: n, why: rh.why, hold: { head: pr.head } });
      continue;
    }
    cars.push({ pr: n, head: pr.head, files: pr.files.length ? pr.files : null, changedLines: lines, priorRefusals: refusals.get(n) ?? 0, receipt: receipt.dir,
      ...(rh && !rh.admit && rh.cls === 'review-required' ? { reviewRequired: true } : {}),
      ...(rh?.admit && (rh.via === 'clear' || rh.via === 'carried') ? { reviewCleared: true } : {}) });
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
async function runShard(paths: LivePaths, policy: LandTrainPolicy, kind: ShardKind, host: { host: string; spot: boolean }, commit: string, main: string, cars: readonly Car[], pretscHosts?: readonly string[]): Promise<ShardResult> {
  let lines = '';
  try { lines = readFileSync(paths.ledgerFile, 'utf8'); } catch { /* first attempt */ }
  const excluded = repeatedUnmeasuredHosts(lines, kind, cars);
  const eligible = (h: string) => h && !excluded.has(h) && !ledgerRulesOut(h);
  const pretscOrder = pretscHosts?.filter(eligible);
  const chosen = pretscOrder ? pretscOrder[0] : [host.host, ...capacityHosts()].find(eligible);
  if (!chosen) return { verdict: 'unmeasured', detail: `${kind}: no eligible shard host`, signature: `${kind}:no-eligible-host` };
  const pr = String(cars[0]?.pr ?? 1);
  const env = { ...process.env, LAND_TSC_NO_CACHE: '1', LAND_RATCHET_FALLBACK: '' };
  const timeoutMs = (pretscOrder ? policy.freshness.pretscTimeoutSec : policy.check.timeoutSec) * 1000;
  const [cmd, args, extra] = shardCommand(paths, kind, pr, commit, main, chosen, () => pretscOrder ?? [], excluded);
  const r = await sh(cmd, args, { env: { ...env, ...extra }, timeoutMs });
  const errors = failLines(r.out);
  const detail = `${pretscOrder ? 'pre-' : ''}${kind}@${chosen} rc=${r.rc} · ${r.out.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300)}`;
  const verdict = r.rc === 0 ? 'green' : unmeasuredRc(r.rc) || (pretscOrder && (r.rc !== 1 || !/^TSC_PREFLIGHT result=failed\b/m.test(r.out))) ? 'unmeasured' : 'red';
  const carsKey = JSON.stringify(cars.map(c => [c.pr, c.head]).sort((a, b) => Number(a[0]) - Number(b[0])));
  try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt', shard: kind, host: chosen, carsKey, verdict }) + '\n'); } catch { /* next attempt starts without this history */ }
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

export function livePorts(policy: LandTrainPolicy, paths: LivePaths = livePaths(), log: (line: string) => void = (l) => console.error(l)): TrainPorts {
  const d = defaultLandDeps();
  const identity = createReceiptIdentity({ git: gitAt(paths.repo), policy: loadReceiptIdentityPolicy });
  const dispatchReview = liveReviewDispatcher(policy, paths);
  const tscPool = policy.check.tscHosts.split(/\s+/).filter(Boolean).map((host) => ({ host, spot: policy.check.spotHosts.includes(host) }));
  mkdirSync(join(paths.stateRoot, 'land-graph', 'train-receipts'), { recursive: true });
  // Empty = the tsc preflight resolves its own hosts (the guardian's hosts.pregate fact).
  const tscHosts = policy.check.tscHosts;
  const hasFlock = spawnSync('flock', ['--version'], { encoding: 'utf8' }).status === 0;
  return {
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
        return { base: base.out, behind: Number(count.out), ageH: Math.max(0, (Date.now() - Number(date.out) * 1000) / 3_600_000), conflict: tree.status === 1 };
      },
      pretsc(car, commit, main) {
        const ranked = capacityHosts();
        const pinned = policy.freshness.pretscHosts.split(/\s+/).filter(h => ranked.includes(h));
        // Check the merged car's changed roots against main.
        return runShard(paths, policy, 'tsc', { host: '', spot: false }, commit, main, [car], pinned.length ? pinned : ranked);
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
      const landArgv = ['zsh', join(paths.tools, 'op-direct-land-v2.sh'), String(car.pr), car.head, why, extra];
      if (!hasFlock) log('LAND_TRAIN flock unavailable — landing without the shared single-writer lock');
      const r = await sh(hasFlock ? 'flock' : landArgv[0]!, hasFlock ? [paths.landLock, ...landArgv] : landArgv.slice(1),
        { env: { ...process.env, LAND_BATCH_RECEIPT: file, ELANOUS_ACTOR: process.env.ELANOUS_ACTOR ?? 'land-train' }, timeoutMs: policy.check.timeoutSec * 1000 });
      const last = r.out.split('\n').filter((l) => /STOP|REFUSE|OK batch-preflight/.test(l)).slice(-1)[0] ?? r.out.split('\n').filter(Boolean).slice(-1)[0] ?? '';
      // The merge API failing (GitHub transport · rate limit) or our timeout is not a verdict on the car → HOLD and requeue.
      if (r.rc !== 0) return { landed: false, held: landHeld(r.out, r.rc), detail: `rc=${r.rc} ${last}` };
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
      if (!current || !head) return { why: 'Pull request commit could not be verified', reboard: { to: head } };
      const pr = { ...current, head };
      let patchId: string | undefined;
      if (pr.head !== car.head) {
        const match = identity.same(car.head, pr.head);
        if (!match.same) return { why: match.reason, reboard: { to: pr.head } };
        patchId = match.patchId;
      }
      const receipt = trainReceipt(d, car.pr, pr.head);
      if (!receipt || ('red' in receipt && receipt.red)) return { why: 'no GREEN receipt for current head', reboard: { to: pr.head } };
      const rh = reviewHoldOf(d, pr, receipt);
      if (!rh) return { why: 'Receipt review information could not be verified' };
      if (patchId !== undefined && (rh.admit || rh.cls === 'review-required')) this.ledger({ event: 'train.car-follow', pr: car.pr, from: car.head, to: pr.head, patch_id: patchId });
      if (rh.admit) return { reviewRequired: false, head: pr.head, receipt: receipt.dir };
      if (rh.cls === 'review-required') return { reviewRequired: true, head: pr.head, receipt: receipt.dir };
      return { why: rh.why };
    },
    securityRequired(car) { return car.reviewRequired === true; },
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
      const line = JSON.stringify({ at: new Date().toISOString(), ...event, ...(LOADED_REVISION ? { rev: LOADED_REVISION } : {}) });
      try { writeFileSync(paths.ledgerFile, line + '\n', { flag: 'a' }); } catch { /* ledger dir missing → stderr only */ }
      log(`LAND_TRAIN ${line}`);
    },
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
