// LAND-TRAIN-BUNDLE v1 — live ports of graphs/land/train.yaml. They wrap what the landing lane proved by hand on 12-04 05:59–06:13
// (scratch train.sh: 4 trains · 17 lands): merge-tree train commit on main · ONE ratchet ⊕ tsc ⊕ isolation preflight on it ·
// op-direct-land-v2.sh per car with LAND_BATCH_RECEIPT (its TRAIN-LIGHT branch skips the per-PR preflights when the receipt names
// this PR@head, a main that is an ancestor of the current main, and is younger than the policy age). Every other guard of the land
// command (base · stale-base revert · name diff · waiver · JUD hold at merge · squash --match-head-commit) still runs per car.
// v2 absorbs the preflight scripts into graph nodes (map-reduce check units on the worker pool).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultLandDeps, refreshLandLocalGit } from '../../cli/land-graph-cli.js';
import { appendLedger, readHolds, readLedger, reviewHoldOf, vetoFor } from '../land-graph.js';
import { liveCapacityRanking } from '../land-check-hosts.js';
import { readSmartMergeReceipt } from '../smart-merge/body.js';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { parseTrainSituations, type TrainSituations } from './adapt.js';
import { seatStateRoot } from '../../loops/trigger-cli.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import type { Car, LandTrainPolicy, ShardKind } from './plan.js';
import { LAND_TRAIN_GRAPH, LAND_TRAIN_SITUATIONS, type ReviewResult, type ShardResult, type TrainPorts, type TrainPredictor } from './body.js';

export const LAND_TRAIN_POLICY = LAND_TRAIN_GRAPH.replace(/graphs\/land\/train\.yaml$/, 'graphs/policies/land-train.yaml');

export interface LivePaths { seatState: string; repo: string; tools: string; stateRoot: string; ledgerFile: string; landLock: string; predictorFile: string; knowhowFile: string }

