// kit/feature-overlap live — the map's nodes from the ledgers that already exist (no new store) ⊕ read-only git.
//   open PRs      → kit/work-pull/open-pr-pages readAllOpenPrs (the governed open-PR snapshot · files included · no new gh call)
//   ready         → a PREGATE-GREEN receipt directory of the same head (<seat-state>/RES/evidence/PREGATE-GREEN/<pr>-<head12>-…)
//   landing-queue → the land graph ledger's latest decision on the current head is land / wait (slot)
//   claimed       → fed-state work events (claimed · not yet pr-opened / done / blocked · #40809) ⊕ the board cell (named paths ·
//                   cited docs · D-ids · done-when) · a yellow cell held by the seat
//   wip           → the claiming hand's worktree (kit/hand-release findWorktrees · the branch naming the cell) — real diff
//   liveness      → els panes (the hand's tab: activity · closed) · diff mtimes · commit / push times · receipt time · claim time ·
//                   the hand return ritual (fed-state hand:released) · cell green
// Fail-open per source: an unreadable source is listed in `unmeasured` and its nodes are left out (never guessed).
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadLivenessPolicy, type Evidence, type LivenessPolicy } from '../pin-liveness/index.js';
import { buildOverlapMap, loadOverlapPolicy, overlapPeersOf, type FeatureNode, type OverlapMap, type OverlapPolicy } from './index.js';
import { cachedMergeTreeConflicts, commitTimeMs, commitTimesBatch, fetchPrHead, hasCommit, localPrRefHead, localPrRefHeads, prHeadFiles, prHeadSymbols, spawnGit, worktreeDiff, type GitRunner, type HeadFilesCache } from './git.js';
import { liveGhGovernorPolicy, type GhGovernorPolicy } from '../gh-governor/index.js';
import { assessLocalGitLatest, lastOpenPrSnapshotFile, type LocalGitFreshness, type LocalGitLatestState, type OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import { runningFleet } from './inventory.js';
import { pregateLaneDir } from '../receipt/index.js';

/* eslint-disable @typescript-eslint/no-require-imports */
const req = <T>(p: string): T => require(p) as T;

export interface LiveOverlapOpts {
  readonly stateRoot?: string; readonly repo?: string; readonly nowMs?: number;
  readonly policy?: OverlapPolicy; readonly liveness?: LivenessPolicy; readonly git?: GitRunner;
  /** fetch missing queued heads into the object store (no ref written) — default true */
  readonly fetch?: boolean;
  /** Optional repo slug / governor policy / open PRs for local-git-latest lookup (defaults to live repo/snapshot). */
  readonly slug?: string | null;
  readonly governorPolicy?: GhGovernorPolicy | null;
  readonly openPrs?: readonly OpenPrRecord[];
  /** Immutable commit IDs from the caller's tick. Null means that Git was unavailable. */
  readonly gitSnapshot?: Pick<LocalGitLatestState, 'mainSha' | 'prHeads'> | null;
  /** WORK-NEXT-GIT-SINGLE-FLIGHT — never spawn git (claim-time doors): commit facts from the shared commit-time cache only
   *  (kit/git-read-cache cacheOnlyGitRunner) · PR files from the snapshot · no worktree diffs. */
  readonly gitFree?: boolean;
  /** With a deadline: 'skip' answers the heads left over without git and names their number in `unmeasured`, and what was read is
   *  saved for the next reader. The default throws, for a caller that checkpoints each PR itself. */
  readonly onBudget?: 'throw' | 'skip';
}
export interface LiveOverlap { readonly map: OverlapMap; readonly unmeasured: readonly string[]; readonly version: string | null;
  /** onBudget 'skip' · how many PR heads the time ran out on */
  readonly unread?: { readonly heads: number; readonly of: number } }

const PATH_TOKEN = /(?:^|[\s`'"(\[,])((?:src|scripts|graphs|docs|test|tests|apps|packages|bin|catalog)\/[\w@./-]*[\w-])/gu;
/** Paths a cell names in its own text (title · body · done-when · refs) — the claim-time prediction. */
export function predictedPaths(text: string): string[] {
  return [...new Set([...text.matchAll(PATH_TOKEN)].map(m => m[1]!.replace(/[.,]+$/u, '')))].sort();
}
/** Concepts of a cell: `cell:<id>` · `doc:<path>` (a cited .md) · `decision:D-nn`. */
export function cellConcepts(id: string, text: string, refs: readonly string[]): string[] {
  const docs = [...refs, ...predictedPaths(text)].filter(r => /\.md$/u.test(r)).map(r => `doc:${r}`);
  const ds = [...text.matchAll(/\bD-?\d{1,4}\b/gu)].map(m => `decision:${m[0].replace(/^D-?/u, 'D-')}`);
  return [...new Set([`cell:${id}`, ...docs, ...ds])].sort();
}

const upper = (s: string | undefined | null): string => (s ?? '').split('/')[0]!.trim().toUpperCase();
const ms = (iso: string | undefined | null): number | null => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

export function liveOverlapMap(o: LiveOverlapOpts = {}): LiveOverlap {
  const walk = prepareOverlapWalk(o);
  return walk.finish(walk.cars.map(car => car.measure()));
}

/** The files the open-PR list already carries for this very head. Null when the list is of another head or was cut, and then git answers.
 *  OVERLAP-READS-THE-LIST (12-23): 902 of 1,044 PRs stayed unread in 45 s, one `git diff` each, while the list in hand named the files of all. */
export function listedFiles(p: Pick<OpenPrRecord, 'headRefOid' | 'files' | 'changedFiles'>, head: string): string[] | null {
  if (p.headRefOid.toLowerCase() !== head.toLowerCase() || !p.files.length || p.changedFiles !== p.files.length) return null;
  return [...new Set(p.files.map(f => f.path))].sort();
}

function sharedPrCopy(stateRoot: string, slug: string | null, cwd: string, nowMs: number): { prs: OpenPrRecord[]; at: number; old: boolean } | null {
  const limits = liveGhGovernorPolicy()?.snapshot;
  const f = limits ? lastOpenPrSnapshotFile(stateRoot, { slug, cwd }, limits.staleMaxSec * 1000, nowMs) : null; // a landing drops the file: the dropped one still names the rest
  const age = f ? (nowMs - f.fetchedAt) / 1000 : Infinity; // not-policy: unit conversion
  return f && limits && age < limits.staleMaxSec ? { prs: [...f.prs], at: f.fetchedAt, old: age >= limits.ttlSec } : null;
}

/** Keep the synchronous map for other callers. The train can checkpoint each PR before
 * assembling the complete graph, including edges between dirty and clean cars. */
export function prepareOverlapWalk(o: LiveOverlapOpts, remainingMs?: () => number) {
  const nowMs = o.nowMs ?? Date.now();
  const policy = o.policy ?? loadOverlapPolicy();
  const liveness = o.liveness ?? loadLivenessPolicy();
  const runner: GitRunner = o.gitFree ? req<typeof import('../git-read-cache/index.js')>('../git-read-cache/index.js').cacheOnlyGitRunner() : o.git ?? spawnGit;
  // The shared repo may be a partial clone. A missing tree/blob must not trigger a fetch per PR.
  const snapshotGit: GitRunner = o.gitSnapshot === undefined ? runner
    : (cwd, args, timeout, opts) => runner(cwd, args, timeout, { ...opts, noLazyFetch: true });
  // The PR walk and the final pair comparisons share one deadline.
  let cut = 0, unreadHeads = 0;
  const git: GitRunner = !remainingMs ? snapshotGit : (cwd, args, timeout, opts) => {
    const left = remainingMs();
    if (left <= 0 && o.onBudget === 'skip') { cut++; return { status: 124, out: '' }; } // not-policy: the exit code of a timeout
    if (left <= 0) throw new Error('Overlap tick budget exhausted');
    const r = snapshotGit(cwd, args, Math.min(timeout, left), opts);
    if (r.status === null) cut++; // it started in time and did not finish
    return r;
  };
  const t = policy.gitTimeoutMs;
  const unmeasured: string[] = [];
  const miss = (what: string, e: unknown): void => { unmeasured.push(`${what} (${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 120)})`); };
  const stateRoot = o.stateRoot ?? req<typeof import('../../autopilot/state-paths.js')>('../../autopilot/state-paths.js').elanousStateRoot();
  const repo = o.repo ?? req<typeof import('../../release-loop/green-triage.js')>('../../release-loop/green-triage.js').HQ_REPO_DIR;
  const seatStateRoot = req<typeof import('../../knowledge/docs-roots.js')>('../../knowledge/docs-roots.js').defaultSeatStateRoot();
  const base = 'origin/main';

  // board (current release) ─────────────────────────────────────────────────────────────────────────────────────────
  let version: string | null = null;
  const cells = new Map<string, { status: string; owner: string; text: string; refs: string[]; doneWhen: string | null; updatedAt: number | null }>();
  try {
    version = req<typeof import('../../release-loop/working-version.js')>('../../release-loop/working-version.js').liveWorkingVersion().version;
    for (const i of req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js').listChecklist(version).items) {
      const refs = i.refs ?? [];
      cells.set(i.id, { status: i.status, owner: upper(i.writer?.seat ?? i.owner), text: [i.title, i.body ?? '', i.doneCriterion ?? '', i.source ?? '', refs.join(' ')].join('\n'), refs, doneWhen: i.doneCriterion ?? null,
        updatedAt: ms((i as { updatedAt?: string }).updatedAt) });
    }
  } catch (e) { miss('board', e); }

  // tabs (els panes) ─────────────────────────────────────────────────────────────────────────────────────────────────
  let tabs: Map<string, number | null> | null = null;
  try {
    const src = req<typeof import('../../steward/space/sources.js')>('../../steward/space/sources.js');
    const run = req<typeof import('../../instance/spawn-elanous.js')>('../../instance/spawn-elanous.js');
    const r = run.spawnElanousSync(['side', 'ls', '--json'], { encoding: 'utf8', timeout: t });
    const views = src.parsePanes(JSON.parse(String(r.stdout ?? '')), nowMs);
    // exited / done panes are closed tabs (left out) · working = alive now · idle = alive until it went quiet
    tabs = new Map(views.filter(v => v.activity !== 'exited' && v.activity !== 'done')
      .map(v => [v.seat, v.activity === 'working' ? nowMs : v.lastActiveMs ?? (v.idleForMs !== null ? nowMs - v.idleForMs : null)] as const));
  } catch (e) { miss('tabs', e); }

  // fed-state: work events ⊕ released rituals ─────────────────────────────────────────────────────────────────────────
  const claims = new Map<string, { seat: string; cell: string; at: number }>();
  try {
    const we = req<typeof import('../../fed-state/work-event.js')>('../../fed-state/work-event.js');
    const facts = req<typeof import('../../fed-state/ledger.js')>('../../fed-state/ledger.js')
      .readFacts({ only: { types: [...we.HAND_WORK_FACTS.types, 'hand'], states: [...we.HAND_WORK_FACTS.states!, 'released'] } }).facts;
    const events = we.handWorkEvents(facts);
    for (const e of events) {
      const k = `${e.seat}|${e.cell}`;
      if (e.event === 'claimed') claims.set(k, { seat: e.seat, cell: e.cell, at: ms(e.ts) ?? nowMs });
      else claims.delete(k);
    }
    for (const f of facts) if (f.type === 'hand' && f.state === 'released' && f.seat && f.cell) {
      const k = `${upper(f.seat)}|${f.cell}`; const c = claims.get(k);
      if (c && (ms(f.ts) ?? 0) >= c.at) claims.delete(k);
    }
  } catch (e) { miss('work-events', e); }

  const nodes: FeatureNode[] = [];
  // claimed / wip nodes ──────────────────────────────────────────────────────────────────────────────────────────────
  let handRelease: { seatsRoot: string; depth: number } | null = null;
  try {
    const p = req<typeof import('../hand-release/index.js')>('../hand-release/index.js').loadHandReleasePolicy();
    handRelease = { seatsRoot: join(dirname(seatStateRoot), p.seatsDir), depth: p.worktreeDepth };
  } catch (e) { miss('hand-worktrees', e); }
  for (const c of claims.values()) {
    const cell = cells.get(c.cell);
    if (!cell) continue;
    const ended = cell.status === 'green' ? 'cell-green' : cell.owner && cell.owner !== c.seat ? 'cell-moved' : tabs && !tabs.has(c.seat) ? 'tab-closed' : null;
    const tabAt = tabs?.get(c.seat) ?? null;
    const evidence: Evidence[] = [{ source: 'claim', atMs: c.at }, { source: 'cell-lease', atMs: cell.updatedAt }, { source: 'tab', atMs: tabAt }];
    let stage: FeatureNode['stage'] = 'claimed';
    let files = predictedPaths(cell.text);
    if (handRelease && !ended && !o.gitFree) {
      try {
        const hr = req<typeof import('../hand-release/worktrees.js')>('../hand-release/worktrees.js');
        const seatDir = join(handRelease.seatsRoot, c.seat);
        const names = req<typeof import('../hand-release/index.js')>('../hand-release/index.js').namesCell;
        // only the trees whose branch names the cell are read (branch from the HEAD file · head ⊕ branch · bounded git) —
        // LOOP-TICK-ORPHANS: describing every hand tree (≈600 × 5 git · status --ignored) kept the tick past its timeout.
        const wt = existsSync(seatDir) ? hr.findWorktrees(seatDir, handRelease.depth, handRelease.seatsRoot, { branch: b => names(b, c.cell), light: true, timeoutMs: t })
          .find(w => w.branch && names(w.branch, c.cell)) : undefined;
        const d = wt ? worktreeDiff(git, wt.path, base, t) : null;
        if (d && d.files.length) { stage = 'wip'; files = d.files; evidence.push({ source: 'diff-change', atMs: d.changedMs }, { source: 'commit', atMs: d.commitMs }); }
      } catch { /* the claim stays a prediction */ }
    }
    nodes.push({ id: `cell:${c.cell}`, stage, cell: c.cell, seat: c.seat, writer: c.seat, files, concepts: cellConcepts(c.cell, cell.text, cell.refs), doneWhen: cell.doneWhen, evidence, ended });
  }

  // PR nodes ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  let resolvedSlug: string | null | undefined = o.slug;
  const getSlug = (): string | null => {
    if (resolvedSlug !== undefined) return resolvedSlug;
    try {
      const url = req<typeof import('../../git-fs/origin-url.js')>('../../git-fs/origin-url.js').readRemoteUrl(repo);
      const m = url ? /(?:github\.com[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim()) : null;
      resolvedSlug = m?.[1] ?? null;
    } catch { resolvedSlug = null; }
    return resolvedSlug;
  };
  let prs: Array<OpenPrRecord> = [];
  if (o.openPrs) {
    prs = [...o.openPrs];
  } else {
    // A reader with a deadline takes the shared copy as it is, with its time. On 12-23 refreshing it first took 26 s of the council's 45 s.
    const copy = o.onBudget === 'skip' ? sharedPrCopy(stateRoot, getSlug(), repo, nowMs) : null;
    if (copy) { prs = copy.prs; if (copy.old) unmeasured.push(`open PR list as of ${new Date(copy.at).toISOString()}`); }
    else try {
      const slug = getSlug();
      prs = req<typeof import('../work-pull/open-pr-pages.js')>('../work-pull/open-pr-pages.js').readAllOpenPrs({
        caller: 'feature-overlap', cwd: repo, args: slug ? ['--repo', slug] : [],
      }) as typeof prs;
    } catch (e) { miss('open-prs', e); }
  }
  // LATEST-LOCAL-GIT-SOURCE: prefer synced local git refs (`refs/remotes/origin/pr/<N>` + `origin/main...pr/<N>`) when fresh.
  let localLatest: LocalGitFreshness | null = null;
  try {
    const govPolicy = o.governorPolicy !== undefined ? o.governorPolicy : liveGhGovernorPolicy();
    if (govPolicy && !o.gitFree && o.gitSnapshot === undefined) { // gitFree: no `git remote get-url` · the snapshot heads ⊕ files stand
      const slug = getSlug();
      const primary = assessLocalGitLatest(stateRoot, { slug, cwd: repo }, govPolicy, nowMs);
      localLatest = !primary.ok && primary.status === 'absent' && slug !== null ? assessLocalGitLatest(stateRoot, { slug: null, cwd: repo }, govPolicy, nowMs) : primary;
      if (!localLatest.ok && localLatest.state !== null) unmeasured.push(`local-git-latest (${localLatest.reason})`);
    }
  } catch (e) { miss('local-git-latest', e); }
  const localBase = o.gitSnapshot?.mainSha ?? (localLatest?.ok ? localLatest.state.mainRef : base);
  const localPrefix = localLatest?.ok ? localLatest.state.prRefPrefix : null;

  let lastDecision = new Map<number, import('../../land-graph/land-graph.js').LedgerRow>();
  try { lastDecision = req<typeof import('../../land-graph/land-graph.js')>('../../land-graph/land-graph.js').readLedgerIndex(stateRoot).lastDecisions(); } catch (e) { miss('land-ledger', e); }
  const greenRoot = pregateLaneDir('PREGATE-GREEN', seatStateRoot);
  let greens: string[] = [];
  try { greens = existsSync(greenRoot) ? readdirSync(greenRoot) : []; } catch (e) { miss('receipts', e); }
  const cellOf = (body: string): string | null => { try { return req<typeof import('../../pr-tool/census.js')>('../../pr-tool/census.js').cellIdFromBody(body); } catch { return null; } };
  let writerPolicy: ReturnType<typeof import('../work-pull/seat-wip.js').liveWriterPolicy> = null;
  const wip = (() => { try { return req<typeof import('../work-pull/seat-wip.js')>('../work-pull/seat-wip.js'); } catch { return null; } })();
  try { writerPolicy = wip?.liveWriterPolicy() ?? null; } catch { writerPolicy = null; }
  let symbolBudget = policy.symbolHeadsMax; let fetchBudget = policy.fetchHeadsMax;
  // FED-SNAPSHOT-SINGLE-FLIGHT ④ — the synced PR refs in one for-each-ref and every head's presence ⊕ commit time in one batch
  // (two git calls), not a rev-parse ⊕ cat-file -e ⊕ log -1 per PR (12-02 mshq: 21 snapshots × every PR ≈ 800% git CPU).
  const open = prs.filter(p => !p.state || p.state === 'OPEN');
  const syncedHeads = localPrefix ? localPrRefHeads(git, repo, t, localPrefix) : null;
  const syncedOf = (n: number): string | null => o.gitSnapshot !== undefined
    ? o.gitSnapshot?.prHeads[String(n)] ?? null
    : !localPrefix ? null : syncedHeads ? syncedHeads.get(n) ?? null : localPrRefHead(git, repo, n, t, localPrefix);
  // WORK-NEXT-GIT-SINGLE-FLIGHT — live git: the immutable sha → time file shared by every process (kit/git-read-cache
  // commitTimes over this batch reader) · an injected / git-free runner answers itself.
  const commitAt = o.git || o.gitFree ? commitTimesBatch(git, repo, open.map(p => syncedOf(p.number) ?? p.headRefOid), t)
    : req<typeof import('../git-read-cache/index.js')>('../git-read-cache/index.js').commitPresenceMs(repo, open.map(p => syncedOf(p.number) ?? p.headRefOid), (r, s) => commitTimesBatch(git, r, s, t));
  const present = (sha: string): boolean => commitAt.has(sha.toLowerCase());
  const headsCut = cut > 0;
  // TRAIN-MANAGER-HEAD-FILES: live git only (an injected / git-free runner answers itself) — one file per state root
  const headFiles = o.git || o.gitFree ? null : fileHeadFilesCache(join(stateRoot, 'cache', 'git-read', 'pr-head-files.json'), nowMs);
  const headSyms = o.git || o.gitFree ? null : fileHeadFilesCache(join(stateRoot, 'cache', 'git-read', 'pr-head-symbols.json'), nowMs);
  const pairTrees = o.git || o.gitFree ? null : fileHeadFilesCache(join(stateRoot, 'cache', 'git-read', 'pr-pair-merge-tree.json'), nowMs);
  const cars = open.map(p => {
    const syncedHead = syncedOf(p.number);
    const head = syncedHead ?? p.headRefOid; const body = p.body ?? '';
    const receipt = greens.find(n => n.startsWith(`${p.number}-${head.slice(0, 12)}-`));
    const dec = lastDecision.get(p.number);
    const queuedNow = !p.isDraft && dec && dec.head === head && (dec.action === 'land' || dec.action === 'wait');
    const stage: FeatureNode['stage'] = p.isDraft ? 'pr-opened' : queuedNow ? 'landing-queue' : receipt ? 'ready' : 'pr-opened';
    const cell = cellOf(body);
    const c = cell ? cells.get(cell) : undefined;
    const evidence: Evidence[] = [{ source: 'pr-updated', atMs: ms(p.updatedAt) }];
    if (receipt) { try { evidence.push({ source: 'pregate', atMs: statSync(join(greenRoot, receipt)).mtimeMs }); } catch { /* no time */ } }
    if (queuedNow) evidence.push({ source: 'land-queue', atMs: ms(dec!.at) });
    function measure(): FeatureNode {
      const cutBefore = cut;
      let symbols: string[] | undefined;
      if (stage === 'ready' || stage === 'landing-queue') {
        let have = present(head);
        if (!have && o.gitSnapshot === undefined && o.fetch !== false && fetchBudget > 0) {
          fetchBudget--; have = fetchPrHead(git, repo, p.number, t) && hasCommit(git, repo, head, t);
          if (have) commitAt.set(head.toLowerCase(), commitTimeMs(git, repo, head, t));
        }
        if (have) {
          evidence.push({ source: 'commit', atMs: commitAt.get(head.toLowerCase()) ?? null });
          // TRAIN-MANAGER-HEAD-SYMBOLS: a cached head is free · only real git work spends symbol_heads_max
          if (o.gitSnapshot !== null) {
            const cachedOnly = symbolBudget > 0 ? null : headSyms?.cache.get(head.toLowerCase());
            if (cachedOnly) symbols = [...cachedOnly];
            else if (symbolBudget > 0) { const r = prHeadSymbols(git, repo, localBase, head, t, headSyms?.cache ?? null); if (!r.cached) symbolBudget--; symbols = r.symbols ?? undefined; }
          }
        }
      }
      const listed = listedFiles(p, head);
      const localFiles = listed ?? (syncedHead ? prHeadFiles(git, repo, localBase, syncedHead, t, headFiles?.cache ?? null) : null);
      if (remainingMs && o.onBudget !== 'skip' && syncedHead && !localFiles && remainingMs() <= 0) throw new Error('PR diff timed out');
      if (cut > cutBefore || (headsCut && !present(head))) unreadHeads++;
      const files = localFiles ?? [...new Set(p.files.map(f => f.path))].sort();
      return { id: `pr:${p.number}`, stage, pr: p.number, head, ...(p.headRefName ? { branch: p.headRefName } : {}), cell, author: p.author?.login ?? null, draft: !!p.isDraft,
        writer: wip ? wip.prWriterSeat({ number: p.number, title: p.title ?? '', branch: p.headRefName ?? '', body }, writerPolicy) ?? null : null,
        files, ...(symbols ? { symbols } : {}),
        concepts: c && cell ? cellConcepts(cell, c.text, c.refs) : cell ? [`cell:${cell}`] : [], doneWhen: c?.doneWhen ?? null, evidence,
        ended: c?.status === 'green' ? 'cell-green' : null };
    }
    return { p, head, syncedHead, stage, evidence, decision: dec?.action, receipt, cellFacts: c, present: present(head), measure };
  });
  function finish(measured: FeatureNode[]): LiveOverlap {
    // A green board cell or idle author does not close a PR. Keep even checkpointed heads visible.
    nodes.push(...measured.map(n => ({ ...n, ended: null, evidence: [...n.evidence, { source: 'open-snapshot', atMs: nowMs }] })));
    try { nodes.push(...runningFleet(stateRoot, nowMs)); } catch (e) { miss('fleet', e); }
    headFiles?.save(); headSyms?.save();
    const conflicts = (a: FeatureNode, b: FeatureNode): string[] | null => (a.head && b.head && present(a.head) && present(b.head) ? cachedMergeTreeConflicts(git, repo, a.head, b.head, t, pairTrees?.cache ?? null) : null);
    const map = buildOverlapMap(nodes, policy, liveness, nowMs, conflicts);
    pairTrees?.save();
    if (cut) unmeasured.push(`overlap map cut short: ${unreadHeads} of ${cars.length} PRs not read (${cut} git reads left for the next one)`);
    return { map, unmeasured, version, unread: { heads: unreadHeads, of: cars.length } };
  }
  return { cars, finish };
}

// FED-SNAPSHOT-SINGLE-FLIGHT ③ — one live map per process and state root inside `ttlMs` (policy share_ttl_ms), not one per
// (seat × board): `fed kpi` / `fed snapshot --advanced` peek every seat on every walked board, and each work-next deps object
// built its own map — 12-02 mshq load ~100 with 21 snapshot processes each rebuilding it ~90 times.
const overlapShare = new Map<string, { at: number; value: LiveOverlap }>();
export function sharedLiveOverlapMap(stateRoot: string, nowMs: number, ttlMs: number, build: () => LiveOverlap): LiveOverlap {
  const hit = overlapShare.get(stateRoot);
  if (hit && ttlMs > 0 && Math.abs(nowMs - hit.at) < ttlMs) return hit.value;
  const value = build();
  overlapShare.set(stateRoot, { at: nowMs, value });
  return value;
}
/** Test seam: forget the shared maps. */
export function resetSharedLiveOverlapMap(): void { overlapShare.clear(); }

/** kit/feature-map's `overlapPeers(pr)` seam: the PRs this PR overlaps on the live map, strongest first ([] on any fault). */
export function liveOverlapPeers(pr: number, o: LiveOverlapOpts = {}): number[] {
  try { return overlapPeersOf(liveOverlapMap(o).map, pr); } catch { return []; }
}
/* eslint-enable @typescript-eslint/no-require-imports */

/** The train manager's live ports (all but the pin port, which the body fills from its own lane-pin deps). `open` = not resolved. */
export function liveOverlapActPorts(o: { stateRoot: string; version: string | null; by: string; mail: (key: string, to: string, body: string) => unknown; now?: () => Date }):
  Omit<import('./act.js').OverlapActPorts, 'runtimePins' | 'putPin'> {
  const now = o.now ?? (() => new Date());
  const cl = req<typeof import('../case-ledger/index.js')>('../case-ledger/index.js');
  const { OVERLAP_DOMAIN } = req<typeof import('./act.js')>('./act.js');
  return {
    cases: () => cl.readCases(o.stateRoot, OVERLAP_DOMAIN).map(c => ({ id: c.id, open: c.state !== 'resolved' })),
    raise(i) {
      const inc = req<typeof import('../incident/live.js')>('../incident/live.js');
      const io = inc.liveIncidentIo(o.stateRoot, o.mail, { domain: OVERLAP_DOMAIN });
      if (!io) return 'refused';
      return req<typeof import('../incident/index.js')>('../incident/index.js').raise(io, { key: i.key, owner: i.owner, severity: i.severity, clockMin: i.clockMin, detail: i.detail, refs: i.refs, by: o.by }, now()).outcome;
    },
    openCase: (id, subject, slaMin) => !!cl.openCase(o.stateRoot, { domain: OVERLAP_DOMAIN, id, subject, owner: o.by, slaMin, by: o.by, why: subject }, now()),
    resolveCase: (id, why) => !!cl.moveCase(o.stateRoot, OVERLAP_DOMAIN, id, 'resolved', { by: o.by, why }, now()),
    releaseCell(cell, owner, why) {
      if (!o.version) return { ok: false, error: 'no release in play' };
      try {
        const r = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js').swapOwnerIf(o.version, cell, { expectedOwner: owner, to: null, actor: o.by, reason: why });
        return r.outcome === 'swapped' ? { ok: true } : { ok: false, error: `${r.outcome}:owner=${r.owner ?? 'none'}` };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  };
}

/** HOT-FILE-SPLIT-FROM-OVERLAP: the live io of hot-split.ts — the heat ledger on the state root · the release checklist cell door
 *  (addItem · an id already on the board = already registered, never a second cell) · green = the split event · logs.db receipts.
 *  `map` = this tick's map, or the error that kept it from being read (→ a judgment-failed receipt). */
export function liveHotSplitIo(o: { stateRoot: string; version: string | null; map: OverlapMap | Error; window?: { nowMs: number; windowDays: number } }): import('./hot-split.js').HotSplitIo {
  const hs = req<typeof import('./hot-split.js')>('./hot-split.js');
  const cl = () => req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
  return {
    readMap() { if (o.map instanceof Error) throw o.map; return o.map; },
    readRows: () => hs.readHotSplitRows(o.stateRoot, o.window),
    append: (row) => hs.appendHotSplitRow(o.stateRoot, row),
    addCell(cell) {
      if (!o.version) throw new Error('no release in play');
      if (cl().listChecklist(o.version).items.some(i => i.id === cell.id)) return;
      // the writer is the process's ELANOUS_TRACK (the train-manager tick) · the generator is named on the cell door (origin)
      cl().addItem(o.version, { ...cell, doneProof: { ...cell.doneProof }, origin: { ...cell.origin } });
    },
    cellDone(cell) {
      if (!o.version) return null;
      const s = cl().listChecklist(o.version).items.find(i => i.id === cell)?.status;
      return s === undefined ? null : s === 'green' || s === 'done';
    },
    log: (event, data) => { req<typeof import('../../debug/log.js')>('../../debug/log.js').debug.log(hs.HOT_SPLIT_LOG, event, data); },
  };
}

/** TRAIN-MANAGER-HEAD-FILES: head sha → changed files, one JSON file read once per map build. Entries older than git-read-cache
 *  policy `ttl_ms.pr_head_files` are misses (0 / absent = no reuse · the pre-fix behaviour). A cold pass can outlive its run
 *  timeout (12-09: 560 diffs > 28 min), so every SAVE_EVERY new heads are flushed. Every write merges the TTL-fresh rows on disk
 *  (bounded by the TTL × new heads). Any fault = no cache (fail-open · the plain diff). */
const SAVE_EVERY = 25; // not-policy: a flush granularity, not a knob
export function fileHeadFilesCache(path: string, nowMs: number, ttlMs: number = (() => {
  try { return req<typeof import('../git-read-cache/index.js')>('../git-read-cache/index.js').gitReadTtlMs('pr_head_files'); } catch { return 0; }
})()): { cache: HeadFilesCache; save: () => void } | null {
  if (!(ttlMs > 0)) return null;
  type Row = { at: number; files: string[] };
  const read = (): Record<string, Row> => { try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, Row> : {}; } catch { return {}; } };
  const fresh = (rows: Record<string, Row>): Record<string, Row> => Object.fromEntries(Object.entries(rows).filter(([, e]) => e && Array.isArray(e.files) && Number.isFinite(e.at) && nowMs - e.at < ttlMs));
  const prev = read();
  const next: Record<string, Row> = {};
  let changed = false; let unsaved = 0;
  const write = (rows: Record<string, Row>): void => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(rows));
      renameSync(tmp, path);
    } catch { /* fail-open: next build diffs again */ }
  };
  const cache: HeadFilesCache = {
    get(head) {
      const e = prev[head];
      if (!e || !Array.isArray(e.files) || !Number.isFinite(e.at) || nowMs - e.at >= ttlMs) return undefined;
      next[head] = e; return e.files;
    },
    set(head, files) {
      next[head] = { at: nowMs, files: [...files] }; changed = true;
      if (++unsaved >= SAVE_EVERY) { unsaved = 0; write({ ...fresh(read()), ...next }); }
    },
  };
  // every writer merges what is on disk now (TTL-fresh rows only): the map is built by several consumers (train-manager · work-next ·
  // fed snapshot) over different PR sets — a consumer that saw fewer heads never drops another's rows (12-09 19:05: 699 → 200)
  const save = (): void => { if (changed) write({ ...fresh(read()), ...next }); };
  return { cache, save };
}