export function livePaths(env: NodeJS.ProcessEnv = process.env): LivePaths {
  const seatState = seatStateRoot();
  const stateRoot = defaultLandDeps().stateRoot;
  return {
    seatState,
    // The train commit is built in this checkout (any clone of the repo with origin = GitHub): LAND_TRAIN_REPO, else the cwd.
    repo: env.LAND_TRAIN_REPO ?? process.cwd(),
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
function git(repo: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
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
export async function resolveCars(prs: readonly number[], paths: LivePaths = livePaths()): Promise<{ cars: Car[]; skipped: { pr: number; why: string; transient?: boolean }[] }> {
  const d = defaultLandDeps();
  const refusals = new Map<number, number>();
  try { for (const r of readLedger(d.stateRoot)) if (r.event === 'refused' && !r.synthetic) refusals.set(r.pr, (refusals.get(r.pr) ?? 0) + 1); } catch { /* no ledger yet */ }
  // 12-04 07:5x live lesson: prNow reads the local git latest and fails closed once it is stale; only the land graph's listPrs
  // refreshed it, and listPrs is refused during a GitHub cooldown → every PR was «pr unreadable». Refresh it here for exactly
  // these PRs (git fetch only, API 0 — works through a cooldown).
  try { refreshLandLocalGit(prs); } catch { /* prNow still fails closed on its own → transient skip */ }
  const cars: Car[] = []; const skipped: { pr: number; why: string; transient?: boolean }[] = [];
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
    if (veto) { skipped.push({ pr: n, why: `held: ${veto}`.slice(0, 200) }); continue; }
    // The head is read fresh from GitHub's ref (a cached PR view may be minutes old · 12-04 07:21 lane lesson): the fetched ref wins.
    const head = fetched.get(n) ?? fetchPrHead(paths.repo, n);
    if (head === null) { skipped.push({ pr: n, why: 'PR head ref unreadable (fetch failed)', transient: true }); continue; }
    if (head !== pr.head) pr = { ...pr, head };
    const receipt = d.receipt(n, pr.head) ?? smartMergeCarried(d, n, pr.head);
    if (!receipt) { skipped.push({ pr: n, why: `no same-head GREEN receipt @${pr.head.slice(0, 12)}` }); continue; }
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
    if (rh && !rh.admit && rh.cls !== 'review-required') { skipped.push({ pr: n, why: rh.why }); continue; }
    cars.push({ pr: n, head: pr.head, files: pr.files.length ? pr.files : null, changedLines: lines, priorRefusals: refusals.get(n) ?? 0, receipt: receipt.dir,
      ...(rh && !rh.admit ? { reviewRequired: true } : {}) });
  }
  return { cars, skipped };
}

/** A smart-merge head (merge commit of main into the PR, verify green: markers · revert guard · stale base · changed-file tsc ⊕
 *  focused on remote hosts) carries the same-head GREEN receipt of the head it merged into — the PR's own diff was proven there
 *  and the merge was verified on top (receipt survives a main merge · 대표 11-28). The train's combined check still runs on it. */
export function smartMergeCarried(d: { stateRoot: string; receipt(pr: number, head: string): { dir: string } | null }, pr: number, head: string): { dir: string } | null {
  const sm = readSmartMergeReceipt(join(d.stateRoot, 'land-graph'), pr, head);
  if (!sm || sm.headAfter !== head || sm.verify.checks !== 'green') return null;
  return d.receipt(pr, sm.headBefore) ?? smartMergeCarriedOnce(d, pr, sm.headBefore);
}
// One more hop (a car merged twice while parked) — never a loop.
function smartMergeCarriedOnce(d: { stateRoot: string; receipt(pr: number, head: string): { dir: string } | null }, pr: number, head: string): { dir: string } | null {
  const sm = readSmartMergeReceipt(join(d.stateRoot, 'land-graph'), pr, head);
  return sm && sm.headAfter === head && sm.verify.checks === 'green' ? d.receipt(pr, sm.headBefore) : null;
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
export function shardCommand(paths: LivePaths, kind: ShardKind, pr: string, commit: string, main: string, placed: string, ranked: () => string[] = capacityHosts): [string, string[], Record<string, string>] {
  const order = placed ? [placed, ...ranked().filter((h) => h !== placed)] : ranked();
  if (kind === 'tsc') return ['zsh', [join(paths.tools, 'enqueue-tsc-preflight.sh'), pr, commit, main, paths.repo], { LAND_TSC_HOSTS: order.join(' ') }];
  if (kind === 'isolation') return [process.execPath, [REMOTE_RUNNER, 'isolation', pr, commit, main, '--repo', paths.repo, ...(order.length ? ['--hosts', order.join(' ')] : [])], {}];
  return ['zsh', [join(paths.tools, 'enqueue-ratchet-preflight.sh'), pr, commit, main, paths.repo],
    { ...(order[0] ? { LAND_RATCHET_HOST: order[0] } : {}), ...(order[1] ? { LAND_RATCHET_FALLBACK: order[1] } : {}) }];
}

/** One check shard (the v1 preflight scripts, one per shard) on one pool host · a spot host that dies under it = preempted. */
async function runShard(paths: LivePaths, policy: LandTrainPolicy, kind: ShardKind, host: { host: string; spot: boolean }, commit: string, main: string, cars: readonly Car[]): Promise<ShardResult> {
  const pr = String(cars[0]?.pr ?? 1);
  const env = { ...process.env, LAND_TSC_NO_CACHE: '1' };
  const timeoutMs = policy.check.timeoutSec * 1000;
  const [cmd, args, extra] = shardCommand(paths, kind, pr, commit, main, host.host);
  const r = await sh(cmd, args, { env: { ...env, ...extra }, timeoutMs });
  const detail = `${kind} rc=${r.rc} · ${r.out.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300)}`;
  if (r.rc === 0) return { verdict: 'green', detail };
  if (unmeasuredRc(r.rc)) return { verdict: host.spot && r.rc !== 2 ? 'preempted' : 'unmeasured', detail, signature: `${kind}:${r.rc}` };
  return { verdict: 'red', detail, signature: JSON.stringify([kind, r.rc, failLines(r.out)]), failingFiles: [...new Set(namedFiles(r.out))] };
}

/** The train manager's situations (graphs/land/train-situations.yaml). */
export function loadTrainSituations(path = process.env.ELANOUS_LAND_TRAIN_SITUATIONS ?? LAND_TRAIN_SITUATIONS): TrainSituations { return parseTrainSituations(readFileSync(path, 'utf8')); }

export function livePorts(policy: LandTrainPolicy, paths: LivePaths = livePaths(), log: (line: string) => void = (l) => console.error(l)): TrainPorts {
  const d = defaultLandDeps();
  const tscPool = policy.check.tscHosts.split(/\s+/).filter(Boolean).map((host) => ({ host, spot: policy.check.spotHosts.includes(host) }));
  mkdirSync(join(paths.stateRoot, 'land-graph', 'train-receipts'), { recursive: true });
  // Empty = the tsc preflight resolves its own hosts (the guardian's hosts.pregate fact).
  const tscHosts = policy.check.tscHosts;
  const hasFlock = spawnSync('flock', ['--version'], { encoding: 'utf8' }).status === 0;
  return {
    async main() {
      git(paths.repo, ['fetch', '-q', 'origin', 'main']);
      const m = git(paths.repo, ['rev-parse', 'origin/main']);
      if (!m.ok) throw new Error('origin/main unreadable in ' + paths.repo);
      return m.out;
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
        if (tscPool.length) return tscPool;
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
    securityRequired(car) { return car.reviewRequired === true; },
    async review(car): Promise<ReviewResult> {
      await new Promise<void>((done) => {
        const child = spawnElanous(['self', 'review', String(car.pr)], { stdio: 'ignore' });
        const timer = setTimeout(() => child.kill('SIGTERM'), policy.check.timeoutSec * 1000);
        child.on('close', () => { clearTimeout(timer); done(); });
        child.on('error', () => { clearTimeout(timer); done(); });
      });
      const t = d.terra?.(car.pr, car.head) ?? null;
      // The verdict is the admission over EVERY review of this head (a FAIL stays a FAIL when a later reviewer clears · a CROWN/OP
      // waiver admits), not the latest record alone (12-05 #42831: Terra FAIL, then an ACP WARN on the same head boarded it).
      const pr = await d.prNow(car.pr).catch(() => null);
      const rh = pr ? reviewHoldOf(d, { ...pr, head: car.head }, { dir: car.receipt }) : null;
      const securityFindings = t?.securityFindings.filter(Boolean) ?? [];
      const findings = t?.mustFix ?? [];
      if (!rh) return { verdict: 'none', securityFindings, findings: ['PR unreadable after review'] };
      if (rh.admit) return { verdict: 'PASS', securityFindings, findings };
      if (rh.cls === 'review-required') return { verdict: 'none', securityFindings, findings };
      return { verdict: 'FAIL', securityFindings, findings: [rh.why, ...findings] };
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
    lesson(line) { try { appendFileSync(paths.knowhowFile, line + '\n'); } catch (e) { log(`LAND_TRAIN lesson not written: ${String(e)}`); } },
    now: () => Date.now(),
    ledger(event) {
      const line = JSON.stringify({ at: new Date().toISOString(), ...event });
      try { writeFileSync(paths.ledgerFile, line + '\n', { flag: 'a' }); } catch { /* ledger dir missing → stderr only */ }
      log(`LAND_TRAIN ${line}`);
    },
  };
}

export function loadLandTrainPolicyFile(path = process.env.ELANOUS_LAND_TRAIN_POLICY ?? LAND_TRAIN_POLICY): string { return readFileSync(path, 'utf8'); }
