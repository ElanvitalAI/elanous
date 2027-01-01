import { registerParallelsSnapshotDoor } from './parallels-snapshot-door.js';
import { markPrListComplete, isPrListComplete } from '../land-graph/pr-list-completeness.js';
import { saysTypesNotChecked, typesAnswered } from '../kit/receipt/types-answer.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { landedLastHour } from '../fed-observe/kpi-definitions.js';
import { POST_CHECK_ACTOR } from '../land-graph/review-budget.js';
import { liveBoard as leadBoard } from '../ux-sim/elan-sim/sweep/board.js';
import { bring } from '../kit/git-bring/index.js';
import { leadAssignments, parkedHeads } from '../kit/pr-aging/lead-fleet.js';
import { coreProofSettled, openCore, readReviewProof, reviewScenePass } from '../kit/review-loop/proof.js';
import { gitMainLandReads } from '../land-graph/post-land-main.js';
import { noteLateWeakProofs } from '../land-graph/late-weak-proof.js';
import { failedReviews, landedReview, postLandRepairStatus, rulingReader, rulingsPath, runPostLandRepairs, type PostLandRepairPolicy, type PostLandRepairState } from '../land-graph/post-land-repair.js';
import { createLandedReader, gitAt as landedGitAt, liveLandedReadPolicy, mainMergedIndexPath, memoMainMergedIndex, snapshotOpenNumbers } from '../land-graph/landed-local.js';
/**
 * `eln land …` — operator surface of the land graph (src/land-graph/land-graph.ts).
 *
 *   land graph status            mode · slots · holds · latest decision per PR · lands today
 *   land graph plan              decide every open PR now (no ledger, no cards, no merge)
 *   land graph tick              one pass (the trigger-registry graph graphs/triggers/land-graph.yaml calls this)
 *   land graph replay [--date]   graph decision vs the coach landings of that day (COACH-ACTIONS + coach-land-*.out/.log)
 *   land graph synth --seat X    shadow-only synthetic PR records (tagged synthetic) · cards go to seat X
 *   land hold <PR> --reason R    JUD/OP hold (re-checked right before the merge) · land unhold <PR>
 *   land triage count | run      PR triage (graphs/triggers/pr-triage.yaml): KPI sensor · one class per open PR and its action
 *
 * Mode is never a flag: live only when config `land.graph.mode` = live; otherwise shadow.
 */
import type { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { elanousCliArgv } from '../instance/cli-bin.js';
import { liveGreenDir } from '../commitment/pregate-receipt-dir.js';
import { getUserConfig } from '../user-config/reader.js';
import {
  freshPregateReceiptIndex, indexPregateReceiptDirs, readPregateGreenPasses, readPregateGreenStatus,
  readPregateReceipt, readPregateRedReceipts,
} from '../kit/receipt/index.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { fileRefusalWaits, waitingRefusals } from '../land-graph/repair-wait.js';
import { resolveLandRepo, type LandRepo } from '../land-graph/land-repo.js';
import { readConflictScanSummary } from '../land-graph/conflict-route.js';
import { hotFileSets } from '../kit/smart-merge/registry-merge.js';
import { getElanousConfigDir, getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { userConfigPath } from '../user-config.js';
import { landingOwner, mayRunLandOps, mayRunSmartMerge } from '../org/land-authority.js';
import { focusedDisagreement } from '../land-graph/focused-disagreement.js';
import { contentRed, defaultRetryHosts, markStoppedTwice, nextHost, redVerdict, tscHostsFor } from '../land-graph/red-receipt.js';
import { hostsFor, resourceFacts } from '../kit/resource-facts/index.js';
import { landTscHostsByCapacity, ratchetEnv, repairFocusedHosts, retryHost, retryHosts } from './land-graph-hosts.js';
import { replayDay, replayMarkdown } from './land-graph-replay.js';
export { landTscFirstHost, landTscHostsByCapacity, ratchetEnv, repairFocusedHosts, retryHost, retryHosts } from './land-graph-hosts.js';
export { replayDay, replayMarkdown } from './land-graph-replay.js';
import { hostUnavailable, strandedReceipts, type Stranded } from '../land-graph/receipt-rehome.js';
import { receiptSecurityLedgerSink } from '../land-graph/receipt-security-seen.js';
import * as stageSlots from '../kit/stage-slots/live.js';
import { isCapacityWait, landSignalOf, landSmartMergeSignalOf } from '../kit/stage-slots/index.js';
import { readBook, type FinishCand, type FinishJob, type RefreshResult } from '../land-graph/finisher.js';
import { executeFinisherBatch, finishCandidateKey, finisherCandidates, finisherDesk, FINISHER_BY, FINISHER_KIND } from '../land-graph/finisher-desk.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import { gitAt } from '../git-fs/smart-run.js';
import { noLazyFetchEnv } from '../git-fs/no-lazy-fetch.js';
import { pregateCarryTouched } from '../land-graph/no-spin/verdict-carry.js';
import { security4Hits as security4PathHits } from '../judge-butler/done-when.js';
import { preexistingOnly as preexistingOnlyRule } from '../land-graph/receipt-rules.js';
import { carriesOwnDiff, prDelta } from '../kit/smart-merge/delta.js';
import { GUARDED_REPAIR_MARK } from '../kit/receipt-identity/guarded-mark.js';
import { carriedOnce, createReceiptIdentity, fileIdentityStore, fileMissStore, loadReceiptIdentityPolicy, type IdentityMatch, type ReceiptCarried, type ReceiptKind, type RecordedPatchId } from '../kit/receipt-identity/index.js';
import { winPolicy, winStore } from '../land-graph/win-real-machine.js';
import { createLiveReviewHold, fileRepairParkStore, loadReviewHoldPolicy, markedHeld, openReviewMust, createRepairPushMark, verifyReceiptSecurity, writeReviewWaiver, type FetchReceiptSource, type LiveReviewHold } from '../land-graph/review-hold.js';
import { mergeTree } from '../kit/smart-merge/merge-tree.js';
import { readGreenSmartMergeParent } from '../land-graph/smart-merge/body.js';
import { discoverParents, sweepStaleSmartDirs, type SmartRefreshResult } from '../kit/smart-merge/smart-refresh.js';
import { refresh as smartMergeRefresh, refreshSync as smartMergeRefreshSync } from '../kit/smart-merge/api.js';
import { isPrStillOpenWithLsRemoteFallback, resolvePrViaLsRemote, resolveSmartMergePrTarget } from '../kit/smart-merge/pr-ref-resolve.js';
import { autofixPr, redRaw } from '../land-graph/autofix.js';
import { loadRefusalHealPolicy, pickRedLine } from '../land-graph/refusal-heal.js';
import { readIssueCommentRows, runGhCliWithResult } from '../git-fs/gh-cli.js';
import { governorActor, graphRunActor, GhGovernorRefusal, liveGhGovernorPolicy, type GhGovernorPolicy } from '../kit/gh-governor/index.js';
import {
  countDuplicateWorkPairs, headAtOf, headCommitTimes, livePrAgingPolicy, livePrTriagePolicy, prAgingPolicyPath, readyHoldOf, TRIAGE_DOMAIN, triageKpi, type PrTriagePolicy,
  type TriageEffects, type TriageJob, type TriageKpi, type TriagePr,
} from '../kit/pr-aging/index.js';
import { loadJudgingSignPolicy } from '../kit/requirement-judge/sign-decision.js';
import {
  applyFleet, factInMain, fleetDue, fleetFactsCommand, fleetProtections, parseFleetFacts, parseFleetTriagePolicy,
  type FleetBook, type FleetPr, type FleetRow, type FleetEffects, type JudgeItem,
} from '../kit/pr-aging/fleet-triage.js';
import { loadReadinessPolicy } from '../kit/host-readiness/index.js';
import { cleanupCell, cleanupOf, type Cleanup } from '../kit/pr-aging/cleanup.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { runTriageShards } from '../kit/pr-aging/triage-run.js';
import { askingBudget, keptReview, parseTriageAnswersPolicy, rulesVersion, TriageAnswers } from '../kit/pr-aging/triage-answers.js';
import { readInTurn } from '../kit/pr-aging/triage-turns.js';
import { landGateWaiverFile } from '../kit/review-loop/land-gate-waiver.js';
import { livePrInventoryPolicy, prInventory, type PrInventory } from '../kit/pr-aging/inventory.js';
import { passedWaiting } from '../kit/pr-aging/passed-waiting.js';
import { liveStewardPolicy, runStewardTick } from '../kit/pr-steward/tick.js';
import { observeSteward } from '../kit/pr-steward/observe.js';
import { droppedHeadOf, queueDropFile, queueDropReader } from '../land-graph/train/queue-drop.js';
import { enqueueCanonical, landTrainQueuePath, parseQueue } from '../land-graph/train/queue.js';
import { coordinatorOf, fillFix, reconcileIncidents, resolveOwner } from '../land-graph/refusal-incident.js';
import { resolveWriterSeat } from '../kit/writer-seat/index.js';
import { liveWriterRules } from '../kit/writer-seat/live.js';
import {
  assessLocalGitLatest, defaultLocalGitRunner, invalidateOpenPrSnapshot, keptWords, lastOpenPrSnapshotFile, localMarks, readOpenPrSnapshot, readOpenPrSnapshotFile, readPrFromLocalLatest, refreshLocalGitLatest, refreshLocalGitLatestAtTickStart, sleepSync, snapshotPath, successfulLocalGitSync,
  type InvalidateOpenPrSnapshotOpts, type LocalGitLatestState, type LocalGitRunner, type OpenPrRecord, type SnapshotDeps,
} from '../kit/gh-governor/open-pr-snapshot.js';
import {
  acquireLock, appendLedger, clearHold, directorHold, fixFor, fleetProposalParent, focusedCounts, formatHoldConditions, HOLD_HEAD, holdVerdict, isDocOnly, landHome, legacyReviewSecurity, legacyReviewSecurityCount, noSpinPolicyOrNull, parseHoldUntil, readHolds, readLedger, replayAttempt, landOne, SECURITY4, setHold, tickLand, vetoFor,
  type BaselineDiff, type Focused, type HoldCondition, type LandDeps, type LedgerRow, type Mode, type PrInfo, type Receipt, type RefusalClass, type ReplayRow, type TerraReview,
  postLandSecurityStatus,
} from '../land-graph/land-graph.js';
import { readSecurityFuQueue } from '../land-graph/post-land-security-fu.js';
import { isJudVerdictCandidate, parseJudVerdictFilename, readJudVerdictTrustRoot, verifyJudVerdict } from '../kit/verdict-sign/index.js';
import { mainChangedFilesFromLog, redecideSinglePr, type IncrementalDecideDeps } from '../land-graph/incremental-decide.js';
import { retryMergeRace, type MergeRaceIo, type MergeRacePolicy } from '../land-graph/merge-race.js';

import { receiptEvidence, fetchReceiptSource, liveReceiptHostUnavailable, localFocusedRaw, parseFocused, readFocused } from '../land-graph/receipt-evidence.js';

/** LAND-SINGLE-RESPECTS-HOLDS: one cached reader of the train queue's drops ledger per state root (re-read on size ⊕ mtime change). */
const queueDropReaders = new Map<string, () => ReadonlyMap<number, import('../land-graph/train/queue-drop.js').QueueDrop>>();
function liveQueueDropReader(stateRoot: string): () => ReadonlyMap<number, import('../land-graph/train/queue-drop.js').QueueDrop> {
  let r = queueDropReaders.get(stateRoot);
  if (!r) {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { queueDropFile, queueDropReader } = require('../land-graph/train/queue-drop.js') as typeof import('../land-graph/train/queue-drop.js');
    const { landTrainQueuePath } = require('../land-graph/train/queue.js') as typeof import('../land-graph/train/queue.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    r = queueDropReader(queueDropFile(landTrainQueuePath(stateRoot)), { stateRoot });
    queueDropReaders.set(stateRoot, r);
  }
  return r;
}

export {
  createLedgerSshGrep, createReceiptSourceFetcher, createSshGrep, liveHostUnavailable,
  localFocusedRaw, parseFocused, readFocused, type RemoteGrep, type SshRun,
} from '../land-graph/receipt-evidence.js';

interface LandConfig { orgPath?: unknown; repo?: unknown; mode?: unknown; slots?: unknown; cardSeat?: unknown; landCmd?: unknown; authors?: unknown; retryHosts?: unknown }

function readConfig(): LandConfig {
  const path = getElanousConfigDirOverride() ? join(effectiveInstanceRoot(), 'config.json') : userConfigPath();
  try { return ((JSON.parse(readFileSync(path, 'utf8')) as { land?: { graph?: LandConfig } }).land?.graph) ?? {}; } catch { return {}; }
}
const seatState = () => process.env.ELANOUS_SEAT_STATE ?? join(homedir(), 'elanous-hq', 'seat-state');
const gh = () => process.env.LAND_GRAPH_GH ?? 'gh';
const ymd = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

// The land repository resolver lives in a light module (src/land-graph/land-repo.ts) so landing-heal's plain bun recipes share it.
export { repoSlugFromUrl, resolveLandRepo, type LandRepo } from '../land-graph/land-repo.js';

/** gh argv + spawn cwd for one call: `--repo <slug>` when known, and cwd = repo root, so gh never depends on the caller's cwd. */
export function ghInvocation(args: string[], repo: LandRepo): { args: string[]; cwd?: string } {
  // `gh api` has no --repo: its path names the repository (12-24: three drafts were never made ready, «unknown flag: --repo» every run).
  return { args: repo.slug && args[0] !== 'api' ? [...args, '--repo', repo.slug] : args, ...(repo.root ? { cwd: repo.root } : {}) };
}

const hqRepo = () => join(homedir(), 'elanous-hq', 'repo.git');
const landTarget = (cfg: LandConfig = readConfig()) => resolveLandRepo({ cfgRepo: cfg.repo, defaultRoot: hqRepo() });

/** Refresh the land's local git latest for these PRs (git fetch only · API 0) — for readers that never call listPrs (the land
 *  train's queue intake). Works through a GitHub cooldown, when the open-PR snapshot (and so listPrs) is refused. */
export function refreshLandLocalGit(prNumbers: readonly number[]): void {
  const target = landTarget(); const pol = liveGhGovernorPolicy();
  if (!pol || !target.root || !existsSync(target.root)) return;
  refreshLocalGitLatestAtTickStart({ slug: target.slug, cwd: target.root }, { stateRoot: effectiveInstanceRoot(), repo: target.root, now: Date.now, policy: pol, prNumbers: [...prNumbers] });
}

const noRepo = (repo: LandRepo) => { if (!repo.slug && !repo.root) throw new Error('no repo: set GH_REPO or config land.graph.repo (gh would read the cwd, which is the installed package)'); };
/** One gh call through the governed door (src/git-fs/gh-cli.ts · kit/gh-governor): cooldown / budget refusals throw GhGovernorRefusal. */
function ghRun(args: string[], repo: LandRepo, caller = 'land-graph', singleAttemptActor?: string) {
  noRepo(repo);
  const inv = ghInvocation(args, repo);
  return runGhCliWithResult(inv.args, { caller, singleAttemptActor, bin: gh(), timeoutMs: 60_000, ...(inv.cwd ? { cwd: inv.cwd } : {}) }); // Source: one gh call per PR re-read / write.
}
function ghJson(args: string[], repo: LandRepo, caller = 'land-graph', actor?: string): unknown {
  const out = ghRun(args, repo, caller, actor);
  if (out.refused) throw new GhGovernorRefusal(out.refused, out.stderr.toString('utf8').trim().split('\n')[0] ?? 'gh refused');
  if (!out.ok) throw new Error(`gh ${args[0]} ${args[1]} exit ${out.exitCode}: ${out.stderr.toString('utf8').trim().slice(0, 160)}`);
  return JSON.parse(out.stdout.toString('utf8'));
}
/** #47532 r1 m2 · the stack base PR as GitHub has it — a merged / closed base is not in the open snapshot (named single-PR reader). */
const viewStackBase = (n: number, target: LandRepo) => ghJson(['pr', 'view', String(n), '--json', 'state,headRefName,baseRefName,isDraft,title,labels'], target) as { state?: string; headRefName?: string; baseRefName?: string; isDraft?: boolean; title?: string; labels?: Array<{ name?: string }> };
/** PR-TRIAGE close CAS: one re-read right before the close write (the governed door answers an open PR from the fresh snapshot ⊕ git head). */
interface RestPr { state: string; title: string; body: string | null; labels: { name: string }[]; user: { login: string; type: string } | null;
  head: { sha: string; ref: string; repo: { full_name: string } | null }; base: { ref: string; repo: { full_name: string } } }
const repoPath = (target: LandRepo): string => `repos/${target.slug ?? '{owner}/{repo}'}`;
/** By REST: the triage closes tens of PRs in a run and the GraphQL quota is shared by every seat. A bot is named as the snapshot names it. */
const viewBeforeClose = (n: number, target: LandRepo): GhPr => {
  const p = ghJson(['api', `${repoPath(target)}/pulls/${n}`], target, 'pr-triage') as RestPr;
  return { number: n, state: p.state.toUpperCase(), headRefOid: p.head.sha, headRefName: p.head.ref, baseRefName: p.base.ref, title: p.title, body: p.body ?? '', labels: p.labels,
    author: { login: p.user?.type === 'Bot' ? `app/${p.user.login.replace(/\[bot\]$/, '')}` : p.user?.login ?? '' }, isCrossRepository: p.head.repo?.full_name !== p.base.repo.full_name } as GhPr;
};
/** GH-BUDGET-GOVERNOR: the open PRs from the shared snapshot (one refresher for every seat · TTL in graphs/policies/gh-governor.yaml). */
const inTheLine = (stateRoot: string) => (): ReadonlySet<number> => { const f = landTrainQueuePath(stateRoot); return new Set(existsSync(f) ? parseQueue(readFileSync(f, 'utf8')).map(q => q.pr) : []); };
export function openPrsFromSnapshot(repo: LandRepo, stateRoot: string, caller = 'land-graph'): OpenPrRecord[] {
  return landInventory(repo, stateRoot, caller).prs;
}
function landInventory(repo: LandRepo, stateRoot: string, caller = 'land-graph', copyMaxAgeSec?: number, devices: { now?: () => number; git?: LocalGitRunner; run?: SnapshotDeps['run'] } = {}) {
  noRepo(repo);
  const policy = liveGhGovernorPolicy();
  if (!policy) throw new Error('gh-governor policy unreadable (graphs/policies/gh-governor.yaml)');
  const target = { slug: repo.slug, ...(repo.root ? { cwd: repo.root } : {}) }, now = devices.now ?? Date.now;
  const snapshot = readOpenPrSnapshot(target, {
    stateRoot, now, policy, sleep: sleepSync, timeoutMs: 60_000, mergeHints: true, markFirst: inTheLine(stateRoot), ...(copyMaxAgeSec === undefined ? {} : { copyMaxAgeSec }),
    ...(repo.root && existsSync(repo.root) ? { syncRepo: repo.root } : {}), ...(devices.git ? { git: devices.git } : {}), run: devices.run ?? ((args, opts) => runGhCliWithResult(args, { ...opts, caller, bin: gh() })),
  });
  let gitSnapshot: LocalGitLatestState | null = null;
  if (repo.root && existsSync(repo.root)) {
    try {
      // LOOK-FETCHES-NOTHING: whoever takes an aged copy of the list (the train) takes the refs and the marks as they are too, while the refs are not too old.
      // From #57262 on each of its looks fetched for 16 s and merged for 20 s, and passed its 30 s.
      const near = copyMaxAgeSec === undefined ? null : assessLocalGitLatest(stateRoot, target, policy, now());
      if (!near?.ok) refreshLocalGitLatestAtTickStart(target, { stateRoot, repo: repo.root, now, policy, prNumbers: snapshot.prs.map(p => p.number), ...(devices.git ? { git: devices.git } : {}) });
      const fresh = near?.ok ? near : assessLocalGitLatest(stateRoot, target, policy, now());
      if (fresh.ok && fresh.state.repo === repo.root && successfulLocalGitSync(fresh.state)) gitSnapshot = fresh.state;
    } catch { /* Metadata remains useful, but a failed synchronization cannot supply merge hints. */ }
  }
  // CLASH-LINE-SEES-THE-SHARED-LIST (12-26 10:13: every kept answer was thrown away and 1,199 heads were measured anew for 20 seconds at each read, so 1 clash
  // of 551 was seen and the line stood still). The refresh of the list measures; here its kept answers are read. Before a push or a repair the one head is
  // asked again (resolveLandPrNow · conflict-route), so an old answer repairs nothing.
  const prs = keptWords(stateRoot, target, snapshot.prs, now(), gitSnapshot?.mainSha ?? null);
  return { ...snapshot, prs, gitSnapshot };
}

interface GhPr { mergeable?: string; mergeStateStatus?: string; number: number; headRefOid: string; baseRefName: string; isDraft: boolean; state: string; title: string; author?: { login?: string }; files?: Array<{ path: string }>;
  headRefName?: string; isCrossRepository?: boolean; createdAt?: string; updatedAt?: string; body?: string; labels?: Array<{ name: string }> }

// AUTHOR-RESOLVE: every seat pushes under one GitHub login, so `authors[login]` names nobody and every «author» card went to OP.
// The PR's writer seat is the kit/writer-seat chain (PR body «작성:» → branch rule → DSP) — rules re-read at most once a minute.
let writerRulesCache: { at: number; rules: ReturnType<typeof liveWriterRules> } | null = null;
const writerRulesNow = () => {
  if (!writerRulesCache || Date.now() - writerRulesCache.at > 60_000) writerRulesCache = { at: Date.now(), rules: liveWriterRules() };
  return writerRulesCache.rules;
};
// The latest change of either kind matters. A manual retarget supersedes earlier automation.
/** IMPLEMENT-FLEET-PROPOSAL-CLOSE r2 core: a fleet proposal is an offer to its parent's owner — the post-land pass closes it, the
 *  finisher never refreshes or rebuilds it. A title naming a proposal (snapshot or live) is enough to refuse (fail closed). */
const FLEET_PROPOSAL_TITLE = /^fleet proposal for #[1-9]\d*$/i;

/** The finish-batch worker's admission: of the requested candidates, those the tick reserved in `book.pending` whose PR is still
 *  OPEN · ready · same head · same base · not vetoed — and never a fleet proposal (a desk job submitted before the tick's pending
 *  filter must not run a refresh/rebuild that moves a proposal's head while its parent is unmerged). */
export async function admitFinishBatch(
  d: Pick<LandDeps, 'prNow' | 'org' | 'judHold' | 'stateRoot'> & Partial<Pick<LandDeps, 'cellLink' | 'nameGuard'>>,
  book: { readonly pending?: readonly FinishCand[] },
  requested: readonly FinishCand[],
): Promise<FinishCand[]> {
  const reserved = new Map((book.pending ?? []).map(c => [finishCandidateKey(c), c]));
  const batch: FinishCand[] = [];
  for (const want of requested) {
    const candidate = reserved.get(finishCandidateKey(want));
    if (!candidate) continue;
    if (FLEET_PROPOSAL_TITLE.test(candidate.pr.title.trim())) continue;
    const pr = await d.prNow(candidate.pr.number);
    if (pr?.state !== 'OPEN' || pr.draft || pr.head !== candidate.pr.head || pr.base !== candidate.pr.base) continue;
    if (FLEET_PROPOSAL_TITLE.test(pr.title.trim())) continue;
    if (vetoFor(d, readHolds(d.stateRoot), pr)) continue;
    batch.push({ ...candidate, pr });
  }
  return batch;
}

const proposalTimeline = 'timelineItems(last:1,itemTypes:[AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT,BASE_REF_CHANGED_EVENT]){nodes{__typename ... on AutomaticBaseChangeSucceededEvent{createdAt oldBase newBase}}}';
type Change = { __typename: string; oldBase?: string; newBase?: string; createdAt?: string };
function automaticBase(change?: Change, mergedAt?: string): string | null {
  if (change?.__typename !== 'AutomaticBaseChangeSucceededEvent' || change.newBase !== 'main' || !change.oldBase) return null;
  if (mergedAt && !(Date.parse(change.createdAt ?? '') >= Date.parse(mergedAt))) return null;
  return change.oldBase;
}

export function proposalBaseFromGh(pr: PrInfo, slug: string | null, json: (args: string[]) => unknown, mergedAt?: string): string | null {
  const [owner, repo] = slug?.split('/') ?? [];
  if (!owner || !repo) throw new Error('Missing proposal repository');
  const query = `query($owner:String!,$repo:String!,$pr:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$pr){state baseRefName headRefName headRefOid title ${proposalTimeline}}}}`;
  const response = json(['api', 'graphql', '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `pr=${pr.number}`, '-f', `query=${query}`]) as
    { data: { repository: { pullRequest: GhPr & { timelineItems: { nodes: Change[] } } } } };
  const current = response.data.repository.pullRequest;
  if (current.state !== 'OPEN' || current.headRefOid !== pr.head || current.headRefName !== pr.headRef || current.title !== pr.title)
    throw new Error('Proposal changed since snapshot');
  if (current.baseRefName !== 'main') return current.baseRefName;
  return automaticBase(current.timelineItems.nodes[0], mergedAt);
}

function toPr(p: GhPr, authors: Record<string, string>): PrInfo & { authorLogin: string } {
  const login = p.author?.login ?? '';
  return { number: p.number, head: p.headRefOid, base: p.baseRefName, draft: p.isDraft, state: p.state as PrInfo['state'], title: p.title,
    ...(p.mergeable === 'CONFLICTING' || p.mergeStateStatus === 'DIRTY' ? { headMove: 'CONFLICTING' as const }
      : p.mergeStateStatus === 'BEHIND' || p.mergeable === 'BEHIND' ? { headMove: 'BEHIND' as const } : p.mergeable === 'MERGEABLE' ? { mergeableNow: true } : {}),
    authorLogin: login, author: authors[login] ?? resolveWriterSeat({ pr: { body: p.body ?? null, headRef: p.headRefName ?? null } }, writerRulesNow()).seat, files: (p.files ?? []).map(f => f.path),
    ...(p.headRefName ? { headRef: p.headRefName } : {}), ...(p.isCrossRepository ? { crossRepo: true } : {}), ...(p.createdAt ? { createdAt: p.createdAt } : {}),
    ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
    ...(typeof p.body === 'string' ? { body: p.body } : {}), labels: (p.labels ?? []).map(l => l.name) };
}

/** The shared snapshot can predate a body edit; the last merge check must not use it as current. */
export function readFreshLandBody(pr: PrInfo, json: (args: string[]) => unknown): PrInfo | null {
  const p = json(['pr', 'view', String(pr.number), '--json', 'number,headRefOid,state,isDraft,body']) as Partial<GhPr> | null;
  if (!p || p.number !== pr.number || typeof p.body !== 'string' || typeof p.headRefOid !== 'string' ||
      !['OPEN', 'CLOSED', 'MERGED'].includes(p.state ?? '') || typeof p.isDraft !== 'boolean') return null;
  return { ...pr, head: p.headRefOid, state: p.state as PrInfo['state'], draft: p.isDraft, body: p.body };
}

/** Authoritative PR state and merge commit, including non-open PRs. */
function reviewGatePrFromGh(n: number, json: (args: string[]) => unknown, authors: Record<string, string> = {}, strict = false): PrInfo | null {
  let raw: unknown;
  try { raw = json(['pr', 'view', String(n), '--json', 'number,headRefOid,baseRefName,isDraft,state,title,author,files,headRefName,body,labels,createdAt,mergedAt,mergeCommit,isCrossRepository']); } catch (e) { if (strict) throw e; return null; }
  const p = raw as GhPr & { mergedAt?: string; mergeCommit?: { oid?: string } | null };
  if (strict && (p?.number !== n || !['OPEN', 'CLOSED', 'MERGED'].includes(p.state ?? ''))) throw new Error(`Invalid PR #${n} response`);
  if (!p || p.number !== n) return null;
  return { ...toPr(p, authors), ...(p.mergeCommit?.oid ? { mergeSha: p.mergeCommit.oid } : {}), ...(p.mergedAt ? { mergedAt: p.mergedAt } : {}) };
}

/** SECURITY-PRE-LAND-GATE-REMOVE: merged facts for the post-land window. */
export function landedPrFromGh(n: number, json: (args: string[]) => unknown, authors: Record<string, string> = {}, strict = false): PrInfo | null {
  const pr = reviewGatePrFromGh(n, json, authors, strict);
  return pr?.state === 'MERGED' ? pr : null;
}

export interface ResolveLandPrNowOpts {
  readonly repo: LandRepo;
  readonly stateRoot: string;
  readonly authors?: Record<string, string>;
  readonly now?: () => number;
  readonly policy?: GhGovernorPolicy | null;
  readonly git?: LocalGitRunner;
  readonly snapshot?: { readonly fetchedAt: number; readonly prs: readonly OpenPrRecord[]; readonly source?: 'cache' | 'fresh' | 'stale' };
}

/** When a head was committed, from the shared repository · null = this repository does not hold it. */
const headCommittedAt = (repo?: string) => (head: string): number | null => {
  const r = gitAt(repo ?? landTarget().root ?? process.cwd())(['log', '-1', '--format=%ct', head]), at = Number(r.stdout.trim()) * 1000;
  return r.status === 0 && at > 0 ? at : null;
};
/** One turn of the line of clashes: `eln land graph head-moves`. */
async function headMovesTurn(d: LandDeps) {
  const { tickHeadMoves, clashList } = await import('../land-graph/smart-merge/head-move-clock.js');
  const { loadSmartMergeGraphPolicy } = await import('../land-graph/smart-merge/live.js');
  const { countBlocks } = await import('../land-graph/smart-merge/clash-size.js'), git = gitAt(landTarget().root ?? process.cwd());
  return tickHeadMoves(d, {
    blocks: (main, head) => countBlocks(git, main, head),
    prs: () => {
      const snap = landInventory(landTarget(), d.stateRoot, 'head-moves', loadSmartMergeGraphPolicy().headMoveListMaxMin * 60) as unknown as { prs: GhPr[]; fetchedAt: number };
      const prs = clashList(snap, Date.now());
      return prs ? { prs: prs.map(p => toPr(p, {})), fetchedAt: snap.fetchedAt } : null;
    },
    main: () => d.incremental?.mainSha() ?? null, headAt: headCommittedAt(), git: gitAt(landTarget().root ?? process.cwd()), finish: finishHeadMoveJob,
  });
}

/** Shared CLI worker entry; simulations replace only its external PR read. */
export async function finishHeadMoveJob(d: LandDeps, job: import('../kit/gate-desk/index.js').Job, opts: { repo?: string; seat?: string; say?: (pr: number, body: string) => void } = {}): Promise<void> {
  const { runHeadMoveJob, executeHeadMove, rejectHeadMove } = await import('../land-graph/smart-merge/head-move.js');
  if (job.result?.rejection === 'brain-key-unavailable') {
    const want = finisherCandidates(job)[0]?.pr;
    if (want) rejectHeadMove(d.stateRoot, want, Number(job.params.observed), d.now().getTime());
    return;
  }
  const { settleMerge } = await import('../land-graph/smart-merge/settle.js');
  const { moveVeto } = await import('../land-graph/smart-merge/head-move-clock.js');
  const want = finisherCandidates(job)[0]!.pr;
  if (job.result?.disposition === 'no-brain-road') {
    const { skipHeadMove } = await import('../land-graph/smart-merge/head-move.js');
    skipHeadMove(d.stateRoot, want, Number(job.params.observed), d.now().getTime(), 'No brain was reached');
    return;
  }
  await runHeadMoveJob(d.stateRoot, want, Number(job.params.observed), () => d.now().getTime(),
    n => d.prNow(n), p => !!moveVeto({ veto: h => vetoFor(d, h, p), holds: readHolds(d.stateRoot), pr: p, headAt: headCommittedAt(opts.repo), now: d.now().getTime() }), async pr => {
    let solved: import('../land-graph/smart-merge/head-move-receipt.js').HeadMoveReceipt | undefined;
    const { greenFollows } = await import('../land-graph/smart-merge/head-move-receipt.js');
    await executeHeadMove(d.stateRoot, pr, Number(job.params.observed), () => d.now().getTime(),
      async () => {
        const seat = opts.seat ?? process.env.ELANOUS_TRACK ?? landingOwner();
        if (!mayRunSmartMerge(seat)) throw Error(`seat ${seat} may not run land ops`);
        if (job.kind !== 'offload-run' || job.status !== 'done' || job.result?.rc !== 0) {
          const rcText = typeof job.result?.rc === 'number' && Number.isFinite(job.result.rc) ? `rc ${job.result.rc}` : 'rc unavailable';
          const why = job.result?.why?.trim();
          const tailLine = (text?: string) => text?.trim().split('\n').map(s => s.trim()).filter(Boolean).at(-1)?.slice(0, 160); // not-policy: length of one log line
          let said = tailLine(job.result?.outTail);
          if (!said) {
            try {
              const { offloadOutPaths } = await import('../kit/gate-desk/live.js');
              const paths = offloadOutPaths(d.stateRoot, job.key);
              for (const p of [paths.stdout, paths.stderr]) {
                try {
                  said = tailLine(readFileSync(p, 'utf8'));
                  if (said) break;
                } catch { /* absent or unreadable output must not hide status and rc */ }
              }
            } catch { /* ignore */ }
          }
          const kind = job.kind !== 'offload-run' ? `kind ${job.kind}, ` : '';
          const detail = [why, said && (!why || !why.includes(said)) ? said : undefined].filter(Boolean).join(': ');
          throw Error(`remote job ${job.status} (${kind}${rcText})${detail ? `: ${detail}` : ''}`);
        }
        const { offloadOutPaths } = await import('../kit/gate-desk/live.js');
        const output = readFileSync(offloadOutPaths(d.stateRoot, job.key).stdout, 'utf8');
        type Ports = import('../land-graph/smart-merge/body.js').SmartMergeBoundaries;
        const answer = JSON.parse(output.trim().split('\n').at(-1) ?? '') as { result?: import('../land-graph/smart-merge/body.js').SmartMergeRunResult; receipt?: import('../land-graph/smart-merge/head-move-receipt.js').HeadMoveReceipt; error?: string; cards?: Parameters<Ports['card']>[0][]; lessons?: Parameters<Ports['lesson']>[0][]; handoffs?: Parameters<NonNullable<Ports['handoff']>>[0][] };
        if (answer.result && (answer.result.pr !== pr.number || (answer.result.headBefore && answer.result.headBefore !== pr.head))) throw Error('remote result has wrong PR or head');
        if (answer.cards?.length || answer.lessons?.length) {
          const sm = await import('../land-graph/smart-merge/live.js');
          const ports = sm.liveBoundaries({ repo: opts.repo ?? landTarget().root ?? process.cwd(), stateRoot: d.stateRoot, by: seat, focusedHosts: [],
            resolvePr: async () => ({ ok: false, pr: pr.number, why: 'receipt only' }) }, sm.loadSmartMergeGraphPolicy());
          for (const card of answer.cards ?? []) if (card.pr === pr.number && card.head === pr.head) ports.card(card);
          for (const lesson of answer.lessons ?? []) ports.lesson(lesson);
        }
        for (const row of answer.handoffs ?? []) if (row.pr === pr.number && row.head === pr.head) {
          const lane = await import('../kit/smart-merge/repair-lane.js');
          lane.appendRepairRow(d.stateRoot, row); lane.noteRepairWake(d.stateRoot, { pr: row.pr, head: row.head, at: row.at, freshness: true });
        }
        if (!answer.result) throw Error(answer.error ?? 'remote merge result missing');
        if (answer.result.outcome !== 'merged') return answer.result;
        if (!answer.receipt) throw Error('remote merge receipt missing');
        solved = answer.receipt;
        const { pushHeadMoveReceipt } = await import('../land-graph/smart-merge/head-move-receipt.js');
        const repo = opts.repo ?? landTarget().root ?? process.cwd();
        // A brain solved a clash in a file of security, secrets, money or deletion: the hold stands before the push, so the head never lands unread.
        const { guardedClash } = await import('../land-graph/smart-merge/server-brains.js');
        const guarded = guardedClash(answer.receipt.resolutions.filter(r => r.type === 'llm').map(r => r.path));
        const reason = guarded.length ? `A brain solved a clash in ${guarded.join(', ')}: DIRECTOR reads it first` : '';
        if (reason) setHold(d.stateRoot, pr.number, reason, seat, d.now());
        let after: string;
        try {
          after = pushHeadMoveReceipt(gitAt(repo), tmpdir(), 'origin',
            { pr: pr.number, head: pr.head, branch: pr.headRef!, main: job.params.pinned_main! }, answer.receipt);
        } catch (e) { if (reason) clearHold(d.stateRoot, pr.number, h => h.reason === reason); throw e; }
        // the branch's lines main's now stand for, in tests and scenes only: said where its author reads
        const gone = answer.receipt.resolutions.filter(r => r.gone?.length);
        if (gone.length) try {
          const { goneComment } = await import('../land-graph/smart-merge/main-in-tests.js');
          const say = opts.say ?? ((n: number, body: string) => { ghRun(['pr', 'comment', String(n), '--body', body], landTarget()); });
          say(pr.number, goneComment(gone, after));
        } catch {
          // unsaid lines never land in silence: the receipt keeps them and the pull request waits for a reader
          if (!readHolds(d.stateRoot)[String(pr.number)]) setHold(d.stateRoot, pr.number, `The merge left lines out of ${gone.map(r => r.path).join(', ')} and the comment that names them could not be written`, seat, d.now());
        }
        const receiptDir = join(d.stateRoot, 'land-graph', 'smart-merge');
        mkdirSync(receiptDir, { recursive: true });
        const path = join(receiptDir, `${pr.number}-${after.slice(0, 12)}.json`), tmp = `${path}.${randomUUID()}.tmp`; // not-policy: receipt filename uses a twelve-character head prefix
        try { writeFileSync(tmp, JSON.stringify({ ...answer.receipt, headAfter: after }) + '\n'); renameSync(tmp, path); }
        finally { rmSync(tmp, { force: true }); }
        if (!opts.repo) try { const target = landTarget(); invalidateOpenPrSnapshot(d.stateRoot, { slug: target.slug }, headChange(pr.number, after, repo)); } catch { /* next tick refreshes it */ }
        return { ...answer.result, headBefore: pr.head, headAfter: after };
      },
      after => settleMerge(d.stateRoot, opts.repo ?? landTarget().root ?? process.cwd(), pr, after, greenFollows(job.params.green === '1', solved)));
  });
}

/** ONE-ROW-CHANGES: a head this system just pushed, with its files read here. Unread, the whole list is dropped, as before. */
function headChange(pr: number, head: string, repo: string): InvalidateOpenPrSnapshotOpts | undefined {
  const names = defaultLocalGitRunner(repo, ['diff', '--name-only', '-z', `origin/main...${head}`], 10_000); // not-policy: a guard; one diff of names takes 20 ms
  return names.status === 0 && /^[0-9a-f]{40}$/iu.test(head) ? { changed: { pr, head, files: names.stdout.split('\0').filter(Boolean) } } : undefined;
}

/**
 * LATEST-LOCAL-GIT-SOURCE: resolve one PR's latest state (`prNow`) without calling `gh pr view` (0 calls).
 * Uses synced local git refs + shared open-PR snapshot when local-git-latest exists (fail-closed on fetch failure / stale);
 * falls back to the fresh shared open-PR snapshot only when local-git-latest has never been initialized (e.g. non-repo tests).
 */
export function resolveLandPrNow(prNumber: number, opts: ResolveLandPrNowOpts): PrInfo | null {
  const policy = opts.policy !== undefined ? opts.policy : liveGhGovernorPolicy();
  if (!policy) return null;
  const now = opts.now ?? Date.now;
  const target = { slug: opts.repo.slug, ...(opts.repo.root ? { cwd: opts.repo.root } : {}) };
  const authors = opts.authors ?? {};
  const readSnap = () => {
    if (opts.snapshot) return opts.snapshot;
    noRepo(opts.repo);
    return readOpenPrSnapshot(target, {
      stateRoot: opts.stateRoot, now, policy, sleep: sleepSync, timeoutMs: 60_000, mergeHints: true, markFirst: inTheLine(opts.stateRoot), // Source: matches openPrsFromSnapshot timeout.
      run: (args, o) => runGhCliWithResult(args, { ...o, caller: 'land-graph', bin: gh() }),
    });
  };
  const fresh = assessLocalGitLatest(opts.stateRoot, target, policy, now());
  if (fresh.ok) {
    let snap: { readonly fetchedAt: number; readonly prs: readonly OpenPrRecord[]; readonly source?: 'cache' | 'fresh' | 'stale' } | null = null;
    try { snap = readSnap(); } catch { snap = null; }
    const res = readPrFromLocalLatest(target, prNumber, {
      stateRoot: opts.stateRoot, repo: fresh.state.repo, now, policy,
      ...(opts.git ? { git: opts.git } : {}),
      snapshot: snap ? { fetchedAt: snap.fetchedAt, prs: snap.prs } : null,
    });
    if (!res.ok || !res.pr) return null;
    // A local head can advance independently of the metadata snapshot. Never attach the old head's merge hint to it.
    const row = res.pr;
    const { mergeable: _mergeable, mergeStateStatus: _mergeStateStatus, ...withoutHints } = row;
    if (row.state !== 'OPEN') return toPr(withoutHints as unknown as GhPr, authors);
    const hints = successfulLocalGitSync(fresh.state) && (!opts.repo.root || fresh.state.repo === opts.repo.root)
      ? localMarks({ repo: fresh.state.repo, ...(opts.git ? { git: opts.git } : {}) }, [{ number: prNumber, headRefOid: row.headRefOid }], fresh.state.mainSha!, fresh.state.prRefPrefix, { timeoutMs: 60_000 }).hints.get(prNumber) : undefined;
    // A snapshot hint may describe an older main, even when its PR head is unchanged.
    return toPr({ ...withoutHints, ...hints } as unknown as GhPr, authors);
  }
  // Local-git-latest exists but is failed or stale → fail closed (never guess latest from stale refs or call gh pr view).
  if (fresh.state !== null) return null;
  // Local-git-latest absent (e.g. non-repo unit test): answer from the single shared open-PR snapshot when fresh.
  const snap = readSnap();
  if (snap.source === 'stale') return null;
  const hit = snap.prs.find(p => p.number === prNumber);
  if (!hit) return null;
  const { mergeable: _mergeable, mergeStateStatus: _mergeStateStatus, ...withoutHints } = hit;
  return toPr(withoutHints as unknown as GhPr, authors);
}

/** LAND-STEWARD RED-RECEIPT: same-head PREGATE-RED receipts, newest first (read as `red` receipts; decide() keeps only focused/tsc-timeout reds). */
export function redReceipts(dirs: string[], head: string, pr?: number): Receipt[] {
  return markStoppedTwice(readPregateRedReceipts(dirs, head, pr, defaultRetryHosts()[0] ?? ''));
}
/** Receipt layout written by RES pregate.py (light and full): receipt.json with steps[] {name, exit} and rawSha256 {<stage>.raw: sha}. */
export function readReceipt(dir: string, o: { red?: boolean; expectedPr?: number } = {}): Receipt | null {
  return readPregateReceipt(dir, { ...o, defaultHost: defaultRetryHosts()[0] ?? '' });
}

/**
 * RECEIPT-PREFER-READABLE (12-03: #42127 · #42059 got a fresh gcp3/aws2 receipt, but the land graph kept reading the older
 * same-head msb1/minim5 receipt — first in directory order — whose host is offline → «focused raw unreadable» forever).
 * Among same-head receipts: a local raw first · then one whose focused result can be read (its host answers, or the step
 * exit survives a swept raw) · then the first as before. `focusedOf` is asked only when no local raw exists.
 */
export function pickSameHeadReceipt(rs: readonly Receipt[], hasLocalRaw: (r: Receipt) => boolean, focusedOf: (r: Receipt) => Focused): Receipt | undefined {
  if (rs.length <= 1) return rs[0];
  return rs.find(hasLocalRaw) ?? rs.find(r => focusedOf(r) !== 'unreadable') ?? rs[0];
}

/**
 * LAND-RECEIPT-REHOME ② (12-03: 10 of 19 «focused-unreadable» rows were fresh REDs masked this way): a GREEN receipt whose focused
 * result cannot be read (its host is down) loses to a NEWER RED receipt of the same head whose verdict can be read — a non-focused
 * red step (the step exits are in receipt.json) or a readable focused raw. The land graph then reports pregate-red /
 * baseline-failing-focused, not focused-unreadable. A launcher-infra RED never measured the PR and never wins. `reds` newest first.
 */
export function preferReadableRed(green: Receipt, reds: readonly Receipt[], o: { readable: (r: Receipt) => boolean; at: (r: Receipt) => number }): Receipt {
  if (o.readable(green)) return green;
  const since = o.at(green);
  return reds.find(r => {
    const v = redVerdict(r);
    return o.at(r) > since && v?.kind !== 'launcher-infra' && (v?.kind === 'other' || v?.kind === 'no-focused-stage' || v?.kind === 'merge-conflict' || o.readable(r));
  }) ?? green;
}
const receiptAt = (r: Receipt): number => { const m = (r as Receipt & { mtimeMs?: number }).mtimeMs; return typeof m === 'number' ? m : 0; };

const readJsonFile = (p: string): Record<string, unknown> | null => {
  try { const v = JSON.parse(readFileSync(p, 'utf8')) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
};

const INDIVIDUAL_DISPOSITION_ACTORS: ReadonlySet<string> = new Set(['CLAUDE-OP', 'OP', 'DIRECTOR']);

function hasCompleteOpDispositions(triage: Record<string, unknown>, mustFix: readonly string[]): boolean {
  if (!mustFix.length) return false;
  if (typeof triage.by !== 'string' || !INDIVIDUAL_DISPOSITION_ACTORS.has(triage.by)) return false;
  if (!Array.isArray(triage.dispositions) || triage.dispositions.length < mustFix.length) return false;
  const entries = triage.dispositions.filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object' && !Array.isArray(d));
  return mustFix.every((finding, idx) => entries.some(entry => {
    const reason = typeof entry.disposition === 'string' ? entry.disposition.trim() : typeof entry.reason === 'string' ? entry.reason.trim() : '';
    if (!reason) return false;
    return entry.index === idx || entry.finding === finding || entry.text === finding;
  }));
}

/** The review of this exact head: reads the ONE review stage ledger (`stage-ledger/review.jsonl` · REVIEW-STAGE-ONE-LEDGER)
 *  first when present, falling back to legacy `review-results/pr-<PR>-<head12>.json` projections written by `elanous self review`.
 *  3-axis separation (AUTOPSY-LAND-REVIEW-DISPOSITION):
 *   - actualSecurity4Findings: structured securityFindings · securityClass · legacy findings[] in security-4 without disposition (never auto-waived);
 *   - functionalMustFix: non-security mustFix on a fail verdict (never auto-waived by loop:*; requires author fix or individual CLAUDE-OP/OP disposition). */
const liveReviewHolds = new Map<string, LiveReviewHold>();
/** One live review gate per state root ⊕ config root ⊕ repo (its ledger indexes are cached across ticks and train picks). */
const landIdentities = new Map<string, LandReceiptIdentity>();
export interface LandReceiptIdentity {
  patchId(head: string): string | null;
  carries(pr: number, kind: ReceiptKind, oldHead: string, head: string, recorded?: RecordedPatchId): IdentityMatch;
  carried(c: ReceiptCarried): void;
  /** REVIEW-WAIVER-FRESH-HEAD: the door's identity key of `head` (equal iff the door's `same` · kit/receipt-identity identityKey) ·
   *  null = unmeasured (fail closed: keyed by head). */
  ownDiffId(head: string): string | null;
  /** merge-base(main, head) the identity was measured on · null = unmeasured */
  mergeBase(head: string): string | null;
}
/** LAND-SMART-RECEIPT-PATCHID: the land side of the one receipt identity kit — git in the land repo (a missing head is fetched),
 *  `receipt.carried` / `receipt.unmeasured` rows in the land ledger (once per pr ⊕ kind ⊕ heads per process). */
export function landReceiptIdentity(stateRoot: string, repo: string): LandReceiptIdentity {
  const key = `${stateRoot}\0${repo}`;
  let li = landIdentities.get(key);
  if (li) return li;
  const g = gitAt(repo, { timeoutMs: 60_000 });
  const id = createReceiptIdentity({
    git: g, policy: () => loadReceiptIdentityPolicy(),
    ensure: (h) => { if (g(['cat-file', '-e', `${h}^{commit}`], { env: { GIT_NO_LAZY_FETCH: noLazyFetchEnv().GIT_NO_LAZY_FETCH! } }).status !== 0) g(['fetch', '-q', 'origin', h]); },
    // LAND-DECIDE-IDENTITY-DISK-CACHE: the next tick reads measured identities back (graphs/policies/land-review-hold.yaml disk_cache_max).
    store: fileIdentityStore(join(stateRoot, 'land-graph', 'receipt-identity-cache.jsonl'), () => { try { return loadReceiptIdentityPolicy().diskCacheMax; } catch { return undefined; } }),
    // LAND-DECIDE-BUDGET-STARVE: a gone head is not fetched again by every tick process (retried after the kit's retry window).
    missStore: fileMissStore(join(stateRoot, 'land-graph', 'receipt-identity-miss.json')),
  });
  const row = (r: Omit<LedgerRow, 'at' | 'mode'>) => { try { appendLedger(stateRoot, { at: new Date().toISOString(), mode: 'live', ...r }); } catch { /* observation only */ } };
  const carried = carriedOnce(c => row({ pr: c.pr, head: c.to_head, event: 'receipt.carried', from_head: c.from_head, to_head: c.to_head, patch_id: c.patch_id, kind: c.kind, via: c.via }));
  const unmeasured = new Set<string>();
  li = {
    carries(pr, kind, oldHead, head, recorded) {
      const m = id.carries(kind, oldHead, head, recorded);
      if (!m.same && m.unmeasured && !unmeasured.has(`${pr}\0${oldHead}\0${head}`)) {
        unmeasured.add(`${pr}\0${oldHead}\0${head}`);
        row({ pr, head, event: 'receipt.unmeasured', from_head: oldHead, to_head: head, kind, why: m.reason.slice(0, 200) });
      }
      return m;
    },
    carried,
    patchId(head) { const own = id.of(head); return own.ok ? own.patchId : null; },
    ownDiffId(head) { return id.key(head); },
    mergeBase(head) { const own = id.of(head); return own.ok ? own.mergeBase : null; },
  };
  landIdentities.set(key, li);
  return li;
}

function isSameHeadReceiptDir(dir: string, pr: number, head: string): boolean {
  return basename(dir).startsWith(`${pr}-${head.slice(0, 12)}-`);
}

export function landReceiptReviewDir(pr: number, head: string, receipt: Pick<Receipt, 'dir'> | null, greenDirs: readonly string[]): string | null {
  if (receipt) return basename(dirname(receipt.dir)) === 'PREGATE-RED' ? null : receipt.dir;
  // A same-head green lane still needs a repair decision when receipt selection could not read its proof.
  return greenDirs.find(dir => isSameHeadReceiptDir(dir, pr, head)) ?? null;
}

/** The land review hold policy for the review readers · unreadable → the strict #43779 rule (an unsettled proof blocks). */
/** GOAL-CONTRACT-AT-REGISTRATION: the release line boards' items, read at most once a minute per process (the land tick asks per PR). */
let releaseLineItemsCache: { at: number; boards: ReadonlyArray<readonly { id: string; contract?: unknown }[]> } | null = null;
function liveReleaseLineItems(): ReadonlyArray<readonly { id: string; contract?: unknown }[]> {
  const now = Date.now();
  if (releaseLineItemsCache && now - releaseLineItemsCache.at < 60_000) return releaseLineItemsCache.boards;
  const { releaseBoards } = require('../release-loop/release-line.js') as typeof import('../release-loop/release-line.js');
  const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  const boards = releaseBoards(3).map(v => { try { return listChecklist(v).items; } catch { return []; } });
  releaseLineItemsCache = { at: now, boards };
  return boards;
}

function reviewHoldPolicyOrStrict(): { proofBlocksClearVerdict: boolean } {
  try { return loadReviewHoldPolicy(); } catch { return { proofBlocksClearVerdict: true }; }
}

/** Recover a same-head green receipt before selection drops a missing or unreadable file. */
export function readLandGreenReceipt(dir: string, pr: number, head: string, fetch: FetchReceiptSource = fetchReceiptSource): Receipt | null {
  const receipt = readReceipt(dir, { expectedPr: pr });
  if (receipt || !isSameHeadReceiptDir(dir, pr, head)) return receipt;
  const recovered = verifyReceiptSecurity(dir, pr, fetch);
  if (recovered.kind !== 'refetched') return null;
  const source = readPregateReceipt(dir, { expectedPr: pr }, recovered.raw);
  return source?.head === head ? source : null;
}

export function liveReviewHoldFor(stateRoot: string, configRoot: string, repo: string): LiveReviewHold {
  const key = `${stateRoot}\0${configRoot}\0${repo}`;
  let g = liveReviewHolds.get(key);
  if (!g) {
    const id = landReceiptIdentity(stateRoot, repo);
    const pushMark = createRepairPushMark(gitAt(repo, { timeoutMs: 30_000 }), id.mergeBase,
      () => (require('../kit/receipt-identity/index.js') as typeof import('../kit/receipt-identity/index.js')).loadReceiptIdentityPolicy().mainRef);
    g = createLiveReviewHold({
      directorRead: (pr, head) => (require('../land-graph/train/director-read.js') as typeof import('../land-graph/train/director-read.js')).readByDirector(seatStateRoot(), pr, head),
      winPatchId: id.patchId, winRepo: repo,
      stateRoot, configRoot, accept: (r) => (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).acceptReviewRecord(r).ok,
      carries: (kind, old, head, pr) => id.carries(pr, kind, old, head),
      // #47545: the auto-repair push mark — the head commit's trailer read from the land repo (not fetched = null → fail closed)
      // the PR's own range is measured against the receipt identity's main ref (land-review-hold.yaml identity.main_ref)
      repairPushMark: (head, policy) => (policy.absenceRepairPush ? pushMark(head, policy.absenceRepairPush) : null),
      guardedRepairMark: head => pushMark(head, GUARDED_REPAIR_MARK),
      onPostCheck: (pr, head) => {
        const { requestReview } = require('../kit/stage-ledger/review.js') as typeof import('../kit/stage-ledger/review.js');
        const io = (require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js')).liveReviewIo(stateRoot);
        if (!io) throw new Error('review ledger unavailable');
        const r = requestReview(io, { pr, head, actor: POST_CHECK_ACTOR, via: 'land-graph', scope: 'core', reason: 'review rounds used up' });
        if (!r.ok) throw new Error(r.reason);
      },
      fetchReceiptSource,
      // RECEIPT-REPAIR-PARK: identical repairs of one head ⊕ receipt source park it (land-review-hold.yaml receipt_security_repair).
      repairPark: fileRepairParkStore(join(stateRoot, 'land-graph', 'security-repair-park.json')),
      onRepairParkWriteFailed: (pr, head, e) => appendLedger(stateRoot, {
        at: new Date().toISOString(), mode: 'live', pr, head, event: 'receipt.security-park-write-failed',
        ...(e ? { why: e.why } : {}),
      }),
      verifiedSmartMergeCarry(pr, oldHead, head) {
        const root = join(stateRoot, 'land-graph');
        const parent = readGreenSmartMergeParent(root, pr, head);
        if (!parent) return false;
        if (parent === oldHead || id.carries(pr, 'pregate-green', oldHead, parent).same) return true;
        const grandparent = readGreenSmartMergeParent(root, pr, parent);
        return !!grandparent && (grandparent === oldHead || id.carries(pr, 'pregate-green', oldHead, grandparent).same);
      },
      // RECEIPT-SOURCE-REGATE: one row per (PR · head · verdict) per window — not one per check (src/land-graph/receipt-security-seen.ts).
      onReceiptSecurity: receiptSecurityLedgerSink(stateRoot, receiptSecurityRepeatMs),
      onCarried: (pr, head, c) => id.carried({ pr, kind: c.kind, from_head: c.fromHead, to_head: head, patch_id: c.patchId, via: c.via }),
    });
    liveReviewHolds.set(key, g);
  }
  return g;
}

/** A limited API can use an open snapshot only after both local landing and remote head checks. Its own ref keeps the shared main ref free for the train. */
export async function limitedReviewGatePr(n: number, list: () => Promise<readonly PrInfo[]>, run: (args: string[]) => { status: number | null; stdout?: string | null }): Promise<PrInfo | null> {
  try {
    const prs = await list();
    const pr = prs.find(p => p.number === n && p.state === 'OPEN');
    if (!pr || !pr.head || !pr.base || typeof pr.draft !== 'boolean' || typeof pr.title !== 'string') return null;
    if (run(['fetch', '-q', '--refmap=', 'origin', '+refs/heads/main:refs/elanous/review-gate-main']).status !== 0) return null;
    const log = run(['log', 'refs/elanous/review-gate-main', '--format=%s']);
    if (log.status !== 0 || typeof log.stdout !== 'string') return null;
    if (log.stdout.split('\n').some(line => line.includes(`(#${n})`))) return null;
    const ref = `refs/pull/${n}/head`;
    const remote = run(['ls-remote', 'origin', ref]);
    if (remote.status !== 0 || typeof remote.stdout !== 'string') return null;
    const lines = remote.stdout.trim().split('\n');
    const fields = lines.length === 1 ? lines[0]!.split(/\s+/) : [];
    return fields.length === 2 && fields[1] === ref && fields[0]!.toLowerCase() === pr.head.toLowerCase() ? pr : null;
  } catch { return null; }
}

/** REVIEW-ONE-READER-PR-LAND: the live review gate read of one PR (src/land-graph/review-gate-live.ts) — `eln land review-gate` and
 *  `pr land`'s review evidence (pr-land-overlap-evidence checkReview) ask this one function · null = the PR is unreadable. */
export async function liveReviewGate(prNumber: number, depsOverride?: LandDeps): Promise<import('../land-graph/review-gate-live.js').ReviewGateRead | null> {
  const { readReviewGate } = require('../land-graph/review-gate-live.js') as typeof import('../land-graph/review-gate-live.js');
  const d = depsOverride ?? defaultLandDeps();
  // An open-PR snapshot and local main can both lag a merge. Ask the authoritative PR state first.
  const gateDeps = depsOverride ? d : { ...d, landedPr: undefined, prNow: async (n: number) => {
    try {
      const pr = reviewGatePrFromGh(n, args => ghJson(args, landTarget(readConfig())), {}, true);
      if (!pr?.head || !pr.base || typeof pr.draft !== 'boolean' || typeof pr.title !== 'string') throw new Error('Invalid PR facts');
      return pr;
    } catch (error) {
      if (!(error instanceof GhGovernorRefusal)) throw error;
      const repo = landTarget(readConfig()).root ?? process.cwd();
      const run = gitAt(repo);
      return limitedReviewGatePr(n, async () => readLandTickSnapshot(d.stateRoot, readConfig(), landTarget(readConfig()), { cachedOnly: true }).prs, args => run(args, { env: {} }));
    }
  } };
  try { return await readReviewGate(gateDeps, prNumber, () => liveReviewHoldFor(d.stateRoot, dirname(join(getElanousConfigDir(), 'review-results')), landTarget(readConfig()).root ?? process.cwd())); }
  catch { return null; }
}

export function readTerraReview(dir: string, pr: number, head: string, postLand = false): TerraReview | null {
  try {
    const { readLandReviewLive } = require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js');
    const fromLedger = readLandReviewLive(join(dir, '..'), pr, head, postLand);
    if (fromLedger) {
      return {
        verdict: fromLedger.verdict,
        securityFindings: [...fromLedger.securityFindings],
        ...(fromLedger.mustFix?.length ? { mustFix: [...fromLedger.mustFix] } : {}),
      };
    }
  } catch { /* fall back to legacy projection file */ }
  const j = readJsonFile(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`));
  if (!j || typeof j.verdict !== 'string' || j.reviewed !== true || j.invalid === true) return null; // a completed review only
  // REVIEW-LEDGER-WRITE-GAP-FU ①: a clear saved while its ledger row could not be written (stageLedgerGap) is not read from the
  // legacy file — the ledger's gap row reads «not reviewed» and this fallback must not lift it (fail closed). Its FAIL still reads.
  if (typeof j.stageLedgerGap === 'string' && j.stageLedgerGap.trim() && j.verdict.toLowerCase() !== 'fail') return null;
  // VERDICT-FILE-SIGNED: any review record claiming judiciary seat authority (`reviewer=JUD*`) must verify Ed25519 signature fail-closed.
  if (isJudVerdictCandidate(undefined, j)) {
    const verified = verifyJudVerdict(j, { expectedPr: pr, expectedHead: head, stateRoot: dirname(dir) });
    if (!verified.ok) return null;
  }
  // The model that actually answered must satisfy the review routing policy (LLM-ROUTE-BY-GUARDIAN: Terra · Claude ACP ·
  // grok fallback — never GLM), not one hardcoded engine: an 11-11 grok-fallback review is a review.
  // REVIEW-ACCEPT-ACP: an alias respondedModel (`opus[1m]`) is judged by the requested route in `model` (`acp:claude/opus`).
  const { acceptReviewRecord } = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
  if (!acceptReviewRecord({ respondedModel: j.respondedModel, model: j.model }).ok) return null;
  if (j.headCommit !== head) return null;
  const sec = legacyReviewSecurity(j);
  const proof = readReviewProof(j);
  // Legacy reviews can contain an empty findings array alongside actionable mustFix entries.
  // Without explicit proof flags, that empty array is not a classified disposition of those entries.
  const legacyEmptyFindings = Array.isArray(j.findings) && j.findings.length === 0 &&
    Array.isArray(j.mustFix) && j.mustFix.length > 0 && !('coreClear' in j) && !('securityClear' in j) && !('invalidFindings' in j);
  if (proof.findings && !legacyEmptyFindings) {
    const settled = coreProofSettled(proof, sec, reviewScenePass(pr, head));
    // SEC4-REVIEW-PATH-ONLY (대표 12-07 21:5x «PASS/WARN 이면 clear»): the same knob the admission reads — a PASS/WARN with 0 security-4
    // findings keeps its verdict when the policy no longer lets an unsettled core proof block it (the open core stays FU). Only a counted
    // 0 relaxes — a malformed securityFindings (unknown count) keeps the strict «fail», the same as the admission (#43886 r3).
    if (!postLand && !settled && legacyReviewSecurityCount(j) === 0 && ['pass', 'warn'].includes(String(j.verdict).toLowerCase()) && !reviewHoldPolicyOrStrict().proofBlocksClearVerdict) {
      return { verdict: j.verdict, securityFindings: sec };
    }
    return { verdict: settled ? 'warn' : 'fail',
      securityFindings: sec, mustFix: openCore(proof).map(f => f.text) };
  }
  const mustFix: string[] = [];
  for (const m of Array.isArray(j.mustFix) ? j.mustFix : []) {
    if (typeof m === 'string' && m.trim()) {
      mustFix.push(m);
    } else if (m && typeof m === 'object' && !Array.isArray(m)) {
      const o = m as Record<string, unknown>;
      const txt = typeof o.text === 'string' ? o.text : typeof o.title === 'string' ? o.title : '';
      if (txt.trim() && !o.disposition) mustFix.push(txt);
    }
  }
  // JUD-LOOP-REVIEW + AUTOPSY-LAND-REVIEW-DISPOSITION:
  // - Actual security-4 findings (sec.length > 0): NEVER cleared by triage/waiver.
  // - Functional mustFix (mustFix.length > 0 on non-pass/warn): NEVER auto-waived by `loop:*`;
  //   only individual per-finding dispositions by CLAUDE-OP / OP clear it.
  // - Zero security findings AND zero mustFix: `loop:*` clear triage may clear to warn.
  if (!sec.length && !['pass', 'warn'].includes(j.verdict.toLowerCase())) {
    const t = readJsonFile(join(dir, `triage-${pr}-${head.slice(0, 12)}.json`));
    if (t && t.verdict === 'clear' && t.headCommit === head) {
      if (mustFix.length === 0 && typeof t.by === 'string' && t.by.startsWith('loop:')) {
        return { verdict: 'warn', securityFindings: [] };
      }
      if (mustFix.length > 0 && hasCompleteOpDispositions(t, mustFix)) {
        return { verdict: 'warn', securityFindings: [], mustFix: [] };
      }
    }
  }
  return { verdict: j.verdict, securityFindings: sec, ...((postLand || sec.length === 0) && mustFix.length ? { mustFix } : {}) };
}

type RebuildArgs = Parameters<typeof import('../autopilot/runner.js').queuePrRebuild>;

/** Read the source head at dispatch, including functional findings waived for admission. */
export async function queueReviewedPrRebuild(
  reviewDir: string,
  pr: Omit<RebuildArgs[0], 'mustFix'>,
  target: RebuildArgs[1],
  policy: RebuildArgs[2],
  stateRoot: string,
  opts: RebuildArgs[4],
) {
  const { queuePrRebuild } = await import('../autopilot/runner.js');
  const review = readTerraReview(reviewDir, pr.number, pr.head, true);
  return queuePrRebuild({ ...pr, mustFix: review?.mustFix }, target, policy, stateRoot, opts);
}

/** JUD veto verdicts on file for this head: review-results/{hold,jud,judb,jud3,judb-security}-<PR>-<head12>.json with verdict HOLD. */
export function readJudHold(dir: string, pr: number, head: string): { reason: string; by: string } | null {
  const trustRoot = readJudVerdictTrustRoot(dirname(dir));
  for (const pre of ['hold', 'jud', 'judb', 'jud3', 'judb-security']) {
    const filePath = join(dir, `${pre}-${pr}-${head.slice(0, 12)}.json`);
    const j = readJsonFile(filePath);
    if (!j || String(j.verdict ?? '').toLowerCase() !== 'hold') continue;
    if (typeof j.headCommit === 'string' && j.headCommit !== head) continue;
    const reviewer = typeof j.reviewer === 'string' ? j.reviewer : '';
    if (reviewer && !/^JUD/i.test(reviewer)) continue; // only the judiciary's verdicts are vetoes
    // VERDICT-FILE-SIGNED: when a judiciary trust root is provisioned or the verdict carries a signature,
    // verify Ed25519 signature + seat identity fail-closed so forged/impersonated `jud*-*.json` files are refused.
    if (pre !== 'hold' && (trustRoot !== null || j.verdictSignature !== undefined)) {
      const verified = verifyJudVerdict(j, { expectedPr: pr, expectedHead: head, trustRoot });
      if (!verified.ok) continue;
      const parsedJud = parseJudVerdictFilename(filePath);
      if (parsedJud?.expectedSeat && verified.signer !== parsedJud.expectedSeat) continue;
    }
    const why = Array.isArray(j.mustFix) && j.mustFix.length ? String(j.mustFix[0]).slice(0, 100) : '';
    const kind = typeof j.securityClass === 'string' && j.securityClass ? `security ${j.securityClass}` : 'HOLD';
    return { reason: `${kind} verdict ${pre}-${pr}-${head.slice(0, 12)}${why ? ` · ${why}` : ''}`, by: 'JUD' };
  }
  return null;
}

/** Baseline failure-name diff receipt for this head (land-name-diff-check.py format · introducedFailureNames = []).
 *  Looked up in the receipt dir and the OP evidence nd<PR>/ dirs of the last 3 days. headPass is read from the head raw log. */
export function findBaselineDiff(dirs: string[], head: string): BaselineDiff | null {
  for (const d of dirs) {
    let names: string[] = [];
    try { names = readdirSync(d).filter(n => /^(namediff|receipt|nd)[\w.-]*\.json$/.test(n)); } catch { continue; }
    for (const n of names) {
      const j = readJsonFile(join(d, n));
      if (!j || j.head !== head || !Array.isArray(j.introducedFailureNames) || j.introducedFailureNames.length !== 0) continue;
      if (typeof j.command !== 'string' || !j.command || !Array.isArray(j.headFailureNames) || typeof j.headLog !== 'string') continue;
      let log = '';
      try { log = readFileSync(j.headLog, 'utf8'); } catch { continue; }
      const f = parseFocused(log);
      if (f === 'unreadable' || !('pass' in f) || f.pass === 0) continue;
      return { receipt: join(d, n), command: j.command, headPass: f.pass, headFail: j.headFailureNames.length };
    }
  }
  return null;
}

/** extra.json for op-direct-land-v2.sh. Numbers come only from a receipt (A138): L0 doc-only and a swept raw carry no
 *  headTestRun (op-waiver plain mode needs none) · a baseline-name-diff carries the diff's own head run. */
export function landExtra(pr: PrInfo, r: Receipt, why: string, focused: Focused, ctx: { lane?: string; baselineDiff?: BaselineDiff | null } = {}): Record<string, unknown> {
  const receipt = join(r.dir, 'receipt.json');
  const base = { receipt, note: `land-graph (JUD-RELAX · veto only) · ${why}` };
  if (ctx.lane === 'L0-doc-only') return base;
  const nd = ctx.baselineDiff;
  const counts = focusedCounts(focused);
  if (counts && counts.fail === 0 && counts.pass > 0) return { ...base, headTestRun: { sha: pr.head, command: `bun test ${r.focused.join(' ')}`, pass: counts.pass, fail: 0, exit: 0, receipt } };
  if (nd) return { ...base, baselineNameDiff: { receipt: nd.receipt }, headTestRun: { sha: pr.head, command: nd.command, pass: nd.headPass, fail: nd.headFail, exit: 1, receipt } };
  return base; // swept raw with focused step exit 0: the receipt is the evidence, no hand-written counts
}

/**
 * PATH for the golden-path land command. The trigger runs under launchd, whose PATH resolves `python3` to the macOS
 * system Python 3.9 — and land-name-diff-check.py (PEP 604 `str | None` annotations) dies there with a TypeError, so
 * v2 printed «STOP baseline failure-name diff» for every live land on 11-26 (0 landed). Package-manager bin dirs that
 * exist go first, so `python3` is the same interpreter the seats use by hand.
 */
export function landToolPath(path: string | undefined, exists: (dir: string) => boolean = existsSync): string {
  const front = ['/opt/homebrew/bin', '/usr/local/bin'].filter(d => exists(d));
  if (path === undefined) return front.join(':');
  // Keep every original segment (an empty one means the cwd) in order; only the moved dirs leave their old place.
  const rest = path.split(':').filter(d => !front.includes(d));
  return front.length ? [...front, ...rest].join(':') : path;
}

// The push can succeed before repair one finishes refreshing the snapshot and printing JSON.
export function repairPushConfirmed(branch: string, candidate: string, repo = landTarget().root ?? process.cwd()): boolean {
  const ref = `refs/heads/${branch}`;
  const r = gitAt(repo, { timeoutMs: 30_000 })(['ls-remote', '--refs', 'origin', ref]);
  return r.status === 0 && r.stdout.trim() === `${candidate}\t${ref}`;
}

/** Async spawn with a kill timeout — the land command's spawnSync twin (status null on a signal / timeout, like spawnSync).
 *  Own process group (ssh / remote tsc grandchildren included): timeout → SIGTERM to the group, SIGKILL 30 s later; resolves on
 *  `exit` (a grandchild holding the pipe can no longer keep the tick lock past the timeout). */
export function spawnLand(cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    let stdout = ''; let stderr = ''; let done = false;
    const ch = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const group = (sig: NodeJS.Signals) => { try { if (ch.pid) process.kill(-ch.pid, sig); } catch { try { ch.kill(sig); } catch { /* already gone */ } } };
    let killT: ReturnType<typeof setTimeout> | undefined;
    // Bound the process runtime so a stalled child cannot hold the land tick indefinitely.
    const t = setTimeout(() => {
      group('SIGTERM');
      // Give the group 30 seconds to terminate gracefully before forcing it to stop.
      killT = setTimeout(() => { group('SIGKILL'); finish(null, 'Process group timed out'); }, 30_000);
    }, o.timeoutMs);
    const finish = (status: number | null, extra = '') => {
      if (done) return; done = true; clearTimeout(t);
      if (killT) {
        // The group leader may have exited while a child still owns pipes or does work.
        clearTimeout(killT); group('SIGKILL');
      }
      resolve({ status: killT ? null : status, stdout, stderr: extra ? `${stderr}\n${extra}` : stderr });
    };
    ch.stdout?.on('data', b => { stdout += String(b); });
    ch.stderr?.on('data', b => { stderr += String(b); });
    ch.on('error', e => finish(null, String(e)));
    // `exit` first: give the pipes a moment to drain, then resolve even if a grandchild still holds them.
    ch.on('exit', code => {
      if (killT) group('SIGKILL');
      // Allow pipe output to drain, but do not wait indefinitely for inherited descriptors.
      setTimeout(() => finish(code), 2_000);
    });
    ch.on('close', code => finish(code));
  });
}

function statMtime(path: string): number {
  try { return Math.trunc(statSync(path).mtimeMs); } catch { return 0; }
}

/** LAND-DECIDE-INCREMENTAL: O(1)-per-PR dirty-set dependencies backed by one receipt index and one git diff per tick. */
export function buildIncrementalDecideDeps(opts: {
  readonly repoCwd: string;
  readonly reviewDir: string;
  readonly greenDirs: (pr: number) => readonly string[];
  readonly redDirs: (pr: number) => readonly string[];
  readonly gitRun?: (args: string[]) => { status: number | null; stdout: string };
  /** LAND-CAPACITY-AUTOSCALE ③: this PR·head's review as the land graph reads it (stage-ledger/review.jsonl) — default the live read. */
  readonly reviewOf?: (pr: number, head: string) => unknown;
  /** LAND-DECIDE-BUDGET-MEMO: commits per first-parent log read (train-manager agent.yaml `decide_main_log_window`) · absent = per-sha diffs. */
  readonly mainLogWindow?: number;
}): IncrementalDecideDeps {
  const runGit = opts.gitRun ?? ((args: string[]) => git(opts.repoCwd, args));
  const reviewOf = opts.reviewOf ?? ((pr: number, head: string) => (require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js')).readLandReviewLive(join(opts.reviewDir, '..'), pr, head));
  let mainShaCached: string | null | undefined;
  return {
    mainSha() {
      if (mainShaCached !== undefined) return mainShaCached;
      const out = runGit(['rev-parse', '--verify', 'origin/main^{commit}']);
      const sha = out.status === 0 ? (out.stdout ?? '').trim() : '';
      mainShaCached = /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
      return mainShaCached;
    },
    mainChangedFiles(fromSha, toSha) {
      if (fromSha === toSha) return new Set<string>();
      const out = runGit(['diff', '--name-only', `${fromSha}..${toSha}`]);
      if (out.status !== 0) return null;
      return new Set((out.stdout ?? '').split('\n').map(s => s.trim()).filter(Boolean));
    },
    mainChangedFilesMany(fromShas, toSha) {
      // LAND-DECIDE-BUDGET-MEMO: one first-parent log read for every cache sha (merge commits diffed against their first parent).
      const wanted = new Set(fromShas.filter(s => s !== toSha && /^[0-9a-f]{40}$/i.test(s)));
      if (!wanted.size || !/^[0-9a-f]{40}$/i.test(toSha) || !opts.mainLogWindow) return new Map();
      const out = runGit(['log', '--first-parent', '--diff-merges=first-parent', '--name-only', '--format=@%H', '-n', String(opts.mainLogWindow), toSha]);
      return out.status === 0 ? mainChangedFilesFromLog(out.stdout ?? '', wanted) : new Map();
    },
    receiptFingerprint(pr, head) {
      const h12 = head.slice(0, 12);
      const g = opts.greenDirs(pr).map(d => `g:${basename(d)}:${statMtime(join(d, 'receipt.json'))}:${statMtime(join(d, 'SUMMARY.json'))}`);
      const r = opts.redDirs(pr).map(d => `r:${d.split('/').pop()}:${statMtime(join(d, 'receipt.json'))}`);
      const rev = statMtime(join(opts.reviewDir, `pr-${pr}-${h12}.json`));
      const tri = statMtime(join(opts.reviewDir, `triage-${pr}-${h12}.json`));
      // LAND-CAPACITY-AUTOSCALE ③ (12-02 실측: decide 410 s · reused 0 of 286 · «receipt-changed» 266): this PR·head's entry of the
      // review ledger, not the whole ledger's mtime — one review row anywhere used to re-judge every open PR, and the tick spent its
      // budget before it reached the ready PRs (07:18Z: 22 «tick budget spent»).
      const led = (() => { try { return createHash('sha1').update(JSON.stringify(reviewOf(pr, head) ?? null)).digest('hex').slice(0, 12); } catch { return 'unreadable'; } })();
      return `verified-receipts|${g.join(',')}|${r.join(',')}|rev:${rev}|tri:${tri}|led:${led}`;
    },
    holdFingerprint(pr, head) {
      const h12 = head.slice(0, 12);
      return ['hold', 'jud', 'judb', 'jud3', 'judb-security']
        .map(pre => `${pre}:${statMtime(join(opts.reviewDir, `${pre}-${pr}-${h12}.json`))}`)
        .join(',');
    },
  };
}

export { nameGuardAdded } from '../kit/customer-name-guard/added.js';

export { markPrListComplete, isPrListComplete } from '../land-graph/pr-list-completeness.js';

/** Capture the open set and the Git commit IDs used by a tick's readers. */
export function readLandTickSnapshot(
  stateRoot: string,
  cfg = readConfig(),
  target = landTarget(cfg),
  devices: { cachedOnly?: boolean; caller?: string; copyMaxAgeSec?: number; readPrs?: typeof openPrsFromSnapshot; git?: LocalGitRunner; now?: () => number; run?: SnapshotDeps['run'] } = {},
) {
  const authors = (cfg.authors && typeof cfg.authors === 'object' ? cfg.authors : {}) as Record<string, string>;
  const policy = liveGhGovernorPolicy();
  const cached = devices.cachedOnly ? readOpenPrSnapshotFile(stateRoot, target) : null;
  if (devices.cachedOnly && !cached) throw new Error('Shared open-PR snapshot unavailable');
  const age = cached ? (devices.now ?? Date.now)() - cached.fetchedAt : 0;
  if (devices.cachedOnly && (!policy || age < 0 || age > policy.snapshot.staleMaxSec * 1000)) throw new Error('Shared open-PR snapshot expired');
  const snapshot = devices.cachedOnly ? { ...cached!, source: age >= policy!.snapshot.ttlSec * 1000 ? 'stale' : 'cache', gitSnapshot: null } : devices.readPrs ? null : landInventory(target, stateRoot, devices.caller === 'land-graph-check' ? 'land-graph' : devices.caller, devices.copyMaxAgeSec, devices);
  const openPrs = snapshot ? snapshot.prs : devices.readPrs!(target, stateRoot, devices.caller);
  if (snapshot) {
    try { (require('../kit/pr-facts/snapshot-meta.js') as typeof import('../kit/pr-facts/snapshot-meta.js')).preserveSnapshotMeta(stateRoot, snapshot.prs); }
    catch (e) { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('land.snapshot-meta', 'preserve-failed', { error: String(e) }); }
  }
  const complete = !snapshot || (snapshot.prs.length < (policy?.snapshot.listLimit ?? 0) && snapshot.source !== 'stale' && !snapshot.skipped?.length);
  // Before a check is asked for, an aged list is refused (its heads may be old). A partial one still answers for the PRs it holds.
  if (devices.caller === 'land-graph-check-current' && snapshot?.source === 'stale') throw new Error('open pull request list is stale');
  const prs = (openPrs as unknown as GhPr[]).map(p => toPr(p, authors));
  if (devices.cachedOnly || snapshot?.source === 'stale') for (const pr of prs) { delete pr.headMove; delete pr.mergeableNow; }
  let gitSnapshot: LocalGitLatestState | null = snapshot?.gitSnapshot ?? null;
  if (devices.readPrs && !devices.cachedOnly && policy && target.root && existsSync(target.root)) {
    const root = target.root;
    const now = devices.now ?? Date.now, readHere = () => assessLocalGitLatest(stateRoot, { slug: target.slug, cwd: root }, policy, now());
    try {
      // LOOK-FETCHES-NOTHING: whoever takes an aged copy of the list takes the refs as they are too, while they are not too old. The refresh has its
      // own clock (latest-refresh, every 2 min); a train's read of one PR stood 10 to 18 s in that fetch and passed the 30 s of its look (12-25).
      const near = devices.copyMaxAgeSec === undefined ? null : readHere();
      if (!near?.ok) {
        refreshLocalGitLatestAtTickStart({ slug: target.slug, cwd: target.root }, {
          stateRoot, repo: target.root, now, policy, prNumbers: prs.map(p => p.number), ...(devices.git ? { git: devices.git } : {}),
        });
      }
      const fresh = near?.ok ? near : readHere();
      if (fresh.ok) gitSnapshot = fresh.state;
    } catch { /* PR metadata remains available when Git is unreadable. */ }
  }
  return { prs: markPrListComplete(prs, complete), openPrs, repo: target.root, gitSnapshot, complete };
}

// Only history is missing from the open snapshot. Batch unresolved branches once per
// inventory, never query OPEN by branch. Unknown history must not authorize a close.
type BaseHistory = import('../land-graph/land-graph.js').BasePrInfo;
type StackHistoryPage = { nodes?: GhPr[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } };
export function stackHistoryReader(prs: readonly PrInfo[], batchSize: number, query: (fields: string) => unknown) {
  const open = new Set(prs.filter(p => !p.crossRepo).map(p => p.headRef));
  const pending = [...new Set(prs.map(p => p.base).filter(b => b !== 'main' && !open.has(b)))];
  const history = new Map<string, BaseHistory>();
  return (pr: PrInfo): BaseHistory => {
    const index = pending.indexOf(pr.base);
    if (index >= 0) {
      let cursors = pending.splice(Math.floor(index / batchSize) * batchSize, batchSize).map(branch => ({ branch, after: null as string | null }));
      while (cursors.length > 0) {
        const fields = cursors.map(({ branch, after }, i) =>
          `b${i}:pullRequests(headRefName:${JSON.stringify(branch)},states:[CLOSED,MERGED],first:10${after ? `,after:${JSON.stringify(after)}` : ''},orderBy:{field:CREATED_AT,direction:DESC}){nodes{number state headRefOid isCrossRepository} pageInfo{hasNextPage endCursor}}`
        ).join(' ');
        const data = query(fields) as Record<string, StackHistoryPage | undefined>;
        const next: typeof cursors = [];
        cursors.forEach(({ branch }, i) => {
          const conn = data?.[`b${i}`];
          const nodes = conn?.nodes ?? [];
          const latest = nodes.find(p => !p.isCrossRepository);
          if (latest?.state === 'MERGED') history.set(branch, { state: 'MERGED', number: latest.number, head: /^[0-9a-f]{40}$/.test(latest.headRefOid) ? latest.headRefOid : null });
          else if (latest?.state === 'CLOSED') history.set(branch, { state: 'CLOSED', number: latest.number });
          else if (nodes.length > 0 && conn?.pageInfo?.hasNextPage && typeof conn.pageInfo.endCursor === 'string' && conn.pageInfo.endCursor.length > 0) {
            next.push({ branch, after: conn.pageInfo.endCursor });
          }
        });
        cursors = next;
      }
    }
    return history.get(pr.base) ?? { state: 'UNKNOWN' };
  };
}

// Proposal scans need only the automatic retarget event. The close guard still
// rechecks the individual live head, title and base before writing.
export function proposalHistoryReader(prs: readonly PrInfo[], batchSize: number, query: (fields: string) => unknown) {
  const pending = prs.filter(p => !p.crossRepo && p.base === 'main' && FLEET_PROPOSAL_TITLE.test(p.title.trim())).map(p => p.number);
  const bases = new Map<number, string | null>();
  return (pr: PrInfo) => {
    const index = pending.indexOf(pr.number);
    if (index >= 0) {
      const batch = pending.splice(Math.floor(index / batchSize) * batchSize, batchSize);
      const data = query(batch.map(n => `p${n}:pullRequest(number:${n}){${proposalTimeline}}`).join(' ')) as
        Record<string, { timelineItems: { nodes: Change[] } }>;
      for (const n of batch) {
        const nodes = data?.[`p${n}`]?.timelineItems?.nodes;
        if (Array.isArray(nodes)) bases.set(n, automaticBase(nodes[0]));
      }
    }
    if (!bases.has(pr.number)) throw new Error('Proposal timeline unavailable');
    return bases.get(pr.number)!;
  };
}

function landMainIndex(repoCwd: string, stateRoot: string, policy = liveLandedReadPolicy()) {
  return memoMainMergedIndex(landedGitAt(repoCwd), {
    maxCommits: policy.mainLogMaxCommits, file: mainMergedIndexPath(stateRoot), retryAfterMs: policy.budgetWindowSec * 1000,
  });
}

/** One run shares the same origin/main index and state root for landed facts and repair reconciliation. */
export function landReadDeps(target: LandRepo, repoCwd: string, stateRoot: string, authors: Record<string, string>,
  json: typeof ghJson = ghJson, installedSha?: () => string | null) {
  const policy = liveLandedReadPolicy();
  const index = landMainIndex(repoCwd, stateRoot, policy);
  const snapshotTarget = { slug: target.slug, ...(target.root ? { cwd: target.root } : {}) };
  const snapshot = snapshotOpenNumbers(() => {
    const file = readOpenPrSnapshotFile(stateRoot, snapshotTarget);
    if (!file && existsSync(snapshotPath(stateRoot, snapshotTarget))) failed('Open PR snapshot unreadable');
    return file;
  });
  let error: string | undefined;
  const failed = (why: string) => { error ??= why; };
  let actor = governorActor();
  const make = (singleRun: boolean) => {
    let main: ReturnType<typeof index> | undefined;
    let open: ReturnType<typeof snapshot> | undefined;
    const mainIndex = () => {
      if (!singleRun || main === undefined) main = index();
      if (!main) failed('Local main index unreadable');
      return main;
    };
    const reader = createLandedReader({
      stateRoot, policy, mainIndex, singleRun, failed,
      openNumbers: () => {
        if (!singleRun || open === undefined) open = snapshot();
        return open;
      },
      ghRead: n => landedPrFromGh(n, args => json(args, target, 'land-graph', actor), authors, true),
    });
    return { mainIndex, reader };
  };
  let run = make(false);
  return {
    beginLandedReads() {
      error = undefined;
      const stamped = governorActor();
      actor = stamped.startsWith('graph:land-graph/') ? stamped : graphRunActor('land-graph', randomUUID());
      run = make(true);
      return actor;
    },
    landedReadError: () => error,
    landedOnMain: (n: number) => run.mainIndex()?.merges.has(n) ?? false,
    landedPr: async (n: number) => run.reader.landedPr(n),
    // Neither on main nor open: only GitHub tells «closed» from «not read yet» (the same read budget as landedPr).
    closedPr: async (n: number) => {
      if (run.mainIndex()?.merges.has(n) || snapshot()?.has(n) || !run.reader.reserve()) return false;
      const p = json(['pr', 'view', String(n), '--json', 'number,state'], target, 'land-graph', actor) as { number?: number; state?: string } | null;
      return p?.number === n && p.state === 'CLOSED';
    },
    landedReadStats: () => run.reader.stats(),
    ...repairReconcileDeps(target, repoCwd, { mainIndex: () => run.mainIndex(), installedSha,
      json(args) {
        if (!run.reader.reserve()) return null;
        try { return json(args, target, 'land-graph', actor); }
        catch (e) { failed(String(e)); return null; }
      },
    }),
  };
}

/** The command of this very build, or the installed `eln` where its file is not there. Not `process.argv[1]`: the refill asks from inside `graph-nodes.ts`, so that file was started, had nothing to do and
 *  ended within two seconds, without a word (12-24 18:02Z to 12-25: every automatic run). */
export const walkCommand = (): string[] => [...elanousCliArgv(), '--config-dir', getElanousConfigDir()];

/** Give the open PRs of fleet bodies their run on to main, as many as goal-to-main.yaml#runs_at_once allows (0 = none). */
export async function startOpenPrWalks(d: Pick<LandDeps, 'stateRoot' | 'mode' | 'synthetic'>): Promise<{ started: number[]; walking: number }> {
  if (d.mode !== 'live' || d.synthetic) return { started: [], walking: 0 };
  try {
    const { startGoalWalks } = await import('../land-graph/goal-flow/live.js'), target = landTarget(readConfig()), repo = target.root ?? process.cwd();
    const w = startGoalWalks(d.stateRoot, repo, { slug: target.slug, ...(target.root ? { cwd: target.root } : {}) }, walkCommand());
    if (w.started.length || w.died.length) console.error(`goal-runs: started ${w.started.map(n => `#${n}`).join(' ') || 'none'} · ${w.walking} walking · ended without a result ${w.died.map(n => `#${n}`).join(' ') || 'none'}`);
    return { started: w.started, walking: w.walking };
  } catch (e) { console.error(`goal-walks: ${e instanceof Error ? e.message : String(e)}`); return { started: [], walking: 0 }; }
}

export function defaultLandDeps(over: Partial<LandDeps> = {}): LandDeps {
  const cfg = readConfig();
  const authors = (cfg.authors && typeof cfg.authors === 'object' ? cfg.authors : {}) as Record<string, string>;
  const mode: Mode = cfg.mode === 'live' ? 'live' : 'shadow';
  const cfgSlots = typeof cfg.slots === 'number' && cfg.slots > 0 ? cfg.slots : 1; // single-flight by default: one merge at a time
  // STAGE-SLOTS-BY-PRESSURE: the guardian's land slot cap (graphs/policies/stage-slots.yaml · its fresh snapshot) and the remote
  // lane host for each land's ratchet preflight · stale / absent snapshot → the config number and the registry's first host.
  const guardian = stageSlots.liveLandSlots();
  const slots = guardian ? guardian.cap : cfgSlots;
  const laneHosts = guardian?.ratchetHosts.length ? guardian.ratchetHosts : hostsFor('tsc').slice(0, 1);
  let landN = 0;
  let proposalHistory: ((pr: PrInfo) => string | null) | undefined;
  let baseHistory: ((pr: PrInfo) => BaseHistory) | undefined;
  const target = landTarget(cfg);
  const repoCwd = target.root ?? process.cwd();
  const readProposalBase = (pr: PrInfo, mergedAt?: string) =>
    proposalBaseFromGh(pr, target.slug, args => ghJson(args, { root: repoCwd, slug: null }), mergedAt);
  let prefetched = false; // this tick's one fetch for the reap loop (prefetchHeads)
  let staleMainFetched = false; // this tick's one `git fetch origin main` for the stale-base guard (LAND-CAPACITY-AUTOSCALE ④)
  // LAND-DECIDE-INCREMENTAL: scan PREGATE-GREEN / PREGATE-RED once per tick instead of 2× per PR.
  // TRAIN-REBOARD-RECEIPT-MISS: … and again once the lane changed (a long-lived holder — the land train serve — saw no new receipt).
  // GREEN-TO-QUEUE-INTAKE: the GREEN lane is read where the intake reads it (liveGreenDir honours ELANOUS_PREGATE_GREEN_DIR).
  const indexedReceiptDirs = freshPregateReceiptIndex(seatState, { root: (lane, s) => lane === 'PREGATE-GREEN' ? liveGreenDir(s) : undefined });
  const reviewDir = join(getElanousConfigDir(), 'review-results');
  const secReview = require('../land-graph/security-review-policy.js') as typeof import('../land-graph/security-review-policy.js');
  const secPolicy = secReview.loadSecurityReviewPolicy();
  // 착지 집사 policy pack (graphs/loop-agents/land-steward/policies.yaml · decision 11-27): only explicit lane pins reorder a
  // land run; no pins (or no pack) → no `order` → tickLand's own landOrder, exactly as before. The pack's `mode` is the
  // steward's live order (stewardDeps), never applied here.
  const policy = (require('../land-graph/lane-order.js') as typeof import('../land-graph/lane-order.js'));
  const pinned = policy.pinOrder((require('../kit/lane-pins/index.js') as typeof import('../kit/lane-pins/index.js')).loadLivePolicy(effectiveInstanceRoot())); // ⊕ the train manager's runtime pins (TTL)
  return {
    now: () => new Date(),
    stateRoot: effectiveInstanceRoot(),
    mode, slots,
    // LAND-SLOTS-LIVE-READ: the guardian's fresh cap during the decide phase (a stale/absent snapshot → null → the tick-start number).
    slotsNow: () => stageSlots.liveLandSlots()?.cap ?? null,
    ...(typeof cfg.orgPath === 'string' ? { org: { path: cfg.orgPath } } : {}),
    ...(typeof cfg.cardSeat === 'string' ? { cardSeat: cfg.cardSeat } : {}),
    async listPrs(caller = 'land-graph', copyMaxAgeSec) {
      const { prs, complete } = readLandTickSnapshot(this.stateRoot, cfg, target, { caller, copyMaxAgeSec, ...(caller === 'land-graph-check-current' ? { cachedOnly: true } : {}) });
      const policy = liveGhGovernorPolicy();
      const queryHistory = (fields: string) => {
        if (!target.slug) throw new Error('Missing history repository');
        const [owner, repo] = target.slug.split('/');
        const query = `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${fields}}}`;
        const result = ghJson(['api', 'graphql', '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-f', `query=${query}`],
          { root: repoCwd, slug: null }, caller) as { data: { repository: unknown } };
        return result.data.repository;
      };
      baseHistory = policy && complete && prs.length < policy.snapshot.listLimit
        ? stackHistoryReader(prs, policy.snapshot.filesBatch, queryHistory) : undefined;
      proposalHistory = policy ? proposalHistoryReader(prs, policy.snapshot.filesBatch, queryHistory) : undefined;
      return markPrListComplete(prs, complete);
    },
    openSnapshot(maxAgeSec) { const t = { slug: target.slug, ...(target.root ? { cwd: target.root } : {}) }; return maxAgeSec === undefined ? readOpenPrSnapshotFile(this.stateRoot, t) : lastOpenPrSnapshotFile(this.stateRoot, t, maxAgeSec * 1000); },
    async prNow(n, snapshot, freshBody) {
      // Use local refs and the shared snapshot except for the final, fresh-body check.
      const pr = await resolveLandPrNow(n, { repo: target, stateRoot: this.stateRoot, authors, ...(snapshot ? { snapshot } : {}) });
      if (!freshBody || !pr) return pr;
      return readFreshLandBody(pr, args => ghJson(args, target, 'land-graph'));
    },
    ...landReadDeps(target, repoCwd, over.stateRoot ?? effectiveInstanceRoot(), authors),
    receipt(pr, head) {
      return pickLandPregateReceipt(pr, head, repoCwd, this.stateRoot, indexedReceiptDirs(pr), indexedReceiptDirs(pr, 'PREGATE-RED'));
    },
    gateFixes() {
      // GATE-FIX-RECHECKS-REFUSED: the last 7 days of `fix` commits on the local origin/main (git only · 0 API calls).
      const out = git(repoCwd, ['log', 'origin/main', '--since=7.days', '--format=%cI%x09%s'], 30_000);
      if (out.status !== 0) return [];
      return (out.stdout ?? '').split('\n').flatMap(l => { const [at, subject] = l.split('\t'); return at && subject && /^fix\b/u.test(subject) ? [{ at, subject }] : []; });
    },
    olderReceiptHead(pr, head) {
      const rs = indexedReceiptDirs(pr).map(d => readReceipt(d, { expectedPr: pr })).filter((r): r is Receipt => !!r && r.head !== head);
      return rs.length ? rs[rs.length - 1]!.head : null;
    },
    receiptFolders: pr => [...indexedReceiptDirs(pr), ...indexedReceiptDirs(pr, 'PREGATE-RED')],
    focused: r => readFocused(r),
    security(pr, head) {
      const f = join(reviewDir, `pr-${pr}-${head.slice(0, 12)}.json`);
      try {
        const j = JSON.parse(readFileSync(f, 'utf8')) as { findings?: Array<{ category?: string; disposition?: string; title?: string }> };
        return (j.findings ?? []).filter(x => SECURITY4.includes(String(x.category ?? '').toLowerCase()) && !x.disposition).map(x => `${x.category}:${x.title ?? ''}`.slice(0, 80));
      } catch { return []; }
    },
    terra: (pr, head) => readTerraReview(reviewDir, pr, head),
    // LAND-TRAIN-HOLD-REVIEW-REQUIRED (graphs/policies/land-review-hold.yaml): REVIEW_REQUIRED receipt ⇒ same-head clear review or
    // a CROWN/OP waiver · a FAIL on the head blocks it · a held mark never lands. The land hold is decided before (f.hold).
    reviewHold(pr, receipt) {
      // A fleet goal's floor is checked against this exact PR head before landing.
      const { goalOfPr, redTestOf, redTestRefusal, changedTestOrScene, namedChangeReviewClear, namedChangeReviewMatches } = require('../kit/gate-desk/main-repair-proof.js') as typeof import('../kit/gate-desk/main-repair-proof.js');
      const row = goalOfPr(this.stateRoot, pr.number);
      let namedTestChange = false;
      if (row?.goal) {
        if (redTestOf(row)) {
          const { gitAt } = require('../git-fs/smart-run.js') as typeof import('../git-fs/smart-run.js');
          const { prDelta } = require('../kit/smart-merge/delta.js') as typeof import('../kit/smart-merge/delta.js');
          const git = gitAt(repoCwd, { timeoutMs: 60_000 });
          const delta = prDelta(git, pr.head);
          if ('error' in delta) return { admit: false, cls: 'review-required', why: `red test diff unavailable: ${delta.error}` };
          const { validCheapReceipt } = require('../kit/gate-desk/cheap-check.js') as typeof import('../kit/gate-desk/cheap-check.js');
          const { liveDeskStore } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
          const refusal = redTestRefusal(row, [], pr, delta.files, liveDeskStore(this.stateRoot).list('cheap-check-'), validCheapReceipt, git);
          // A changed test whose goal has its own proof is asked below only when that proof is missing.
          if (refusal && refusal.kind !== 'test-changed') return { admit: false, cls: refusal.kind === 'no-check' || refusal.kind === 'not-measured' ? 'review-required' : 'review-fail', why: `red test: ${refusal.why}` };
          namedTestChange = !refusal && !!changedTestOrScene(redTestOf(row) ?? '', delta.files);
        }
        const { extractGoalFloor } = require('../self-implement/goal-elaborate.js') as typeof import('../self-implement/goal-elaborate.js');
        const { hasGoalFloor, checkGoalFloorAgainstDiff } = require('../kit/requirement-judge/sign-decision.js') as typeof import('../kit/requirement-judge/sign-decision.js');
        const floor = extractGoalFloor(row.goal);
        if (hasGoalFloor(floor)) {
          const { gitAt } = require('../git-fs/smart-run.js') as typeof import('../git-fs/smart-run.js');
          const { prDelta } = require('../kit/smart-merge/delta.js') as typeof import('../kit/smart-merge/delta.js');
          const git = gitAt(repoCwd, { timeoutMs: 60_000 });
          const delta = prDelta(git, pr.head);
          if ('error' in delta) return { admit: false, cls: 'review-required', why: `goal floor diff unavailable: ${delta.error}` };
          const added = git(['diff', '--name-only', '--diff-filter=A', '-z', delta.mergeBase, delta.head]);
          if (added.status !== 0) return { admit: false, cls: 'review-required', why: 'goal floor added files unavailable' };
          const missing = checkGoalFloorAgainstDiff(floor, { files: delta.files, addedFiles: added.stdout.split('\0').filter(Boolean), diffText: delta.diff });
          // MAIN-REPAIR-PROOF-IS-THE-RED-TEST: the test that was red on main, measured red there and green here, stands for the new scene.
          let noProof: string | null = 'not a repair of main';
          // A main-repair proof cannot stand in for a scene explicitly requested in the goal.
          // Only a valid, uniquely delimited generated contract can be excluded; ambiguous text stays named.
          const { contractFromDocument } = require('../kit/goal-contract/index.js') as typeof import('../kit/goal-contract/index.js');
          const contract = contractFromDocument(row.goal);
          const asked = 'value' in contract
            ? row.goal.replace(/^## CONTRACT\r?\n```ya?ml\r?\n[\s\S]*?\r?\n```[ \t]*$/mu, '')
            : row.goal;
          const namedMissingScene = missing.some(m => {
            if (!m.startsWith('scene:')) return false;
            const id = m.slice('scene:'.length).split('/').at(-1);
            return !!id && asked.toLowerCase().includes(id.toLowerCase());
          });
          if (missing.length && redTestOf(row) && !namedMissingScene) {
            const { validCheapReceipt } = require('../kit/gate-desk/cheap-check.js') as typeof import('../kit/gate-desk/cheap-check.js');
            const { liveDeskStore } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
            noProof = redTestRefusal(row, missing, pr, delta.files, liveDeskStore(this.stateRoot).list('cheap-check-'), validCheapReceipt, git)?.why ?? null;
          }
          if (missing.length && noProof) return { admit: false, cls: 'review-fail', why: `goal-floor-miss: ${missing.join(' · ')}${redTestOf(row) ? ` · ${noProof}` : ''}` };
        }
      }
      // RED evidence has its own refusal routing and may have stopped before the security scan.
      const dir = landReceiptReviewDir(pr.number, pr.head, receipt, indexedReceiptDirs(pr.number));
      const hold = liveReviewHoldFor(this.stateRoot, dirname(reviewDir), repoCwd);
      // RECEIPT-REPAIR-PARK: the other same-head GREEN dirs — a sibling whose source verifies stands for the security block.
      const alt = dir ? indexedReceiptDirs(pr.number).filter(d => d !== dir && isSameHeadReceiptDir(d, pr.number, pr.head)) : [];
      const admission = hold.admission(pr, dir, null, alt);
      if (namedTestChange && admission.admit) {
        const { createReviewIndex } = require('../land-graph/review-hold.js') as typeof import('../land-graph/review-hold.js');
        const accept = (r: unknown) => (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).acceptReviewRecord(r as never).ok;
        const reviews = createReviewIndex(dirname(reviewDir), accept)(pr.number);
        let namedReview = false;
        try {
          const saved: unknown = JSON.parse(readFileSync(join(reviewDir, `pr-${pr.number}-${pr.head.slice(0, 12)}.json`), 'utf8'));
          namedReview = accept(saved) && namedChangeReviewMatches(pr.head, pr.body ?? '', saved);
        } catch { /* unreadable review is not evidence */ }
        // The named change permits a test edit only after this head's own clear review has actually answered it.
        if (!namedReview || !namedChangeReviewClear(pr.head, reviews)) return { admit: false, cls: 'review-required', why: 'named behaviour change awaits a clear review of this head and this named change with no core finding' };
      }
      return !receipt && dir && admission.admit ? hold.admission(pr, null, null) : admission;
    },
    // DECIDE-LOOKS-AT-EVERY-PR: null = a same-head GREEN folder is there, so the whole admission is asked (its receipt may need a repair).
    heldBeforeReceipt(pr) {
      if (landReceiptReviewDir(pr.number, pr.head, null, indexedReceiptDirs(pr.number))) return null;
      return markedHeld(pr, loadReviewHoldPolicy()) ?? { admit: false, cls: 'review-required', why: 'no receipt yet, so no review was read' };
    },
    reviewHoldFp(pr) { return liveReviewHoldFor(this.stateRoot, dirname(reviewDir), repoCwd).fp(pr); },
    // GOAL-CONTRACT-AT-REGISTRATION: the PR's bound cells with a security4 `unknown` contract (release line boards · one read a minute)
    contractUnknown(pr) {
      const { prCellIds } = require('../kit/cell-busy/index.js') as typeof import('../kit/cell-busy/index.js');
      const ids = prCellIds({ title: pr.title, body: pr.body ?? '' });
      if (!ids.size) return [];
      const { contractUnknownCells } = require('../kit/contract-intake/draft.js') as typeof import('../kit/contract-intake/draft.js');
      return contractUnknownCells(ids, liveReleaseLineItems());
    },
    // TEMP-HQ-SECURITY-ADVISORY (graphs/policies/security-review.yaml): the switch ⊕ the post-land security review queue.
    securityReview: now => secReview.liveSecurityReviewState(now),
    mainLands: gitMainLandReads(landedGitAt(repoCwd)),
    postLandPolicy: { ...secPolicy.postLand, receiptLine: secPolicy.receiptLine },
    postLandReadback: (pr, head) => readTerraReview(reviewDir, pr, head, true),
    postLandReview(pr, head, scope) {
      const { liveReviewIo } = require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js');
      const { requestReview } = require('../kit/stage-ledger/review.js') as typeof import('../kit/stage-ledger/review.js');
      const io = liveReviewIo(this.stateRoot);
      if (!io) return null;
      const r = requestReview(io, { pr, head, actor: 'LAND-GRAPH', via: 'land-graph', reason: `post-land ${scope} review · ${secPolicy.receiptLine}`, scope });
      return r.ok ? r.id : null;
    },
    judHold: (pr, head) => readJudHold(reviewDir, pr, head),
    // LAND-SINGLE-RESPECTS-HOLDS: the train's drops ledger (`eln land train drop`) — the single lane holds a dropped PR@head too.
    queueDrop(pr) { return liveQueueDropReader(this.stateRoot)().get(pr) ?? null; },
    // CUSTOMER-NAME-SCRUB: the PR title and added lines against the customer-name list kept outside git (<stateRoot>/land-graph/
    // customer-names.txt · source = the customer artifacts bucket) · main's message is train-written (mergeRaceIo.merge · the land command)
    nameGuard(pr) {
      const { nameGuardAdded } = require('../kit/customer-name-guard/added.js') as typeof import('../kit/customer-name-guard/added.js');
      const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
      const { cachedNameGuard } = require('../kit/customer-name-guard/index.js') as typeof import('../kit/customer-name-guard/index.js');
      return cachedNameGuard({ listPath: join(landHome(this.stateRoot), 'customer-names.txt'), cacheDir: join(landHome(this.stateRoot), 'name-guard'), note: (event, data) => debug.log('customer-name-guard', event, data),
        read: car => nameGuardAdded((args, timeoutMs, env) => git(repoCwd, args, timeoutMs, env), car) })(pr);
    },
    baselineDiff(pr, head) {
      const days = [0, 1, 2].map(k => join(seatState(), 'OP', 'evidence', ymd(new Date(Date.now() - k * 86_400_000)), `nd${pr}`));
      const own = [...indexedReceiptDirs(pr), ...indexedReceiptDirs(pr, 'PREGATE-RED')].filter(d => d.split('/').pop()!.startsWith(`${pr}-${head.slice(0, 12)}-`));
      return findBaselineDiff([...own, ...days], head);
    },
    incremental: buildIncrementalDecideDeps({
      repoCwd,
      reviewDir,
      greenDirs: pr => indexedReceiptDirs(pr, 'PREGATE-GREEN'),
      redDirs: pr => indexedReceiptDirs(pr, 'PREGATE-RED'),
      ...(() => { const w = trainManagerPolicyNumber('decide_main_log_window'); return w ? { mainLogWindow: w } : {}; })(),
    }),
    async land(pr, r, why, ctx) {
      const e = join(seatState(), 'OP', 'evidence', ymd(new Date())); mkdirSync(e, { recursive: true });
      const extra = join(e, `land-graph-extra-${pr.number}.json`);
      const focused: Focused = ctx?.lane === 'L0-doc-only' ? 'unreadable' : this.focused(r);
      writeFileSync(extra, JSON.stringify(landExtra(pr, r, why, focused, ctx ?? {})));
      const cmd = typeof cfg.landCmd === 'string' ? cfg.landCmd : join(seatState(), 'OP', 'tools', 'op-direct-land-v2.sh');
      // LAND-TICK-CEILING: async — the tick runs its reserved lands in parallel (spawnSync blocked the event loop: one at a time).
      // LAND-TSC-ON-LANE (12-01 23:4x 실측: cap 8 → 41 by the lane room, yet every land's tsc preflight went to the registry's
      // first tsc host (load 20 on 18 cores) while the lane spread only the ratchet): the land's tsc runs first on the same
      // lane host the guardian opened for its ratchet (measured room), then the usual rotation.
      // RATCHET-UNMEASURED rotation (12-03 재발: 재시도 head가 같은 host-not-allowed lane host에 재진입): the retry's lane
      // host rotates by the head's earlier unmeasured refusals — the same attempt-based rotation the tsc preflight has.
      const rEnv = ratchetEnv(laneHosts, landN++ + (ctx?.ratchetAttempt ?? 0));
      const out = await spawnLand('zsh', [cmd, String(pr.number), pr.head, `land-graph 착지 · ${why}`, extra],
        { cwd: repoCwd, env: { ...process.env, PATH: landToolPath(process.env.PATH), ...(target.slug ? { GH_REPO: target.slug } : {}), ...rEnv,
          // TSC-TIMEOUT: an unmeasured land-time tsc retries on the next host of the rotation.
          LAND_TSC_HOSTS: tscHostsFor(ctx?.tscAttempt ?? 0, landTscHostsByCapacity(cfg, rEnv)) }, timeoutMs: 40 * 60_000 }); // Source: v2 preflight ≤ ~30 min on one tsc host.
      // LAND-CAPACITY-AUTOSCALE ②: a merge that lost GitHub's base-moved race to a lane-mate is retried here (merge only · HQ merge
      // lock · main moved on none of this PR's files) instead of a full re-run of the land command a tick later.
      const raced = await retryMergeRace({ rc: out.status ?? 99, text: `${out.stdout}\n${out.stderr}` }, pr, landMergeRacePolicy(), mergeRaceIo(this, target, repoCwd, pr));
      const text = raced.text;
      appendFileSync(join(e, `land-graph-${pr.number}.log`), text);
      if (raced.rc === 0) {
        invalidateOpenPrSnapshot(this.stateRoot, { slug: target.slug }, { leftPr: pr.number }); // only this PR left the open set
        const pol = liveGhGovernorPolicy();
        if (pol && target.root && existsSync(target.root)) {
          const prev = assessLocalGitLatest(this.stateRoot, { slug: target.slug, cwd: target.root }, pol, Date.now());
          if (prev.state !== null) {
            refreshLocalGitLatest({ slug: target.slug, cwd: target.root }, {
              stateRoot: this.stateRoot, repo: target.root, now: Date.now, policy: pol, prNumbers: [pr.number], force: true,
            });
          }
        }
      }
      return { rc: raced.rc, text };
    },
    landStaggerMs: 10_000, // Source: one `git fetch origin main` in the shared checkout ≈ 5–10 s (12-01 seats/OP)
    staleRevert(pr, retryInFreshRepo) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { detectStaleBaseRevert, parseDeclaredRemovals, retryStaleBaseRevert } = require('../land-guard/stale-base-revert.js') as typeof import('../land-guard/stale-base-revert.js');
      const cwd = repoCwd;
      const g = (args: string[], env?: NodeJS.ProcessEnv) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 120_000, ...(env ? { env } : {}) }); // Source: one fetch of main + the PR head.
      // LAND-CAPACITY-AUTOSCALE ④ (12-02 실측: a full `git fetch origin` per reserved land in the checkout the land-runs fetch in →
      // «cannot lock ref» gh-error refusals · seconds per reservation): main once per tick (a failed fetch is retried by the next PR).
      // The land command runs this guard again on a fresh main before its merge (exit 11), so a tick-old main here only orders work.
      if (!retryInFreshRepo && !staleMainFetched) {
        const f = g(['fetch', '-q', 'origin', 'main']);
        if (f.status !== 0 && g(['config', '--bool', '--get', 'remote.origin.promisor']).stdout?.trim() === 'true') {
          throw new Error('git fetch origin main failed: promisor remote unavailable');
        }
        if (f.status !== 0) return { ok: false, why: `fetch failed: ${(f.stderr ?? '').trim().slice(0, 120)}` };
        staleMainFetched = true;
      }
      if (!retryInFreshRepo && g(['cat-file', '-e', `${pr.head}^{commit}`], noLazyFetchEnv()).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr.number}/head`]);
      // REVERT-GUARD-DECLARED-SUPERSEDE: the PR body's «의도된 삭제: <path|#PR> (<reason>)» lines are honored.
      const declared = parseDeclaredRemovals(pr.body);
      const r = retryInFreshRepo ? retryStaleBaseRevert(cwd, pr.head, declared) : detectStaleBaseRevert(cwd, 'origin/main', pr.head, { declared });
      if (r.ok) return { ok: true };
      // SMART-MERGE ①: say whether each wiped file is in the PR's own change (merge-base..head) — «not own» = a stale copy.
      const own = prDelta(gitAt(cwd), pr.head);
      const ownFiles = new Set('error' in own ? [] : own.files);
      return { ok: false, why: r.hits.map(h => `${h.file}←${h.commit.slice(0, 10)}${'error' in own ? '' : ownFiles.has(h.file) ? ' (own)' : ' (not own)'}`).join(', ').slice(0, 240), detail: r.card };
    },
    postOnce(to, body, key) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try { store.appendWithProvenance({ from: 'land-graph', to, kind: 'request', intent: 'request', needsAck: true, body }, key); }
      finally { store.close(); }
    },
    post(to, body, opts) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { findIncidentThreadRoot, incidentThreadRef } = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
      const store = openMsgStore();
      // INCIDENT-MAIL-KIND-EVENT: action-required refusals go as `request` (+ deadline); informational alerts go as `event` (auto-consumed).
      // Same-incident re-notifications chain onto the earliest message in that incident's thread (`replyTo` + `correlationId`).
      try {
        const kind = opts?.kind ?? 'info';
        const isReq = kind === 'request';
        const correlationId = opts?.correlationId;
        const threadRef = opts?.threadRef ?? (correlationId ? incidentThreadRef(correlationId) : undefined);
        const replyTo = correlationId ? (findIncidentThreadRoot(store, correlationId) ?? undefined) : undefined;
        store.post({
          from: 'land-graph',
          to,
          kind,
          intent: isReq ? 'request' : 'info',
          needsAck: isReq,
          body,
          ...(isReq && opts?.deadlineAt ? { deadlineAt: opts.deadlineAt } : {}),
          ...(correlationId ? { correlationId } : {}),
          ...(replyTo !== undefined ? { replyTo } : {}),
          ...(threadRef ? { refs: [threadRef] } : {}),
        } as Parameters<typeof store.post>[0]);
      } finally { store.close(); }
    },
    incident: policy.loadIncidentPolicy(),
    record(line) {
      appendFileSync(join(seatState(), 'OP', `COACH-ACTIONS-${ymd(new Date())}.md`), `- ${line}\n`);
    },
    finisher: finisherDeps(target, repoCwd, retryHosts(cfg)),
    smartMerge: smartMergeDeps(target),
    // LAND-SMART-MERGE-NOT-REFUSE ③④: the overlap record's actual / land rows (kit/feature-overlap/hot-record).
    hotFiles: () => hotFileSets(repoCwd),
    stageSignal(res, newRows, tickStart) {
      stageSlots.recordStageSignal(landSignalOf(res, newRows, slots, tickStart, new Date()));
    },
    stageCarrySignal(at, why) {
      stageSlots.recordLandCarriedSignal(at, why);
    },
    stageCarryIntervalMs: stageSlots.landCarryIntervalMs() ?? undefined,
    stageSmartMergeSignal(res, outcomes, ledger) {
      const waiting = res.decisions.filter(isCapacityWait).length;
      const sig = landSmartMergeSignalOf(outcomes, ledger, waiting, slots, new Date());
      if (sig) stageSlots.recordStageSignal(sig);
    },
    basePrState(pr) {
      return baseHistory?.(pr) ?? { state: 'UNKNOWN' };
    },
    retargetToMain(pr) {
      const out = ghRun(['pr', 'edit', String(pr.number), '--base', 'main'], target);
      if (out.ok) invalidateOpenPrSnapshot(this.stateRoot, { slug: target.slug }, { changed: { pr: pr.number, base: 'main' } });
      return out.ok ? { ok: true } : { ok: false, why: out.stderr.toString('utf8').trim().slice(0, 160) };
    },
    refreshLatest(prs) {
      // Only where local-git-latest is in use (state written once): an absent state keeps prNow's snapshot fallback.
      const pol = liveGhGovernorPolicy();
      if (!pol || !target.root || !existsSync(target.root)) return;
      if (assessLocalGitLatest(this.stateRoot, { slug: target.slug, cwd: target.root }, pol, Date.now()).state === null) return;
      refreshLocalGitLatest({ slug: target.slug, cwd: target.root }, {
        stateRoot: this.stateRoot, repo: target.root, now: Date.now, policy: pol, prNumbers: prs.map(p => p.number),
      });
    },
    prefetchHeads(prs) {
      const pol = liveGhGovernorPolicy();
      if (pol && target.root && existsSync(target.root)) {
        const r = refreshLocalGitLatest({ slug: target.slug, cwd: target.root }, {
          stateRoot: this.stateRoot, repo: target.root, now: Date.now, policy: pol, prNumbers: prs.map(p => p.number),
        });
        prefetched = r.ok;
        return;
      }
      prefetched = prefetchPrHeads(repoCwd, prs);
    },
    superseded: pr => supersededInMain(repoCwd, pr, { prefetched }),
    ...cellLinkDeps(),
    ...repairCellDeps(),
    proposalBase(pr) {
      if (!proposalHistory) throw new Error('Proposal inventory unavailable');
      return proposalHistory(pr);
    },
    closePr(pr, comment, parentMergedAt) {
      if (fleetProposalParent(pr) !== null &&
          readProposalBase(pr, parentMergedAt) !== pr.base)
        return { ok: false, why: 'Proposal base changed since snapshot' };
      const said = ghRun(['api', '-X', 'POST', `${repoPath(target)}/issues/${pr.number}/comments`, '-f', `body=${comment}`], target);
      const out = said.ok ? ghRun(['api', '-X', 'PATCH', `${repoPath(target)}/pulls/${pr.number}`, '-f', 'state=closed'], target) : said;
      if (out.ok) invalidateOpenPrSnapshot(this.stateRoot, { slug: target.slug }, { leftPr: pr.number });
      return out.ok ? { ok: true } : { ok: false, why: out.stderr.toString('utf8').trim().slice(0, 160) };
    },
    // PR-ZOMBIE-AGING (graphs/policies/pr-aging.yaml): head age from the local head commit (no fetch) · conflict from RED steps.
    prAging: livePrAgingPolicy(),
    headTimes: heads => headCommitTimes(repoCwd, heads),
    redSteps: (pr, head) => [...new Set(redReceipts(indexedReceiptDirs(pr, 'PREGATE-RED'), head, pr).flatMap(r => (r.red?.failed ?? []).map(f => f.name)))],
    toDraft(pr) {
      const out = ghRun(['pr', 'ready', String(pr.number), '--undo'], target);
      if (out.ok) invalidateOpenPrSnapshot(this.stateRoot, { slug: target.slug }, { changed: { pr: pr.number, draft: true } });
      return out.ok ? { ok: true } : { ok: false, why: out.stderr.toString('utf8').trim().slice(0, 160) };
    },
    ...(pinned ? { order: pinned } : {}),
    // The train owns merges. Keep the desk for outstanding jobs, facts and finishers.
    ...liveLandDeskDeps(
      over.stateRoot ?? effectiveInstanceRoot(),
      join(import.meta.dir, '..', '..'),
      { includeFactsDesk: !(over.receipt || over.focused || over.baselineDiff || over.terra || over.reviewHold) && over.factsDesk === undefined },
    ),
    rehome: liveReceiptRehome(effectiveInstanceRoot(), (pr, head) => {
      // LAND-RECEIPT-REHOME: this head's receipts (GREEN ⊕ RED · none → the PR's older-head receipts a patch-id reuse may have picked)
      const h12 = head.slice(0, 12);
      const own = (d: string) => d.split('/').pop()!.startsWith(`${pr}-${h12}-`);
      const green = indexedReceiptDirs(pr).map(d => readReceipt(d, { expectedPr: pr })).filter((r): r is Receipt => !!r);
      const red = indexedReceiptDirs(pr, 'PREGATE-RED').map(d => readReceipt(d, { red: true, expectedPr: pr })).filter((r): r is Receipt => !!r);
      const all = [...green, ...red];
      const same = all.filter(r => r.head === head && own(r.dir));
      const facts = resourceFacts();
      return strandedReceipts({ receipts: (same.length ? same : all).map(r => ({ host: r.host, localRaw: localFocusedRaw(r) !== null })),
        pregateHosts: hostsFor('pregate', { facts }), unavailable: h => liveReceiptHostUnavailable(h, facts.hosts) });
    }),
    ...over,
  };
}

/** RECEIPT-SOURCE-REGATE: train-manager policies receipt_security_event_repeat_min (ms) · absent → 0 = every check writes its row. */
let receiptSecurityRepeat: number | null = null;
export function receiptSecurityRepeatMs(): number {
  if (receiptSecurityRepeat === null) {
    const v = trainPolicies().receipt_security_event_repeat_min;
    receiptSecurityRepeat = typeof v === 'number' && v > 0 ? v * 60_000 : 0; // not-policy: unit conversion
  }
  return receiptSecurityRepeat;
}

/** The train manager's policies (graphs/loop-agents/train-manager/agent.yaml) — {} when unreadable. */
function trainPolicies(repoRoot = join(import.meta.dir, '..', '..')): Record<string, unknown> {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    return (parse(readFileSync(join(repoRoot, 'graphs', 'loop-agents', 'train-manager', 'agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> } | null)?.policies ?? {};
  } catch { return {}; }
}

/** LAND-CAPACITY-AUTOSCALE ②: the merge-race retry numbers (train-manager policies land_merge_race_*) · any missing → null (no retry). */
function landMergeRacePolicy(pol: Record<string, unknown> = trainPolicies()): MergeRacePolicy | null {
  const n = (k: string): number | null => (typeof pol[k] === 'number' && (pol[k] as number) >= 0 ? pol[k] as number : null);
  const retries = n('land_merge_race_retries'); const gapSec = n('land_merge_race_gap_sec'); const lockWaitSec = n('land_merge_lock_wait_sec');
  return retries === null || gapSec === null || lockWaitSec === null ? null : { retries, gapSec, lockWaitSec };
}

/** LAND-CAPACITY-AUTOSCALE ②: the merge-race retry's io — the HQ merge lock (<stateRoot>/land-graph/merge.lock · one merge at a time)
 *  · `git fetch origin main` in the land checkout (a failed fetch = unreadable: never a stale main) · the veto on the head now · the
 *  PR state (local latest · API 0) · `gh pr merge --squash --match-head-commit` through the governed door. */
function mergeRaceIo(d: LandDeps, target: LandRepo, repoCwd: string, pr: PrInfo): MergeRaceIo {
  return {
    async lock(waitMs) {
      const until = Date.now() + waitMs;
      for (;;) {
        const release = acquireLock(d.stateRoot, Date.now(), undefined, 'merge.lock');
        if (release || Date.now() >= until) return release;
        await new Promise(r => setTimeout(r, 1_000)); // not-policy: lock poll interval
      }
    },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    mainNow() {
      if (!broughtMain(repoCwd)) return null;
      const r = git(repoCwd, ['rev-parse', '--verify', 'origin/main^{commit}']);
      const sha = r.status === 0 ? (r.stdout ?? '').trim() : '';
      return /^[0-9a-f]{40}$/u.test(sha) ? sha : null;
    },
    changedFiles(from, to) {
      const r = git(repoCwd, ['diff', '--name-only', `${from}..${to}`]);
      return r.status === 0 ? (r.stdout ?? '').split('\n').map(f => f.trim()).filter(Boolean) : null;
    },
    hold: () => vetoFor(d, readHolds(d.stateRoot), pr) ?? (require('../land-graph/train/live.js') as typeof import('../land-graph/train/live.js')).carriedHere({ stateRoot: d.stateRoot, repo: repoCwd }, pr.number, pr.head),
    merged: async () => (await d.prNow(pr.number).catch(() => null))?.state === 'MERGED',
    merge() {
      // CUSTOMER-NAME-SCRUB: the squash message is the train's own (title · summary · cell · PR) — never the branch commit list
      const { trainSquashMessage } = require('../kit/customer-name-guard/squash-message.js') as typeof import('../kit/customer-name-guard/squash-message.js');
      const { readNames, scanForNames } = require('../kit/customer-name-guard/index.js') as typeof import('../kit/customer-name-guard/index.js');
      const names = readNames(join(landHome(d.stateRoot), 'customer-names.txt')) ?? [];
      const { withLandingTrailers } = require('../kit/land-attribution/index.js') as typeof import('../kit/land-attribution/index.js');
      const msg = trainSquashMessage(pr, names);
      const body = withLandingTrailers(msg.body, pr, 'direct', value => scanForNames({ title: value, added: [] }, names).length === 0);
      const out = ghRun(['pr', 'merge', String(pr.number), '--squash', '--match-head-commit', pr.head, '--subject', msg.subject, '--body', body], target);
      return { ok: out.ok, text: `${out.stdout.toString('utf8')}\n${out.stderr.toString('utf8')}` };
    },
  };
}

/** Synchronously re-decide one open PR whose head already matches, so gate-desk completions update `graph status` immediately. */
export function redecideLandPrSync(
  stateRoot: string,
  prNumber: number,
  head: string,
  trigger: string,
  nowMs = Date.now(),
): void {
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0 || !head) return;
  const pr = resolveLandPrNow(prNumber, { repo: landTarget(readConfig()), stateRoot, now: () => nowMs });
  if (!pr || pr.state !== 'OPEN' || pr.head !== head) return;
  redecideSinglePr(defaultLandDeps({ stateRoot }), pr, { trigger, now: new Date(nowMs) });
}

/** LAND-RECEIPT-REHOME: the re-gate port (GATE-DESK pregate-light) · cap = train-manager agent.yaml receipt_rehome_per_tick_max ·
 *  absent policy / unreadable desk → null (the head waits as before). */
export function liveReceiptRehome(stateRoot: string, stranded: (pr: number, head: string) => Stranded, repoRoot = join(import.meta.dir, '..', '..')): LandDeps['rehome'] {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(join(repoRoot, 'graphs', 'loop-agents', 'train-manager', 'agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> } | null;
    const max = doc?.policies?.receipt_rehome_per_tick_max;
    if (typeof max !== 'number' || !(max > 0)) return null;
    const gd = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
    const { rehomeDesk } = require('../land-graph/land-desk.js') as typeof import('../land-graph/land-desk.js');
    return rehomeDesk(gd.liveDeskStore(stateRoot), gd.loadJobKinds(), max, stranded);
  } catch { return null; }
}

/** One positive number from the train manager's policies (graphs/loop-agents/train-manager/agent.yaml) · absent / unreadable = null. */
export function trainManagerPolicyNumber(key: string, repoRoot = join(import.meta.dir, '..', '..')): number | null {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(join(repoRoot, 'graphs', 'loop-agents', 'train-manager', 'agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> } | null;
    const v = doc?.policies?.[key];
    return typeof v === 'number' && v > 0 ? v : null;
  } catch { return null; }
}

/** The train manager's tick budget (graphs/loop-agents/train-manager/agent.yaml policies.tick_budget_sec) ⊕ the GATE-DESK port. */
/** Read fresh each tick; the same fold, expiry and actor ranking as the policy ledger. */
export function readLandDecideOverrides(now = new Date(), ledgerPath?: string): { budgetSec?: number; mode?: 'inline' | 'fanout' } {
  const r = require('../resource-ledger/resource-ledger.js') as typeof import('../resource-ledger/resource-ledger.js');
  const d = require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js');
  const { OVERRIDE_RANK } = require('../resource-ledger/llm-policy-events.js') as typeof import('../resource-ledger/llm-policy-events.js');
  const path = ledgerPath ?? (process.env.RESOURCE_FACTS_LEDGER?.trim() || r.resourceLedgerPath());
  const events = r.readResourceLedgerShared(path).filter((e): e is import('../resource-ledger/llm-policy-events.js').LlmPolicyLedgerEvent => e.event === 'llm-override' || e.event === 'llm-state');
  const active = d.foldOverrides(events, d.latestState(events), now).active.filter(o => o.scope === 'land-decide');
  active.sort ( (a, b) => OVERRIDE_RANK[b.by] - OVERRIDE_RANK[a.by] || Date.parse(b.at) - Date.parse(a.at));
  const budget = active.find(o => o.action.startsWith('land-budget:'));
  const mode = active.find(o => o.action.startsWith('land-mode:'));
  return { ...(budget ? { budgetSec: Number(budget.action.slice('land-budget:'.length)) } : {}),
    ...(mode ? { mode: mode.action.slice('land-mode:'.length) as 'inline' | 'fanout' } : {}) };
}

export function liveLandDeskDeps(
  stateRoot: string,
  repoRoot = join(import.meta.dir, '..', '..'),
  opts: { includeFactsDesk?: boolean } = {},
): Pick<LandDeps, 'desk' | 'deskSubmitRetire' | 'tickBudgetSec' | 'decideBudgetSec' | 'decideMainIndependent' | 'decideReviewIndependent' | 'deskOutage' | 'finisherDesk' | 'factsDesk' | 'decidePolicy'> {
  const out: ReturnType<typeof liveLandDeskDeps> = { deskSubmitRetire: true };
  let pol: Record<string, unknown> = {};
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(join(repoRoot, 'graphs', 'loop-agents', 'train-manager', 'agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> } | null;
    pol = doc?.policies ?? {};
    const b = pol.tick_budget_sec;
    if (typeof b === 'number' && b > 0) out.tickBudgetSec = b;
    const db = pol.decide_budget_sec;
    if (typeof db === 'number' && db > 0) out.decideBudgetSec = db;
    // LAND-DECIDE-BUDGET-STARVE: verdict classes a main move never changes — not re-measured on a main move alone.
    const mi = pol.decide_main_independent;
    if (Array.isArray(mi)) out.decideMainIndependent = mi.filter((x): x is string => typeof x === 'string' && x.length > 0);
    // LAND-DECIDE-BUDGET-STARVATION: verdict classes a review / waiver never turns into a land — not re-measured on a review-only move.
    const ri = pol.decide_review_independent;
    if (Array.isArray(ri)) out.decideReviewIndependent = ri.filter((x): x is string => typeof x === 'string' && x.length > 0);
  } catch { /* no budget: the tick still never waits on a land */ }
  // Read the authoritative ledger on every tick, bypassing the LLM decision cache.
  let landingOverrides: ReturnType<typeof readLandDecideOverrides> = {};
  try { landingOverrides = readLandDecideOverrides(); } catch { /* unreadable ledger: retain YAML policy */ }
  if (landingOverrides.budgetSec !== undefined) out.decideBudgetSec = landingOverrides.budgetSec;
  const num = (k: string): number | null => (typeof pol[k] === 'number' && (pol[k] as number) > 0 ? pol[k] as number : null);
  // TRAIN-DESK-NO-FALLBACK (CEO 12-02 08:4x): a desk refusal never lands inside the tick — backoff ⊕ incident (op-phase RECOVERY).
  const base = num('desk_retry_backoff_base_ticks'); const max = num('desk_retry_backoff_max_ticks'); const after = num('desk_fail_incident_after');
  if (base !== null && max !== null && after !== null) {
    out.deskOutage = {
      backoffBaseTicks: base, backoffMaxTicks: max, incidentAfter: after,
      raise: (o) => {
        const op = require('../kit/op-phase/live.js') as typeof import('../kit/op-phase/live.js');
        return op.requestRecovery(stateRoot, { cause: o.cause, count: o.count, hands: [], owner: 'GUARDIAN', kinds: ['land-run'], prs: o.prs, by: 'TRAIN-MANAGER', why: o.why }, new Date()).line;
      },
      resolve: (cause, why) => (require('../kit/op-phase/live.js') as typeof import('../kit/op-phase/live.js')).resolveRecovery(stateRoot, cause, 'TRAIN-MANAGER', why, new Date()),
    };
  }
  const staleMin = num('desk_stale_min');
  try {
    const gd = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
    const { landDesk } = require('../land-graph/land-desk.js') as typeof import('../land-graph/land-desk.js');
    const lastDispatchMs = (): number | null => { try { return statSync(join(gd.deskRoot(stateRoot), 'last-dispatch.json')).mtimeMs; } catch { return null; } };
    const store = gd.liveDeskStore(stateRoot);
    const kinds = gd.loadJobKinds();
    out.desk = landDesk(store, kinds, Date.now, undefined, staleMin !== null ? { staleMin, lastDispatchMs } : undefined);
    out.finisherDesk = finisherDesk(store, kinds, Date.now, stateRoot, landTarget().root ?? repoRoot);
    if (opts.includeFactsDesk) {
      try {
        const { parseLandTrainPolicy } = require('../land-graph/train/plan.js') as typeof import('../land-graph/train/plan.js');
        const { factsDesk } = require('../land-graph/decide-fanout.js') as typeof import('../land-graph/decide-fanout.js');
        const basePolicy = parseLandTrainPolicy(readFileSync(join(repoRoot, 'graphs', 'policies', 'land-train.yaml'), 'utf8')).decide;
        const pol = basePolicy && landingOverrides.mode ? { ...basePolicy, mode: landingOverrides.mode } : basePolicy;
        if (pol) {
          out.decidePolicy = pol;
          if (pol.mode === 'fanout') out.factsDesk = factsDesk(store, kinds, { policy: pol });
        }
      } catch { /* unreadable decide policy → inline fallback */ }
    }
  } catch (e) {
    // the desk cannot be opened: the tick keeps its reservations and raises the outage — never an inline land
    const { downDesk } = require('../land-graph/land-desk.js') as typeof import('../land-graph/land-desk.js');
    out.desk = downDesk(e instanceof Error ? e.message : String(e));
    out.finisherDesk = { open() { throw e; }, submit() { throw e; }, collect() { throw e; } };
  }
  return out;
}

// ── PATCHID-1127 receipt reuse ─────────────────────────────────────────────────────────────────────────────────

const patchIds = new Map<string, string | null>();
export function resetLandResolveCaches(): void {
  queueDropReaders.clear(); writerRulesCache = null; liveReviewHolds.clear(); landIdentities.clear(); releaseLineItemsCache = null; receiptSecurityRepeat = null; patchIds.clear();
}
/** patch-id of the PR-own change: git diff $(git merge-base origin/main <head>) <head> | git patch-id --stable · null when unreadable. */
export function patchIdOf(repo: string, head: string, pr?: number, mainRef = 'origin/main'): string | null {
  const key = `${repo}\0${mainRef}\0${head}`;
  if (patchIds.has(key)) return patchIds.get(key)!;
  // SMART-MERGE ①: the one PR-own delta definition (src/kit/smart-merge/delta.ts prDelta).
  const g = gitAt(repo, { timeoutMs: 60_000 });
  if (g(['cat-file', '-e', `${head}^{commit}`], { env: { GIT_NO_LAZY_FETCH: noLazyFetchEnv().GIT_NO_LAZY_FETCH! } }).status !== 0 && pr) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
  const d = prDelta(g, head, mainRef);
  const id = 'error' in d ? null : d.patchId;
  patchIds.set(key, id);
  return id;
}

/** LAND10-FINISHER-WAIT: the memoized carry proof now lives with carryProof (src/kit/smart-merge/delta.ts · shared with the judge). */
export { carriesOwnDiff };

/** A GREEN receipt of an older head whose PR-own change is the same counts for `head`: same stable patch-id, or (`carry`) the
 *  own-diff proof — the receipt key is the PR's own change, the head is only recorded (대표 11-28 18:1x). */
export function reuseByPatchId(receipts: readonly Receipt[], head: string, pidOf: (sha: string) => string | null, carry?: (oldHead: string) => boolean): Receipt | null {
  const older = receipts.filter(r => r.head !== head);
  if (!older.length) return null;
  const cur = pidOf(head);
  const newest = [...older].reverse();
  if (cur) for (const r of newest) {
    const old = r.patchId ?? pidOf(r.head);
    if (old && old === cur) return { ...r, head, reusedFrom: r.head, reusedVia: 'patch-id' };
  }
  if (carry) for (const r of newest) if (carry(r.head)) return { ...r, head, reusedFrom: r.head, reusedVia: 'own-diff' };
  return null;
}

export function pickLandPregateReceipt(pr: number, head: string, repoCwd: string, stateRoot: string, greenDirs: string[], redDirs: string[]): Receipt | null {
  // Several hosts may hold a same-head receipt (…-minim5 · …-msb1): prefer one whose focused raw is still readable locally.
  const all = greenDirs.map(d => readLandGreenReceipt(d, pr, head)).filter((r): r is Receipt => !!r);
  const rs = all.filter(r => r.head === head && isSameHeadReceiptDir(r.dir, pr, head));
  // Same-head evidence retains its existing precedence. An older GREEN can also carry by identity.
  const reds = redReceipts(redDirs, head, pr);
  // LAND-SMART-RECEIPT-PATCHID: an older head's GREEN stands when the PR-own diff identity is equal (kit/receipt-identity).
  const id = landReceiptIdentity(stateRoot, repoCwd);
  // LAND-NO-SPIN (a): … and main since the receipt's base did not touch its focused / own files (land-no-spin.yaml pregate_carry).
  const ns = noSpinPolicyOrNull();
  const eligible = (receipt: Receipt): boolean => !!ns && (
    !ns.pregateCarry.invalidateOnBaseTouch ||
    pregateCarryTouched(gitAt(repoCwd, { timeoutMs: 60_000 }), receipt, head, 'origin/main', ns.carry.maxBaseDiffFiles,
      // SMART-RECEIPT-GAPS-PREGATE: a main-touched own / focused file whose bytes the new head kept is no touch (security-4 = still a touch).
      { enabled: ns.pregateCarry.sameContentIsNoTouch, isSecurity: (f) => security4PathHits([f]).length > 0 }) === null
  );
  // Resolve scope before local-raw preference, so a stale local GREEN cannot mask a remeasurement.
  const carry = (receipts: Receipt[], record = false) => reuseByIdentity(receipts, head,
    (old, rec) => id.carries(pr, 'pregate-green', old, head, rec), record ? id.carried : undefined, pr, eligible);
  const candidates = rs.length ? rs : [carry(all, true)].filter((r): r is Receipt => !!r);
  const { conflict, recovered } = focusedDisagreement(candidates, reds, red =>
    candidates.length ? carry(all.filter(g => g.host && g.host !== red.host && (!g.base || !red.base || g.base === red.base)))?.host : undefined);
  if (conflict) return conflict;
  const eligibleGreens = recovered.length ? recovered : candidates;
  const green = pickSameHeadReceipt(eligibleGreens, r => localFocusedRaw(r) !== null, r => readFocused(r));
  // LAND-RECEIPT-REHOME ②: a GREEN stranded on a down host loses to a newer readable same-head RED.
  const measured = (green ? preferReadableRed(green, reds, { readable: r => localFocusedRaw(r) !== null || readFocused(r) !== 'unreadable' || preexistingOnlyRule(r.focusedBaseline), at: receiptAt }) : null) ?? reds[0];
  if (measured && !measured.reusedFrom) return measured;
  const carriedRed = carriedContentRed(redDirs, pr, head, repoCwd);
  return carriedRed && (!measured || receiptAt(carriedRed) >= receiptAt(measured)) ? carriedRed : measured ?? null;
}

/** A carried RED is a refusal for this diff, never evidence that the current head passed. */
function carriedContentRed(dirs: readonly string[], pr: number, head: string, repo: string): Receipt | null {
  const older = dirs.map(dir => readReceipt(dir, { red: true, expectedPr: pr }))
    .filter((r): r is Receipt => !!r && r.head !== head && contentRed(r))
    .sort((a, b) => receiptAt(b) - receiptAt(a))
    .find(r => carriesOwnDiff(repo, r.head, head));
  return older ? { ...older, head, reusedFrom: older.head, reusedVia: 'own-diff' } : null;
}

/** LAND-SMART-RECEIPT-PATCHID: the newest older-head GREEN whose PR-own diff identity equals `head`'s (one kit for every
 *  receipt · `receipt.carried` row on use). Replaces the stable-patch-id ∨ carryProof pair of PATCHID-1127. */
export function reuseByIdentity(receipts: readonly Receipt[], head: string, carries: (oldHead: string, recorded?: RecordedPatchId) => IdentityMatch,
  onCarried?: (c: ReceiptCarried) => void, pr?: number, eligible?: (receipt: Receipt) => boolean): Receipt | null {
  const asked = new Map<string, IdentityMatch>();
  for (const r of [...receipts].reverse()) {
    // RECEIPT-IDENTITY-NO-MERGE-BASE: each receipt is judged on its OWN recorded patch-id when the old head cannot be measured
    // (a same-head receipt with a different record is judged separately). pregate records `git patch-id --stable`
    // (whitespace-blind) — the kit uses it only when the policy is whitespace-blind too.
    // Who records what (RECEIPT-WRITE-IDENTITY 12-11 · kit/receipt/write-identity): pregate.py (A161) records both `patchId` (--stable)
    // and `patchIdVerbatim` (whitespace counts) ⊕ `base`; the gate desk's pregate-light job records the one of the policy's mode
    // (`patchIdVerbatim` today) ⊕ `base` (before 12-11 it recorded neither — those older receipts never carry: no-spin needs `base`).
    // The kit takes the one of its mode.
    const key = `${r.head}\0${r.patchIdVerbatim ?? ''}\0${r.patchId ?? ''}`;
    if (r.head === head) continue;
    // LAND-DECIDE-READS-ONCE: the identity of a head is remembered across ticks; `eligible` reads what main changed since, by up to
    // nine git calls each time. So it is asked only about a receipt whose identity already stands.
    let m = asked.get(key);
    if (!m) {
      m = carries(r.head, r.patchIdVerbatim ? { patchId: r.patchIdVerbatim, whitespaceCounts: true } : undefined);
      if (!m.same && m.unmeasured && r.patchId) m = carries(r.head, { patchId: r.patchId, whitespaceCounts: false });
      asked.set(key, m);
    }
    if (!m.same || (eligible && !eligible(r))) continue;
    if (pr !== undefined) onCarried?.({ pr, kind: 'pregate-green', from_head: r.head, to_head: head, patch_id: m.patchId, via: m.via });
    return { ...r, head, reusedFrom: r.head, reusedVia: m.via === 'patch-id' || m.via === 'recorded-patch-id' ? 'patch-id' : 'own-diff' };
  }
  return null;
}

// ── LAND-CELL-LINK adapters ──────────────────────────────────────────────────────────────────────────────────

/** Cell of the release in play (`release.graph.version`) · attach = the `checklist evidence add` store call. Checklist read once per tick. */
export function cellLinkDeps(): Pick<LandDeps, 'cellLink' | 'attachCell' | 'cellSeats'> {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
  const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  const { matchCell } = require('../land-graph/cell-link.js') as typeof import('../land-graph/cell-link.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  let cache: { at: number; version: string; items: ReturnType<typeof listChecklist>['items'] } | null = null;
  const current = () => {
    const version = readBoardPointer();
    if (!version) return null;
    if (!cache || cache.version !== version || Date.now() - cache.at > 60_000) {
      try { cache = { at: Date.now(), version, items: listChecklist(version).items }; } catch { return null; }
    }
    return cache;
  };
  return {
    cellLink(pr) { const c = current(); return c && c.items.length ? matchCell(pr, c.items) : undefined; },
    // AUTHOR-RESOLVE: the refusal owner after the PR's own writer line / branch — the matched cell's writer, then its owner
    cellSeats(pr) {
      const c = current(); if (!c || !c.items.length) return null;
      const m = matchCell(pr, c.items); const item = m ? c.items.find(i => i.id === m.id) : undefined;
      return item ? { writer: item.writer?.seat ?? null, owner: item.owner ?? null } : null;
    },
    attachCell(cell, pr) {
      const c = current(); if (!c) return { ok: false, why: 'no current board (release/current-board.json · release.graph.version)' };
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const features = require('../release-loop/feature-store.js') as typeof import('../release-loop/feature-store.js');
      const snap = listChecklist(c.version);
      features.evidenceAdd(cell, c.version, `#${pr.number}`, 'land-graph', snap.released, snap.dev);
      cache = null;
      return { ok: true };
    },
  };
}

/** LAND-REPAIR-CELL-AUTO: the repair-cell policy · the current board's ids · `checklist add` (the same addItem door as
 *  `eln release checklist add` and the auto-cell sweep), recorded as land-graph. */
export function repairCellDeps(): Pick<LandDeps, 'repairCell'> {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
  const { listChecklist, addItem, setItemIfSnapshot } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  const { workingBoardVersion } = require('../release-loop/working-version.js') as typeof import('../release-loop/working-version.js');
  const { loadRepairCellPolicy, latestMustFix } = require('../land-graph/repair-cell.js') as typeof import('../land-graph/repair-cell.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  // ELAN-REPAIR-GOAL-CONTRACT-MISSING: the review ledger read once per pass (size ⊕ mtime cache) for the review classes' must-fix lines
  const reviewLedger = join(getElanousConfigDir(), 'stage-ledger', 'review.jsonl');
  let reviewText: { key: string; text: string } | null = null;
  return {
    repairCell: {
      wait: fileRefusalWaits(landHome(effectiveInstanceRoot())),
      policy: () => loadRepairCellPolicy(),
      mustFix: (pr, head) => {
        if (!existsSync(reviewLedger)) return null;
        const st = statSync(reviewLedger); const key = `${st.size}:${st.mtimeMs}`;
        if (reviewText?.key !== key) reviewText = { key, text: readFileSync(reviewLedger, 'utf8') };
        return latestMustFix(reviewText.text, pr, head);
      },
      redLine: (dir, step) => { const raw = redRaw(dir, step); return raw ? pickRedLine(raw) : null; },
      board() {
        const pointer = readBoardPointer();
        if (!pointer) return null;
        // Between the cut and the publication the open cells already stand on the next board while the pointer still names the old one:
        // on 12-31 91 repair cells were made a second time there.
        const version = workingBoardVersion(pointer);
        const items = new Map(listChecklist(version).items.map(i => [i.id, i]));
        return { version, ids: new Set(items.keys()), items };
      },
      promote(version, expected, body) {
        setItemIfSnapshot(version, expected.id, { body }, 'land-graph', expected);
      },
      settleSecurity(version, expected, contract, reason) {
        setItemIfSnapshot(version, expected.id, { contract, reason }, 'land-graph', expected);
      },
      add(version, input, o) {
        const prev = process.env.ELANOUS_TRACK;
        process.env.ELANOUS_TRACK = 'land-graph';
        // CONFLICT-REWORK-SKIP-VERDICT: `reuse` = the id is on another board → re-register it here (the old board keeps its row).
        try { addItem(version, { ...input, origin: input.origin ?? { by: 'generator', generator: 'land-repair', purpose: 'work' } }, o?.reuse ? { allowDuplicateId: true } : {}); } finally { if (prev === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prev; }
      },
    },
  };
}

/** POST-LAND-FAIL-OPENS-REPAIR: one pass over the lands of the last day (rate-limited by its policy) · null = the last pass is too recent. */
export function livePostLandRepairs(stateRoot: string, repoCwd: string, now = new Date(), over?: PostLandRepairPolicy, rulingsFile?: string): PostLandRepairState | null {
  const { appendEvidenceLine, listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  const { assignedVersions } = require('../release-loop/feature-store.js') as typeof import('../release-loop/feature-store.js');
  return runPostLandRepairs(stateRoot, policy => ({
    stateRoot, policy, main: gitMainLandReads(landedGitAt(repoCwd)), cells: repairCellDeps().repairCell!,
    review: (pr, head) => landedReview(stateRoot, pr, head, (n, h) => readTerraReview(join(stateRoot, 'review-results'), n, h, true)),
    failed: prs => failedReviews(stateRoot, prs), ruled: rulingReader(rulingsFile),
  }), now, over, policy => { noteLateWeakProofs({
    stateRoot,
    rulings: () => { try { return readFileSync(rulingsFile ?? rulingsPath(), 'utf8'); } catch { return null; } },
    boards: () => assignedVersions().map(version => ({ version, items: listChecklist(version).items })),
    note: (version, id, line) => appendEvidenceLine(version, id, line, 'land-graph'),
  }, now, { gapSec: policy.remeasureGapSec }); });
}

/** Fresh inventory and real Git/mail boundaries for the independent conflict route. */
export function conflictScanIo(stateRoot: string): import('../land-graph/conflict-route.js').ConflictScanIo {
  const cfg = readConfig(), target = landTarget(cfg), repo = target.root ?? process.cwd();
  const authors = (cfg.authors && typeof cfg.authors === 'object' ? cfg.authors : {}) as Record<string, string>;
  return {
    listPrs: async () => { const snapshot = readLandTickSnapshot(stateRoot, cfg, target); if (!snapshot.complete) throw Error('open PR inventory incomplete'); return snapshot.prs; },
    prNow: async n => resolveLandPrNow(n, { repo: target, stateRoot, authors }),
    git: (args, options) => { const result = gitWithInput(repo, args, options); return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; },
    post(to, body, key) {
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try {
        const message = store.postIdempotent(key, { from: 'land-graph', to, kind: 'info', body });
        if (!message.id) throw Error('owner notification was held');
      } finally { store.close(); }
    },
  };
}

/** Close an open main-branch repair cell after its merge commit reaches the active install. */
export function repairReconcileDeps(target: LandRepo, repoCwd: string, deps: {
  readPr?: (pr: number) => unknown;
  mainIndex?: ReturnType<typeof memoMainMergedIndex>;
  json?: typeof ghJson;
  installedSha?: () => string | null;
} = {}): Pick<LandDeps, 'repairReconcile'> {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
  const { listChecklist, setItem } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const { installedRepairCommit } = require('./rail-ledger-cli.js') as typeof import('./rail-ledger-cli.js');
  const { installJsonCommit } = require('../land-graph/rail-watch.js') as typeof import('../land-graph/rail-watch.js');
  const { defaultInstallRoot } = require('./self-update.js') as typeof import('./self-update.js');
  // LAND-GRAPH-GH-CALL-BUDGET: a repair PR squash-landed on the local origin/main answers from git (0 calls) · else one governed read.
  const mainIdx = deps.mainIndex ?? landMainIndex(repoCwd, effectiveInstanceRoot());
  const onMain = (pr: number) => { const m = mainIdx()?.merges.get(pr); return m ? { state: 'MERGED', baseRefName: 'main', mergeCommit: { oid: m.sha } } : null; };
  const readPr = deps.readPr ?? ((pr: number) => onMain(pr) ?? (deps.json ?? ghJson)(['pr', 'view', String(pr), '--json', 'state,baseRefName,mergeCommit'], target));
  const installedSha = deps.installedSha ?? (() => installJsonCommit(defaultInstallRoot()));
  return {
    repairReconcile: {
      board() {
        const version = readBoardPointer();
        return version ? { version, items: listChecklist(version).items } : null;
      },
      prStatus(pr) {
        const receipt = readPr(pr) as { state?: string; baseRefName?: string; mergeCommit?: { oid?: string } } | null;
        if (!receipt?.state || (receipt.state === 'MERGED' && !receipt.baseRefName)) return null;
        if (receipt.state === 'MERGED' && receipt.baseRefName === 'main' &&
            !installedRepairCommit(repoCwd, receipt.mergeCommit?.oid ?? '', installedSha())) return null;
        return { state: receipt.state };
      },
      markDone(version, id, evidence) {
        const prev = process.env.ELANOUS_TRACK;
        process.env.ELANOUS_TRACK = 'land-graph';
        try { setItem(version, id, { status: 'done', evidence }, 'land-graph'); }
        finally { if (prev === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prev; }
      },
    },
  };
}

// ── Finisher adapters (LAND-OWNS-RECEIPT) ─────────────────────────────────────────────────────────────────────

const git = (cwd: string, args: string[], timeout = 120_000, env?: NodeJS.ProcessEnv) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, ...(env ? { env } : {}) }); // Source: fetch/merge/push of one PR branch.
/** origin/main is where the remote has it now, and here. */
const broughtMain = (repo: string) => bring(repo, 'origin', ['+refs/heads/main:refs/remotes/origin/main'], 120_000)?.size === 1; // not-policy: a guard, as in `git`
const gitWithInput = (cwd: string, args: string[], options?: { input?: string; env?: NodeJS.ProcessEnv }) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 120_000, ...options });

/** true ⇔ merging the PR head into origin/main changes nothing (ancestor, or squash-landed content): the PR is superseded. */
export function supersededInMain(repo: string, pr: PrInfo, o: { prefetched?: boolean } = {}): boolean {
  // prefetched = this tick already fetched origin/main and the PR heads in one call (prefetchPrHeads) — read locally.
  if (!o.prefetched && !broughtMain(repo)) return false;
  if (git(repo, ['cat-file', '-e', `${pr.head}^{commit}`], 120_000, noLazyFetchEnv()).status !== 0) git(repo, ['fetch', '-q', 'origin', `pull/${pr.number}/head`]);
  const mt = mergeTree(args => git(repo, args), 'origin/main', pr.head, [], []);
  if (mt.status !== 0) return false; // conflict or error: not provably contained
  const tree = (mt.stdout ?? '').split('\n')[0]?.trim();
  const mainTree = (git(repo, ['rev-parse', 'origin/main^{tree}']).stdout ?? '').trim();
  return !!tree && tree === mainTree;
}

/** LOOP-TICK-ORPHANS (11-30): one `git fetch` per tick — origin/main ⊕ the heads not yet in the object store (`pull/<n>/head`,
 *  no ref written) — instead of one fetch per stale PR. true = the fetch succeeded (superseded then reads locally). */
export function prefetchPrHeads(repo: string, prs: readonly PrInfo[], run: (args: string[], env?: NodeJS.ProcessEnv) => { status: number | null } = (args, env) => git(repo, args, 120_000, env)): boolean {
  const missing = prs.filter(pr => run(['cat-file', '-e', `${pr.head}^{commit}`], noLazyFetchEnv()).status !== 0).map(pr => `pull/${pr.number}/head`);
  return run(['fetch', '-q', 'origin', 'main', ...missing]).status === 0;
}

/** SMART-MERGE lock dir (one smart-merge per PR across ticks and capsules). */
export const smartMergeLockDir = () => join(effectiveInstanceRoot(), 'land-graph', 'smart-merge-locks');
/** TRAIN-MANAGER-STACK-REBIND-LEVER: the land repo's two stack doors for the self-breach lever `land-stack-rebind`
 *  (kit/elan-organ/self-levers-train.ts) — rebuild a stacked PR's OWN commits onto main (smart-merge rebuild · parentHeads = the base
 *  PR's head · plain push, never forced) and set a PR's base branch (gh pr edit --base · the governed gh door). */
export function stackRebindDoors(stateRoot: string) {
  const target = landTarget();
  return {
    rebuild(m: { pr: number; head: string; branch: string; basePr: number; baseHead: string }, push: boolean): { result: string; parents?: readonly string[]; newHead?: string; why?: string } {
      if (!target.root || !existsSync(target.root)) return { result: 'error', why: 'land repo root unreadable' };
      const g = gitAt(target.root, { timeoutMs: 60_000 }); // Source: one fetch of a PR head.
      // The base PR's head on GitHub must still be the one the plan read (a later base commit would ride along as «own»): fail closed.
      const ref = `refs/op-stack-rebind/${m.basePr}`;
      if (g(['fetch', '-q', 'origin', `+pull/${m.basePr}/head:${ref}`]).status !== 0) return { result: 'error', why: `base #${m.basePr} head unreadable (fetch pull/${m.basePr}/head)` };
      const tip = g(['rev-parse', '--verify', `${ref}^{commit}`]).stdout.trim().toLowerCase();
      if (tip !== m.baseHead.toLowerCase()) return { result: 'error', why: `base #${m.basePr} head is ${tip.slice(0, 12) || '?'} — the plan read ${m.baseHead.slice(0, 12)}` };
      // #47532 r1 m1·m3: the guard runs INSIDE the smart-merge right before its push (dry and live alike · self-levers-train stackPushGuard).
      const beforePush = (require('../kit/elan-organ/self-levers-train.js') as typeof import('../kit/elan-organ/self-levers-train.js')).stackPushGuard(m, ref);
      const r = smartMergeRefreshSync({ repo: target.root, pr: m.pr, head: m.head, branch: m.branch, parentHeads: [m.baseHead], lockDir: smartMergeLockDir(), push, beforePush, caller: 'train-manager-stack-rebind' });
      if (r.result === 'rebuilt' || r.result === 'merged') return { result: r.result, newHead: r.newHead, ...(r.parents ? { parents: r.parents } : {}) };
      return { result: r.result, why: ('why' in r ? r.why : 'card' in r ? r.card : '').slice(0, 200) };
    },
    /** #47532 r1 m2: the base PR as GitHub has it (state · head branch · its own base · draft · title · labels) · null = unreadable. */
    baseMeta(n: number): { state: string; headRef: string; base: string; draft: boolean; title: string; labels: string[] } | null {
      try {
        const v = viewStackBase(n, target);
        if (typeof v.state !== 'string' || typeof v.headRefName !== 'string' || typeof v.baseRefName !== 'string') return null;
        return { state: v.state, headRef: v.headRefName, base: v.baseRefName, draft: !!v.isDraft, title: v.title ?? '', labels: (v.labels ?? []).map(l => l.name ?? '').filter(Boolean) };
      } catch { return null; }
    },
    setBase(pr: number, base: string): { ok: boolean; why?: string } {
      const out = ghRun(['pr', 'edit', String(pr), '--base', base], target);
      if (out.ok) invalidateOpenPrSnapshot(stateRoot, { slug: target.slug }, { changed: { pr, base } });
      return out.ok ? { ok: true } : { ok: false, why: out.stderr.toString('utf8').trim().slice(0, 160) };
    },
  };
}

/**
 * Bring a same-repo PR branch onto fresh main (src/kit/smart-merge/smart-refresh.ts): rebuild after a squash-landed parent ·
 * else merge main · rerere + structural ladder · revert guard · plain push (never force). In-tick = no LLM.
 */
export function refreshBranch(repo: string, pr: PrInfo, ctx?: { parentHeads?: readonly string[] }): { result: RefreshResult; newHead?: string; why?: string } {
  if (!pr.headRef || pr.crossRepo) return { result: 'error', why: 'no same-repo head branch' };
  const parentHeads = withDiscoveredParents(repo, pr.number, pr.head, ctx?.parentHeads ?? [], landTarget());
  const r = smartMergeRefreshSync({ repo, pr: pr.number, head: pr.head, branch: pr.headRef, ...(parentHeads.length ? { parentHeads } : {}), lockDir: smartMergeLockDir(), caller: 'land-graph-refresh' });
  return smartResultToRefresh(r);
}

export function smartResultToRefresh(r: SmartRefreshResult): { result: RefreshResult; newHead?: string; why?: string } {
  switch (r.result) {
    case 'merged': case 'rebuilt': return { result: r.result, newHead: r.newHead, ...(r.resolved.length ? { why: `resolved ${r.resolved.map(x => `${x.path}:${x.rule}`).join(', ').slice(0, 160)}` } : {}) };
    case 'up-to-date': return { result: 'up-to-date' };
    case 'conflict': return { result: 'conflict', why: r.card.slice(0, 1500) };
    case 'guard': return { result: 'guard', why: r.card.slice(0, 1500) };
    case 'needs-llm': return { result: 'needs-llm', why: r.files.slice(0, 5).join(', ') };
    default: return { result: r.result, why: r.why };
  }
}

/**
 * Given parents ∪ automatically discovered ones: the merged PRs (≠ this one) that contain the branch's own commits
 * (`gh api repos/<slug>/commits/<sha>/pulls`, newest own commit first · bounded). Fails open to the given list.
 */
export function withDiscoveredParents(repo: string, pr: number, head: string, given: readonly string[], target: LandRepo): string[] {
  const out = new Set(given.map(x => x.toLowerCase()));
  try {
    const g = gitAt(repo, { timeoutMs: 60_000 });
    if (g(['cat-file', '-e', `${head}^{commit}`], { env: { GIT_NO_LAZY_FETCH: noLazyFetchEnv().GIT_NO_LAZY_FETCH! } }).status !== 0) g(['fetch', '-q', 'origin', `pull/${pr}/head`]);
    if (!target.slug) return [...out];
    const lookup = (commit: string): string | null => {
      const v = ghJson(['api', `repos/${target.slug}/commits/${commit}/pulls`], { ...target, slug: null }) as Array<{ number?: number; merged_at?: string | null; head?: { sha?: string } }>;
      const hit = Array.isArray(v) ? v.find(x => x.number !== pr && !!x.merged_at && typeof x.head?.sha === 'string') : undefined;
      return hit?.head?.sha ?? null;
    };
    for (const h of discoverParents(g, head, 'origin/main', lookup, 20)) out.add(h);
  } catch { /* discovery is best effort */ }
  return [...out];
}

/** SMART-MERGE parents: recent squash-landed heads (one gh call per tick) · the merged head of a stacked PR's base branch. */
export function smartMergeDeps(target: LandRepo): NonNullable<LandDeps['smartMerge']> {
  return {
    mergedHeads() {
      const v = ghJson(['pr', 'list', '--state', 'merged', '--base', 'main', '--limit', '60', '--json', 'headRefOid'], target) as Array<{ headRefOid?: string }>;
      return Array.isArray(v) ? v.map(x => x.headRefOid ?? '').filter(h => /^[0-9a-f]{40}$/.test(h)) : [];
    },
    mergedBaseHead(pr) {
      const v = ghJson(['pr', 'list', '--head', pr.base, '--state', 'merged', '--json', 'headRefOid', '--limit', '1'], target) as Array<{ headRefOid?: string }>;
      const h = Array.isArray(v) ? v[0]?.headRefOid : undefined;
      return h && /^[0-9a-f]{40}$/.test(h) ? h : null;
    },
  };
}

/** REPAIR-THROUGHPUT ③ order: the PRs named by open P0 cells of every release whose cut is still ahead (the release checklist). */
export function rosterP0Prs(now: Date): Set<number> {
  const out = new Set<number>();
  try {
    const { releaseLedgerRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const fs = require('../release-loop/feature-store.js') as typeof import('../release-loop/feature-store.js');
    const ck = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
    const { checklistEvidencePrRefs } = require('./release-checklist-read-cli.js') as typeof import('./release-checklist-read-cli.js');
    const root = releaseLedgerRoot();
    for (const s of fs.readSchedules(root)) {
      if (!/^\d+\.\d+\.\d+$/.test(s.version) || !(Date.parse(s.cutAt) > now.getTime())) continue;
      for (const item of ck.listChecklist(s.version, root).items) {
        if (item.priority !== 'P0' || item.status === 'green' || item.status === 'done') continue;
        for (const ref of checklistEvidencePrRefs(item.evidence ?? '').prRefs) { const n = Number(ref); if (Number.isInteger(n) && n > 0) out.add(n); }
      }
    }
  } catch { /* the roster unreadable → no P0 order this tick */ }
  return out;
}
/**
 * LAND-REFUSAL-SELF-HEAL ②: the finisher's pregate cwd — a land-owned detached work tree of `repo` (no files checked out).
 * pregate pushes the head object from its cwd to mirror-push hosts (gcp4 …) and refuses outside a work tree
 * (PREGATE_REFUSED NOT_GIT_CWD); the shared checkout root is a git dir, not a work tree (12-04: 44/60 finisher pregates).
 * The work tree shares the object store, so a head fetched into `repo` is visible here. null = could not make one.
 */
export function pregateCwd(repo: string, stateRoot = effectiveInstanceRoot()): string | null {
  const dir = join(stateRoot, 'land-graph', 'pregate-cwd');
  const inside = (d: string) => spawnSync('git', ['-C', d, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', timeout: 30_000 }).stdout?.trim() === 'true';
  if (existsSync(dir) && inside(dir)) return dir;
  if (inside(repo)) return repo; // a plain clone is a work tree already
  const g = gitAt(repo, { timeoutMs: 60_000 });
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); // a leftover that is not a work tree (pruned · moved)
  g(['worktree', 'prune']);
  const r = g(['worktree', 'add', '--detach', '--no-checkout', '--force', dir, 'origin/main']);
  return r.status === 0 && inside(dir) ? dir : null;
}

/** Detached `pregate <PR> --light` (the RES launcher picks the least-loaded host) · log under the land-graph state dir. */
export function finisherDeps(target: LandRepo, repo: string, hosts: readonly string[] = defaultRetryHosts()): NonNullable<LandDeps['finisher']> {
  return {
    executionProof(job: FinishJob) {
      try {
        if (!job.log || readFileSync(`${job.log}.exit`, 'utf8').trim() !== '0') return null;
        let final: Record<string, unknown> | null = null;
        for (const line of readFileSync(job.log, 'utf8').split(/\r?\n/)) {
          if (!line.startsWith('{')) continue;
          try { const v: unknown = JSON.parse(line); if (v && typeof v === 'object' && !Array.isArray(v)) final = v as Record<string, unknown>; } catch { /* unrelated output */ }
        }
        if (!final || !['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'].includes(String(final.status)) || final.head !== job.head || typeof final.host !== 'string' || !/^[\w.-]{1,64}$/.test(final.host) || typeof final.receiptSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(final.receiptSha256)) return null;
        const dir = join(seatState(), 'RES', 'evidence', 'PREGATE-GREEN', `${job.pr}-${job.head.slice(0, 12)}-${final.host}`);
        const raw = readFileSync(join(dir, 'receipt.json'));
        if (createHash('sha256').update(raw).digest('hex') !== final.receiptSha256) return null;
        const summary = JSON.parse(readFileSync(join(dir, 'SUMMARY.json'), 'utf8')) as Record<string, unknown>;
        if (summary.receiptSha256 !== final.receiptSha256 || summary.status !== final.status) return null;
        const receipt = readReceipt(dir, { red: true, expectedPr: job.pr });
        if (!receipt || receipt.head !== job.head || receipt.host !== final.host || receipt.focusedExit !== 0) return null;
        const focusedRaw = localFocusedRaw(receipt);
        if (focusedRaw === null) return null;
        const focused = parseFocused(focusedRaw);
        if (focused === 'unreadable' || 'swept' in focused || focused.fail !== 0 || focused.pass <= 0) return null;
        return { exit: 0, receiptBound: true, baseline: !!receipt.focusedBaseline, tscTimeout: !!redVerdict(receipt)?.tscTimeout };
      } catch { return null; }
    },
    launchPregate(pr, opts) {
      const tool = join(seatState(), 'RES', 'tools', 'pregate');
      if (!existsSync(tool)) return { ok: false, why: `${tool} missing` };
      const dir = join(effectiveInstanceRoot(), 'land-graph', 'finisher'); mkdirSync(dir, { recursive: true });
      const log = join(dir, `${pr.number}-${pr.head.slice(0, 12)}.log`);
      // LAND-REFUSAL-SELF-HEAL ②: run from a work tree holding the head (pregate pushes it from cwd to mirror hosts).
      // No work tree could be made → the old cwd: a mirror-push host refuses NOT_GIT_CWD, settle relaunches it (bounded) and a
      // dead end past the bound is a LAND-REPAIR cell; a self / ssh host still gates from here.
      const cwd = pregateCwd(repo) ?? repo;
      if (spawnSync('git', ['-C', cwd, 'cat-file', '-e', `${pr.head}^{commit}`], { timeout: 30_000, env: noLazyFetchEnv() }).status !== 0) {
        spawnSync('git', ['-C', cwd, 'fetch', '-q', 'origin', `pull/${pr.number}/head`], { timeout: 120_000 }); // Source: one PR ref fetch
      }
      const heal = (() => { try { return loadRefusalHealPolicy(); } catch { return null; } })(); // unreadable → settle reads no refusal either
      if (heal) appendFileSync(log, `${heal.launchLine} ${new Date().toISOString()} pr=${pr.number} head=${pr.head.slice(0, 12)} cwd=${cwd}\n`);
      const fd = openSync(log, 'a');
      try {
        // PREGATE-RETRY: a tsc-timeout re-run goes to another host of the current ledger's eligible set,
        // never the one that timed out and never a host absent from that set. No eligible host → do not launch
        // and let pregate auto-pick; an empty or unreadable ledger is not a fallback.
        const host = opts?.avoidHost ? retryHost(opts.avoidHost, hosts) : '';
        if (opts?.avoidHost && !host) return { ok: false, why: 'no eligible retry host' };
        const args = [tool, String(pr.number), '--light', ...(host ? ['--host', host] : [])];
        const wrapper = 'status=$1; shift; sh "$@"; rc=$?; printf "%s\\n" "$rc" > "$status.tmp" && mv "$status.tmp" "$status"; exit "$rc"';
        const child = spawn('sh', ['-c', wrapper, 'pregate-wrapper', `${log}.exit`, ...args], { detached: true, stdio: ['ignore', fd, fd], cwd,
          env: { ...process.env, PATH: landToolPath(process.env.PATH), ...(target.slug ? { GH_REPO: target.slug } : {}) } });
        child.unref();
        return child.pid ? { ok: true, pid: child.pid, log } : { ok: false, why: 'spawn failed' };
      } catch (e) { return { ok: false, why: String(e).slice(0, 120) }; } finally { closeSync(fd); }
    },
    alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } },
    readLog(path) { try { return readFileSync(path, 'utf8'); } catch { return null; } },
    refresh: (pr, ctx) => refreshBranch(repo, pr, ctx),
    autofix(pr, red) {
      // LAND10-AUTOFIX-LANE: only the mechanical red the ratchets named · plain push (the same PR lock as smart-merge).
      if (!pr.headRef || pr.crossRepo) return { result: 'semantic', why: 'no same-repo head branch' };
      const r = autofixPr({ repo, pr: pr.number, head: pr.head, branch: pr.headRef, lockDir: smartMergeLockDir(),
        red: red.failed.map(s => ({ step: s.name, text: redRaw(red.dir, s.name) })),
        stillOpen: () => isPrStillOpenWithLsRemoteFallback({
          repo, pr: pr.number, branch: pr.headRef, head: pr.head, stateRoot: effectiveInstanceRoot(), caller: 'autofix:stillOpen',
          snapshotState: () => resolveLandPrNow(pr.number, { repo: target, stateRoot: effectiveInstanceRoot() })?.state ?? null,
        }) });
      if (r.result === 'fixed') return { result: 'fixed', newHead: r.newHead, why: r.applied.map(a => `${a.kind} ${a.file}:${a.line}`).join(', ').slice(0, 300) };
      return { result: r.result, why: r.why };
    },
    launchResolve(pr, ctx) {
      // SMART-MERGE (c): the LLM step runs in a detached capsule — `eln land smart-merge <pr> --llm` (same CLI entry).
      const dir = join(effectiveInstanceRoot(), 'land-graph', 'finisher'); mkdirSync(dir, { recursive: true });
      const log = join(dir, `${pr.number}-${pr.head.slice(0, 12)}-smart-merge.log`);
      const entry = process.argv[1] && /\.(m?[jt]s|mjs|cjs)$/.test(process.argv[1]) ? [process.argv[1]] : [];
      const args = [...entry, 'land', 'smart-merge', String(pr.number), '--head', pr.head, '--branch', pr.headRef ?? '', '--llm',
        ...(ctx?.parentHeads?.length ? ['--parent-heads', ctx.parentHeads.join(',')] : [])];
      const fd = openSync(log, 'a');
      try {
        const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', fd, fd], cwd: repo,
          env: { ...process.env, PATH: landToolPath(process.env.PATH), ...(target.slug ? { GH_REPO: target.slug } : {}) } });
        child.unref();
        return child.pid ? { ok: true, pid: child.pid, log } : { ok: false, why: 'spawn failed' };
      } catch (e) { return { ok: false, why: String(e).slice(0, 120) }; } finally { closeSync(fd); }
    },
  };
}

// ── Synthetic shadow injection ─────────────────────────────────────────────────────────────────────────────────

export const SYNTH_HEAD = (n: number) => `${String(n).padStart(4, '0')}${'5'.repeat(36)}`;
export function synthPrs(): { prs: PrInfo[]; receipts: Record<number, Receipt>; focused: Record<number, Focused>; older: Record<number, string>; security: Record<number, string[]> } {
  const base = { base: 'main', draft: false, state: 'OPEN' as const, author: 'SYNTH' };
  const prs: PrInfo[] = [
    { ...base, number: 990001, head: SYNTH_HEAD(1), title: 'synthetic: clean land', files: ['src/a.ts'] },
    { ...base, number: 990002, head: SYNTH_HEAD(2), title: 'synthetic: stale head', files: ['src/b.ts'] },
    { ...base, number: 990003, head: SYNTH_HEAD(3), title: 'synthetic: baseline-failing focused', files: ['src/c.ts'] },
    { ...base, number: 990004, head: SYNTH_HEAD(4), title: 'synthetic: doc-only', files: ['docs/x.md'] },
    { ...base, number: 990005, head: SYNTH_HEAD(5), title: 'synthetic: hot file', files: ['src/index.ts'] },
  ];
  const r = (n: number, focused: string[]): Receipt => ({ dir: `synthetic/${n}`, head: SYNTH_HEAD(n % 10), host: 'synthetic', focused, rawDir: '' });
  return {
    prs,
    receipts: { 990001: r(990001, ['src/a.test.ts']), 990003: r(990003, ['src/c.test.ts']), 990004: r(990004, []), 990005: r(990005, ['src/i.test.ts']) },
    focused: { 990001: { pass: 12, fail: 0 }, 990003: { pass: 40, fail: 3 }, 990005: { pass: 5, fail: 0 } },
    older: { 990002: 'f'.repeat(40) },
    security: {},
  };
}

// ── PR triage (PR-TRIAGE · graphs/triggers/pr-triage.yaml · owner loop:train-manager) ────────────────────────────────
// The IO of the kit's triageRows / applyTriage (src/kit/pr-aging): the shared open-PR snapshot (drafts included), the receipt
// folders read once, the land ledger and holds, the current board's cells. Observation = <stateRoot>/land-graph/pr-triage.json.

const triageFile = (stateRoot: string): string => join(landHome(stateRoot), 'pr-triage.json');
interface TriageFileBody { at: string; /** open PRs this run had no time for: the numbers leave them out · `short_in_a_row` = how many runs ended so, one after another */ unanswered?: number; short_in_a_row?: number; phase: 'count' | 'run'; kpi: TriageKpi; inventory?: PrInventory | null; duplicate_work_pairs?: number; duplicate_groups?: readonly unknown[]; jobs: Record<string, TriageJob>; check_room?: { value: number; at: string }; rows?: Awaited<ReturnType<typeof runTriageShards>>['ledger']; acts?: Awaited<ReturnType<typeof runTriageShards>>['ledger']; incidents?: { opened: readonly string[]; open: number } | null }
const watchPass = (root: string) => join(root, 'loop-agents/fed-auditor/catch/triage.json');
/** The triage count node (`eln land triage count`): the KPI ⊕ duplicate pairs ⊕ the PR inventory (PR-INVENTORY-KPI) over the open set,
 *  written to land-graph/pr-triage.json. `src` = where receipts / cells / review come from (absent = live · a sim world passes its own). */
export async function triageCountOnce(d: Pick<LandDeps, 'listPrs' | 'headTimes' | 'stateRoot' | 'basePrState' | 'now'> & Partial<Pick<LandDeps, 'receipt'>>, pol: PrTriagePolicy,
  src?: Parameters<typeof triageInputs>[1] & { board?: readonly ChecklistItem[] | null }): Promise<{ outcome: 'due' | 'idle'; kpi: TriageKpi; dup: ReturnType<typeof countDuplicateWorkPairs>; inventory: PrInventory | null }> {
  const now = d.now();
  const source = src ?? liveTriageSrc(d.stateRoot, true);
  const progress = (seen: number, total: number) => {
    const f = triageFile(d.stateRoot);
    let previous: Record<string, unknown> = {};
    try { previous = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>; } catch { /* first count */ }
    mkdirSync(landHome(d.stateRoot), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...previous, counting: { at: now.toISOString(), seen, total } }));
    renameSync(tmp, f);
  };
  const { prs, inputs, complete, unanswered, failedReads } = await triageInputs(d, source, undefined, progress);
  if (failedReads.length) {
    mkdirSync(landHome(d.stateRoot), { recursive: true });
    appendFileSync(join(landHome(d.stateRoot), 'pr-triage.jsonl'), failedReads.map(f => JSON.stringify({ at: now.toISOString(), phase: 'read', state: 'failed', ...f })).join('\n') + '\n');
  }
  const kpi = triageKpi(inputs, pol, now.getTime(), undefined, unanswered);
  const dup = countDuplicateWorkPairs(inputs, { keepLabels: pol.keepLabels, minFileOverlap: pol.duplicate.minFileOverlap });
  const inventory = triageInventory(inputs, now, d.stateRoot, complete);
  writeTriageFile(d.stateRoot, { at: now.toISOString(), phase: 'count', ...short(d.stateRoot, 'count', unanswered), kpi, inventory, duplicate_work_pairs: dup.pairs, duplicate_groups: dup.groups, jobs: readTriageJobs(d.stateRoot) });
  const eligible = repairEligibility(prs, source.board ?? null, pol);
  const repairDue = inventoryRepairs(inputs, inventory).some(p => eligible(p.pr, p.headRef));
  // Even a small backlog can contain a landed scene. Use the fleet's own retry and burst clock.
  const { prAgingPolicyPath } = await import('../kit/pr-aging/index.js');
  const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
  const cleanupDue = prs.some((p: TriageInfo) => !p.crossRepo && p.base === pol.readyBase &&
    fleet.agentAuthors.includes(p.authorLogin ?? p.author) &&
    fleet.agentBranchPrefixes.some(prefix => p.headRef?.toLowerCase().startsWith(prefix.toLowerCase()))) &&
    fleetSchedule(readFleetFile(d.stateRoot), prs.length, fleet, now).due.due;
  return { kpi, dup, inventory, outcome: unanswered || cleanupDue || existsSync(watchPass(d.stateRoot)) || kpi.breaches.length || dup.pairs > 0 || repairDue || parkedHeads(d.stateRoot, inputs).length ? 'due' : 'idle' };
}

function repairEligibility(prs: readonly PrInfo[], board: readonly ChecklistItem[] | null, policy: PrTriagePolicy) {
  if (!board) return () => false;
  const bases = new Set(prs.map(p => p.base));
  const local = new Set(prs.filter(p => !p.crossRepo && p.base === policy.readyBase).map(p => p.number));
  const active = new Set(board.filter(i => !policy.closeCellStatuses.includes(i.status)).map(i => i.id));
  return (pr: number, branch: string) => local.has(pr) && !bases.has(branch) && !active.has(`LAND-REPAIR-${pr}`);
}

// Review failures have their own authorized review-repair path. An unreadable review gate also blocks dispatch.
function inventoryRepairs(inputs: readonly TriagePr[], inventory: PrInventory | null) {
  const stale = new Set(inventory?.untouchedAfterFail);
  return inputs.filter((p): p is TriagePr & { headRef: string } =>
    stale.has(p.pr) && p.sameHeadRed === true && p.reviewFail === false && !p.green && !!p.headRef);
}

/** PR-INVENTORY-KPI: the «PR 재고» stage numbers over this run's open set (kit/pr-aging/inventory) · null = policy unreadable (unmeasured). */
function triageInventory(inputs: readonly TriagePr[], now: Date, stateRoot?: string, complete = true): PrInventory | null {
  const pol = livePrInventoryPolicy(), triage = livePrTriagePolicy();
  return pol ? prInventory(inputs, pol, now.getTime(), stateRoot && triage ? passedWaiting(stateRoot, inputs, triage, pol.passedWaitingHours, now.getTime()) : undefined, complete) : null;
}
/** The triage run node's body (`eln land triage run` after its seat check and lock): classify ⊕ act (triageFleetStep) ⊕ the KPI and
 *  the PR inventory minus what this run readied / closed → land-graph/pr-triage.json. `external` = the GitHub doors (live: triageEffects)
 *  · `devices` / `src` = a sim world's fleet devices and receipt / review sources (absent = live). */
export async function triageRunOnce(d: Pick<LandDeps, 'listPrs' | 'headTimes' | 'stateRoot' | 'basePrState'> & Partial<Pick<LandDeps, 'receipt'>>, pol: PrTriagePolicy, now: Date,
  options: Parameters<typeof triageFleetStep>[5], external: (prs: readonly PrInfo[]) => Parameters<typeof triageFleetStep>[6],
  devices?: Parameters<typeof triageFleetStep>[7], src?: Parameters<typeof triageInputs>[1],
  /** PR-STEWARD-ELAN: an optional steward tick over the same open set after the fleet step (its readies / closes count in the KPI) */
  steward?: (inputs: readonly TriagePr[], r: Awaited<ReturnType<typeof triageFleetStep>>, external: Parameters<typeof triageFleetStep>[6]) => ReturnType<typeof runStewardTick> | null) {
  const { prs, inputs, complete, unanswered, failedReads } = await triageInputs(d, src);
  if (failedReads.length) {
    mkdirSync(landHome(d.stateRoot), { recursive: true });
    appendFileSync(join(landHome(d.stateRoot), 'pr-triage.jsonl'), failedReads.map(f => JSON.stringify({ at: now.toISOString(), phase: 'read', state: 'failed', ...f })).join('\n') + '\n');
  }
  const ext = external(prs);
  const requested = options.enabled && existsSync(watchPass(d.stateRoot));
  const r = await triageFleetStep(d, prs, inputs, pol, now, { ...options, inventory: requested, force: options.force || requested, listComplete: complete }, ext, devices);
  let st: ReturnType<typeof runStewardTick> | null = null;
  if (steward) {
    try { st = steward(inputs, r, ext); }
    catch (err) {
      mkdirSync(landHome(d.stateRoot), { recursive: true });
      appendFileSync(join(landHome(d.stateRoot), 'pr-triage.jsonl'), JSON.stringify({ at: now.toISOString(), phase: 'steward', state: 'failed', why: String(err).slice(0, 160) }) + '\n');
    }
  }
  const stReady = (st?.acts ?? []).filter(a => a.act === 'ready' && a.ok).map(a => a.pr);
  const stClosed = (st?.acts ?? []).filter(a => a.act === 'close' && a.ok).map(a => a.pr);
  const kpi = triageKpi(inputs, pol, now.getTime(), { readied: [...r.acts.filter(a => a.state === 'readied').map(a => a.pr), ...stReady], closed: [...r.acts.filter(a => a.state === 'closed').map(a => a.pr), ...stClosed] }, unanswered);
  const inventory = triageRunInventory(inputs, [...r.acts, ...stClosed.map(pr => ({ pr, state: 'closed' }))], now, d.stateRoot, complete);
  // Only hand-backs that still have a same-head RED after the inventory window belong to PR-LEAD.
  const handBack = new Set(r.ledger.filter(row => row.cls === 'hand-back').map(row => row.pr));
  for (const p of inventoryRepairs(inputs, inventory)) {
    if (handBack.has(p.pr)) r.submitRepair(p.pr, p.head, p.headRef);
  }
  writeTriageFile(d.stateRoot, { at: now.toISOString(), phase: 'run', ...short(d.stateRoot, 'run', unanswered), kpi, inventory, jobs: r.jobs, ...(r.checkRoomRecord ? { check_room: r.checkRoomRecord } : {}), rows: r.ledger, acts: r.ledger, incidents: r.incidents });
  if (requested) rmSync(watchPass(d.stateRoot), { force: true });
  return { kpi, r, inventory, steward: st };
}

/** PR-INVENTORY-KPI: the run's inventory = the open set minus the PRs this run closed (the same «gone» rule as triageKpi's minus). */
export function triageRunInventory(inputs: readonly TriagePr[], acts: readonly { pr: number; state: string }[], now: Date, stateRoot?: string, complete = true): PrInventory | null {
  const closed = new Set(acts.filter(a => a.state === 'closed').map(a => a.pr));
  return triageInventory(inputs.filter(p => !closed.has(p.pr)), now, stateRoot, complete);
}
/** «nothing to do» and «not all read» are two things: the second is written down, and FED-AUDITOR (WATCH) hears it when it goes on. */
function short(stateRoot: string, phase: TriageFileBody['phase'], unanswered: number): Pick<TriageFileBody, 'unanswered' | 'short_in_a_row'> {
  if (!unanswered) return {};
  let last: Partial<TriageFileBody> = {};
  try { last = JSON.parse(readFileSync(triageFile(stateRoot), 'utf8')) as Partial<TriageFileBody>; } catch { /* the first run */ }
  // One graph run counts and then acts: both cut short is one run cut short.
  const same = phase === 'run' && last.phase === 'count';
  return { unanswered, short_in_a_row: Math.max(1, (last.short_in_a_row ?? 0) + (same ? 0 : 1)) };
}
function readTriageJobs(stateRoot: string): Record<string, TriageJob> {
  try { const j = JSON.parse(readFileSync(triageFile(stateRoot), 'utf8')) as Partial<TriageFileBody>; return j.jobs && typeof j.jobs === 'object' ? j.jobs : {}; } catch { return {}; }
}
function writeTriageFile(stateRoot: string, body: TriageFileBody): void {
  mkdirSync(landHome(stateRoot), { recursive: true });
  const f = triageFile(stateRoot); const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(body)); renameSync(tmp, f); // atomic: a reader never sees half a file
}

/** Receipt folders of one kind indexed by PR number (one readdir for the whole run · names `<PR>-<head12>-<host>`). */
function receiptIndex(seatRoot: string, kind: 'PREGATE-GREEN' | 'PREGATE-RED'): Map<number, string[]> {
  return indexPregateReceiptDirs(seatRoot, kind);
}
/** SUMMARY.json status of a same-head GREEN receipt whose receipt.json names this PR and head · null = none. */
export function greenStatusOf(dirs: readonly string[], pr: number, head: string): string | null {
  return readPregateGreenStatus(dirs, pr, head, defaultRetryHosts()[0] ?? '');
}
export function greenPassesOf(dirs: readonly string[], pr: number, head: string) {
  return readPregateGreenPasses(dirs, pr, head, defaultRetryHosts()[0] ?? '');
}
export type TriageCellOf = (pr: PrInfo) => { id: string; status: string } | null | undefined;
/** The PR's cell among these board items with its status · null = no cell · no items (no board / unreadable) = undefined: never closes. */
export function triageCellsFrom(items: readonly ChecklistItem[] | null): TriageCellOf {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { matchCell } = require('../land-graph/cell-link.js') as typeof import('../land-graph/cell-link.js');
  if (!items?.length) return () => undefined;
  return pr => { const m = matchCell(pr, items); if (!m) return null; const it = items.find(i => i.id === m.id); return it ? { id: it.id, status: it.status } : undefined; };
}
/** The current board's cells (release/current-board pointer → checklist). */
export function triageBoard(read?: () => readonly ChecklistItem[]): readonly ChecklistItem[] | null {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
  const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  try {
    if (read) return read();
    const v = readBoardPointer();
    return v ? listChecklist(v).items : null;
  } catch { return null; }
}

/** PREGATE-AUTO-READY-RESPECTS-REVIEW C9: the current head's open review must as the land admission reads it (the same live gate as
 *  the land graph · train · single lane: review index ⊕ waivers ⊕ PR-own diff carry) — no receipt is read (a must does not depend on
 *  it · no receipt-source fetch). An unreadable gate fails closed (the draft is not readied). null = no open must. */
export function liveTriageReviewMust(stateRoot: string): (p: PrInfo) => string | null {
  return liveTriageReview(stateRoot).must;
}
/** The live review reader of one triage run: `must` (C9 · above) ⊕ `fail` (PR-INVENTORY-KPI: the head's admission is a review FAIL ·
 *  an unreadable gate = null: unknown, the inventory reads unmeasured) — one gate, one admission per PR@head. */
export function liveTriageReview(stateRoot: string): { must: (p: PrInfo) => string | null; fail: (p: PrInfo) => boolean | null; rests: (p: PrInfo) => unknown } {
  let gate: LiveReviewHold | null = null;
  const seen = new Map<string, ReturnType<LiveReviewHold['admission']> | Error>();
  const live = () => gate ??= liveReviewHoldFor(stateRoot, getElanousConfigDir(), landTarget(readConfig()).root ?? process.cwd());
  const admit = (p: PrInfo) => {
    const k = `${p.number}@${p.head}`;
    if (!seen.has(k)) {
      try {
        const gate = live();
        seen.set(k, gate.admission({ number: p.number, head: p.head, title: p.title, labels: p.labels ?? [], files: p.files }, null, null));
      } catch (e) { seen.set(k, e instanceof Error ? e : new Error(String(e))); }
    }
    return seen.get(k)!;
  };
  return {
    must: p => { const a = admit(p); return a instanceof Error ? `review gate unreadable (${String(a).slice(0, 100)}) — fail closed` : openReviewMust(a); },
    fail: p => { const a = admit(p); return a instanceof Error ? null : !a.admit && a.cls === 'review-fail'; },
    // everything the admission reads but git and main: the review ledgers' fingerprint ⊕ the PR ⊕ the head's gate waiver ⊕ the security switch
    rests: p => [p.head, p.base, p.title, p.labels ?? [], p.files, live().fp(p),
      (require('../land-graph/security-review-policy.js') as typeof import('../land-graph/security-review-policy.js')).liveSecurityReviewState(new Date()).advisory,
      existsSync(join(getElanousConfigDir(), 'review-results', landGateWaiverFile(p.number, p.head)))],
  };
}

function liveTriageSrc(stateRoot: string, budgeted = false): { board: readonly ChecklistItem[] | null } & Parameters<typeof triageInputs>[1] {
  const review = liveTriageReview(stateRoot);
  const board = triageBoard();
  const pol = parseTriageAnswersPolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
  const answers = new TriageAnswers(join(landHome(stateRoot), 'pr-triage-answers.json'), { rules: rulesVersion(resolve(import.meta.dir, '..', '..'), pol.rules), now: Date.now(),
    maxAgeHours: pol.maxAgeHours, spent: askingBudget(budgeted ? pol.budgetMs : pol.runBudgetMs), acts: !budgeted });
  return { board, seatRoot: seatState(), cellOf: triageCellsFrom(board), ...keptReview(review, answers), answers }; // a `ready` still re-reads the live gate before it acts (triageEffects)
}

/** Every open PR (drafts included) as the triage reads it. Throws when the open set is unreadable (the run fails · retried).
 *  `src` = where receipts and cells come from (production: the seat-state receipts and the current board · a sim world: its own) ·
 *  `reviewMust` (C9) = the open review must of a draft that could be readied (same-head GREEN or a smart-merge signal) · absent = none. */
export async function triageInputs(d: Pick<LandDeps, 'listPrs' | 'headTimes' | 'stateRoot' | 'basePrState'> & Partial<Pick<LandDeps, 'receipt'>>,
  src: { seatRoot: string; cellOf: TriageCellOf; reviewMust?: (p: PrInfo) => string | null; reviewFail?: (p: PrInfo) => boolean | null; answers?: TriageAnswers } = liveTriageSrc(d.stateRoot),
  cachedReceipt?: (p: PrInfo) => Pick<TriagePr, 'green' | 'olderReceipt' | 'redSteps'> | undefined,
  progress?: (seen: number, total: number) => void): Promise<{ prs: PrInfo[]; inputs: TriagePr[]; complete: boolean; /** open PRs left out: no answer and no time */ unanswered: number; failedReads: Array<{ pr: number; head: string; why: string }> }> {
  const rawPrs = await d.listPrs('pr-triage');
  const complete = isPrListComplete(rawPrs);
  const prs = [...new Map(rawPrs.filter(p => p.state === 'OPEN').map(p => [p.number, p])).values()];
  const times = (() => { try { return d.headTimes ? d.headTimes(prs.map(p => p.head)) : new Map<string, number>(); } catch { return new Map<string, number>(); } })();
  const ledger = readLedger(d.stateRoot); const holds = readHolds(d.stateRoot);
  let greens: Map<number, string[]> | undefined;
  let reds: Map<number, string[]> | undefined;
  const cellOf = src.cellOf;
  const openByHeadRef = new Map<string, number>();
  for (const p of prs) if (p.headRef && !p.crossRepo) openByHeadRef.set(p.headRef, p.number);
  const baseCache = new Map<string, { baseState: 'open' | 'merged' | 'closed' | 'unknown'; basePr?: number }>();
  const resolveTriageBase = (p: PrInfo): { baseState?: 'open' | 'merged' | 'closed' | 'unknown'; basePr?: number } => {
    if (p.base === 'main') return {};
    const openParent = openByHeadRef.get(p.base);
    if (openParent !== undefined && openParent !== p.number) return { baseState: 'open', basePr: openParent };
    const cached = baseCache.get(p.base);
    if (cached) return cached;
    if (!d.basePrState) return {};
    let info = null;
    try { info = d.basePrState(p); } catch { info = null; }
    const out: { baseState: 'open' | 'merged' | 'closed' | 'unknown'; basePr?: number } = info?.state === 'OPEN'
      ? { baseState: 'open', basePr: info.number }
      : info?.state === 'MERGED'
        ? { baseState: 'merged', ...(info.number !== undefined ? { basePr: info.number } : {}) }
        : info?.state === 'CLOSED'
          ? { baseState: 'closed', basePr: info.number }
          : { baseState: 'unknown' };
    baseCache.set(p.base, out);
    return out;
  };
  const readReceipts = (p: PrInfo) => {
    greens ??= receiptIndex(src.seatRoot, 'PREGATE-GREEN');
    reds ??= receiptIndex(src.seatRoot, 'PREGATE-RED');
    const g = greens.get(p.number) ?? [];
    const sameHeadReds = redReceipts(reds.get(p.number) ?? [], p.head, p.number);
    const older = !sameHeadReds.length && reds.has(p.number);
    const carried = (): { reusedFrom?: string; red?: Receipt['red'] } | null => { const r = d.receipt?.(p.number, p.head); return r?.reusedFrom && r.red ? { reusedFrom: r.reusedFrom, red: r.red } : null; };
    const carriedRed = !older ? null : !src.answers ? carried()
      : src.answers.of(p.number, 'carried-red', [p.head, receiptEvidence([...g, ...reds.get(p.number)!])], carried);
    const passes = greenPassesOf(g, p.number, p.head);
    const green = passes[0]?.status ?? null;
    const used = carriedRed ? [carriedRed] : sameHeadReds;
    const redSteps = [...new Set(used.flatMap(r => (r.red?.failed ?? []).map(f => f.name)))];
    // PR-INVENTORY-KPI: only a RED taken on THIS head counts (a RED carried from an older head is not «no commit since») ·
    // its newest receipt time (receipt.json mtime) · none readable = null (unknown)
    const redTimes = sameHeadReds.flatMap(r => { const m = (r as Receipt & { mtimeMs?: number }).mtimeMs; return typeof m === 'number' && Number.isFinite(m) ? [m] : []; });
    const passed = passes.flatMap(x => (typeof x.mtimeMs === 'number' && Number.isFinite(x.mtimeMs) ? [x.mtimeMs] : []));
    return { green, greenAt: passed.length ? Math.min(...passed) : null, redSteps, sameHeadRed: sameHeadReds.length > 0, redAt: redTimes.length ? Math.max(...redTimes) : null, olderReceipt: g.some(x => !x.split('/').pop()!.startsWith(`${p.number}-${p.head.slice(0, 12)}-`)) };
  };
  const readOne = (p: PrInfo): TriagePr => {
    const baseInfo = resolveTriageBase(p);
    const rec: Pick<TriagePr, 'green' | 'greenAt' | 'olderReceipt' | 'redSteps' | 'redAt' | 'sameHeadRed'> = cachedReceipt?.(p) ?? readReceipts(p);
    const { green, olderReceipt, redSteps } = rec;
    const createdAt = p.createdAt ? Date.parse(p.createdAt) : Number.NaN;
    const landRefusals = ledger.filter(r => r.pr === p.number && r.head === p.head && r.event === 'refused' && r.cls && !r.synthetic).map(r => r.cls!);
    // A review hold also vetoes stale and absorbed closes, including non-drafts.
    const reviewMust = src.reviewMust?.(p);
    return {
      pr: p.number, head: p.head, base: p.base, draft: p.draft, title: p.title, labels: p.labels ?? [],
      ...(p.body !== undefined ? { body: p.body } : {}),
      ...(p.headRef ? { headRef: p.headRef } : {}),
      ...(p.files?.length ? { files: p.files } : {}),
      // LAND-TRAIN-HOLD-REVIEW-REQUIRED: a land hold (holds.json · `eln land hold`) is the ledger form of a held draft — the triage
      // keeps it (never readied), like the hold labels / title markers of land-review-hold.yaml (pr-aging.yaml keep_*).
      updatedAt: p.updatedAt, headAt: headAtOf(times.get(p.head), p.updatedAt), held: !!holds[String(p.number)],
      green, greenAt: rec.greenAt ?? null, conflicting: p.headMove === 'CONFLICTING',
      olderReceipt,
      redSteps,
      landRefusals,
      cell: cellOf(p),
      ...(reviewMust ? { reviewMust } : {}),
      ...(Number.isFinite(createdAt) ? { createdAt } : {}),
      ...(rec.redAt !== undefined ? { redAt: rec.redAt } : {}),
      ...(rec.sameHeadRed !== undefined ? { sameHeadRed: rec.sameHeadRed } : {}),
      ...(src.reviewFail ? { reviewFail: src.reviewFail(p) } : {}),
      ...baseInfo,
    };
  };
  const failedReads: Array<{ pr: number; head: string; why: string }> = [];
  const read = readInTurn<PrInfo, TriagePr>(prs, src.answers, readOne, (p, e) => {
    failedReads.push({ pr: p.number, head: p.head, why: String(e).slice(0, 160) });
    src.answers?.markUnread(p.number);
  }, progress);
  const inputs = prs.flatMap(p => read.get(p.number) ?? []), unanswered = prs.length - inputs.length;
  src.answers?.save(!unanswered);
  return { prs, inputs, complete: complete && !unanswered, unanswered, failedReads };
}

/** The live effects of one triage run: gh ready / close through the governed door · pregate --light · cases in kit/incident. */
type TriageExternal = Omit<TriageEffects, 'launchPregate'>;
type TriageInfo = PrInfo & { authorLogin?: string };
export function triageEffects(d: LandDeps, prs: readonly TriageInfo[], now: Date): TriageExternal {
  const target = landTarget(readConfig());
  const byNo = new Map(prs.map(p => [p.number, p] as const));
  const pr = (n: number) => { const p = byNo.get(n); if (!p) throw new Error(`#${n} not in the open set`); return p; };
  return {
    ready(n) {
      // PR-STEWARD-ELAN review r2: re-read the PR right before readying — a new head, a changed title/body (hold marker), a land hold
      // or a review must that appeared after the plan → no ready (the next run re-plans on the new facts)
      const info = pr(n);
      if (security4PathHits(info.files ?? []).length || (info.labels ?? []).some(l => /security|sec-?4/i.test(l)))
        return { ok: false, why: 'Sensitive PR requires director review' };
      const current = viewBeforeClose(n, target);
      if (current.state !== 'OPEN' || current.headRefOid !== info.head || current.title !== info.title || (current.body ?? '') !== (info.body ?? '') ||
          current.baseRefName !== info.base || !current.labels || current.labels.some(l => !info.labels?.includes(l.name)))
        return { ok: false, why: 'PR changed since triage' };
      if (readHolds(d.stateRoot)[String(n)]) return { ok: false, why: 'Land hold' };
      // a pregate RED taken on this very head after its newest same-head GREEN (receipt dirs `<PR>-<head12>-<host>`) → no ready ·
      // a RED followed by a GREEN on the same head is a fixed flake, not a veto
      const sameHead = (kind: 'PREGATE-RED' | 'PREGATE-GREEN'): number => Math.max(0, ...(receiptIndex(seatState(), kind).get(n) ?? [])
        .filter(dir => basename(dir).startsWith(`${n}-${info.head.slice(0, 12)}`)).map(dir => { try { return statSync(dir).mtimeMs; } catch { return 0; } }));
      const redAt = sameHead('PREGATE-RED');
      if (redAt > 0 && redAt > sameHead('PREGATE-GREEN')) return { ok: false, why: 'Same-head pregate RED after its GREEN' };
      const must = (() => { try { return liveTriageReview(d.stateRoot).must(info); } catch { return 'review admission unreadable'; } })();
      if (must) return { ok: false, why: `Open review must — ${String(must).slice(0, 120)}` };
      if (saysTypesNotChecked(current.body) && !typesAnswered(seatState(), n, info.head)) return { ok: false, why: 'Its own check has not answered the types' };
      const out = ghRun(['pr', 'ready', String(n)], target);
      if (!out.ok) return { ok: false, why: out.stderr.toString('utf8').trim().slice(0, 160) };
      invalidateOpenPrSnapshot(d.stateRoot, { slug: target.slug }, { changed: { pr: n, draft: false } });
      return { ok: true };
    },
    close(n, comment) {
      const info = pr(n);
      const current = viewBeforeClose(n, target);
      if (current.state !== 'OPEN' || current.headRefOid !== info.head || current.baseRefName !== 'main' ||
          current.headRefName !== info.headRef || current.isCrossRepository || current.author?.login !== info.authorLogin ||
          current.title !== info.title || (current.body ?? '') !== (info.body ?? '') || !current.labels ||
          current.labels.some(l => !info.labels?.includes(l.name)))
        return { ok: false, why: 'PR changed since triage' };
      const children = ghJson(['api', `${repoPath(target)}/pulls?state=open&per_page=1&base=${encodeURIComponent(current.headRefName!)}`], target, 'pr-triage');
      if (!Array.isArray(children) || children.length) return { ok: false, why: 'Stack parent or unreadable stack' };
      const status = greenStatusOf(receiptIndex(seatState(), 'PREGATE-GREEN').get(n) ?? [], n, info.head);
      if (status || readHolds(d.stateRoot)[String(n)] || d.terra?.(n, info.head)?.securityFindings.length)
        return { ok: false, why: 'New receipt, hold or security finding' };
      // PR-STEWARD-ELAN review r1: a review must that appeared on this head after the plan vetoes the close (unreadable = veto)
      const must = (() => { try { return liveTriageReview(d.stateRoot).must(info); } catch { return 'review admission unreadable'; } })();
      if (must) return { ok: false, why: `Open review must — ${String(must).slice(0, 120)}` };
      if (!d.closePr) return { ok: false, why: 'no close door' };
      return d.closePr(pr(n), comment);
    },
    notifySuperseded(row) {
      const policy = d.incident;
      if (!policy) return { ok: false, why: 'supersession notice routing policy unavailable' };
      const info = pr(row.pr);
      const author = resolveOwner(info, policy, d.cellSeats?.(info)).seat;
      const body = `[train-manager · PR triage] Closing PR #${row.pr}: ${row.why}.`;
      const correlationId = `pr-triage-superseded:${row.pr}:${row.head}:${row.dupOf}`;
      for (const recipient of new Set([author, policy.elnOp])) {
        d.post(recipient, body, { kind: 'event', correlationId });
      }
      return { ok: true };
    },
    alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } },
    incidents(rows) {
      const p = d.incident;
      if (!p) return null;
      const refusals = rows.map(r => {
        const info = pr(r.pr); const cls = r.incident ?? 'merge-conflict'; const owner = resolveOwner(info, p, (() => { try { return d.cellSeats?.(info) ?? null; } catch { return null; } })());
        const fix = p.fix[cls] ? fillFix(p.fix[cls]!, r.pr, r.head, r.why) : fixFor(cls as RefusalClass, info, r.why).fix;
        return { pr: r.pr, head: r.head, cls, title: info.title, fix, owner, coordinator: coordinatorOf(owner.seat, p) };
      });
      const t = reconcileIncidents({ stateRoot: d.stateRoot, policy: p, now, refusals, domain: TRIAGE_DOMAIN,
        openPrs: new Map(prs.map(x => [x.number, x.head] as const)), stillBlocked: new Set(rows.map(r => r.pr)),
        post: (to, body, o) => d.post(to, body, { ...o, kind: o.kind ?? 'event' }) });
      return { opened: t.opened, open: t.open };
    },
  };
}

// Gather global git evidence before any action. BRD also reads the same-head in-main rows.
const fleetFile = (stateRoot: string): string => join(landHome(stateRoot), 'pr-triage-fleet.json');
interface FleetFileBody { at?: string; failedAt?: string; closeFailures?: Record<string, string>; due: string; facts?: { host: string; status: string; n: number }; rows?: FleetRow[]; acts?: ReturnType<typeof applyFleet>['acts']; book: FleetBook }
function readFleetFile(stateRoot: string): Partial<FleetFileBody> {
  if (!existsSync(fleetFile(stateRoot))) return {};
  // An unreadable job book cannot safely be treated as zero running judges.
  return JSON.parse(readFileSync(fleetFile(stateRoot), 'utf8')) as Partial<FleetFileBody>;
}
function fleetSchedule(prev: Partial<FleetFileBody>, open: number, pol: ReturnType<typeof parseFleetTriagePolicy>, now: Date) {
  // Legacy snapshots put the failed attempt in at. Migrate even when collection is skipped.
  const legacyFailure = prev.facts && prev.facts.status !== 'ok' && !prev.failedAt;
  const lastSuccess = legacyFailure ? undefined : prev.at;
  const lastFailure = legacyFailure ? prev.at || now.toISOString() : prev.failedAt;
  const closeDue = Object.values(prev.closeFailures ?? {}).some(at => now.getTime() - Date.parse(at) >= pol.retryMinutes * 60_000);
  const due = lastFailure
    ? { due: now.getTime() - Date.parse(lastFailure) >= pol.retryMinutes * 60_000, why: 'Retry failed fleet facts' }
    : closeDue ? { due: true, why: 'Retry failed PR close' }
    : fleetDue(lastSuccess ? Date.parse(lastSuccess) : null, open, pol, now.getTime());
  return { legacyFailure, lastSuccess, lastFailure, due };
}

export async function triageFleetStep(d: Pick<LandDeps, 'stateRoot'>, prs: readonly TriageInfo[], inputs: readonly TriagePr[],
  policy: PrTriagePolicy, now: Date, options: { force: boolean; enabled: boolean; started: number; inventory?: boolean; build?: string; listComplete?: boolean }, external: TriageExternal,
  devices?: {
    leadBoard?: ReturnType<typeof leadBoard>;
    jobPorts?: import('../kit/pr-triage/node.js').JobPorts;
    judge?: Pick<FleetEffects, 'dispatch' | 'readOut'>;
    facts?: ReturnType<typeof parseFleetFacts>;
    route?: (command: string) => { status: string; exitCode: number | null; host: string; stdout: string };
    board: readonly ChecklistItem[] | null; queue: string; decide: import('../graph-runner/decision-node.js').DecisionLlmInvoker;
  }) {
  const { prAgingPolicyPath } = require('../kit/pr-aging/index.js') as typeof import('../kit/pr-aging/index.js');
  const pol = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
  const { greenStatuses, closeCellStatuses } = policy;
  const prev = readFleetFile(d.stateRoot);
  const { legacyFailure, lastSuccess, lastFailure, due } = fleetSchedule(prev, prs.length, pol, now);
  const { force, enabled, started } = options;
  const expired = () => Date.now() - started >= pol.runBudgetMs;
  let facts = (devices?.route ? undefined : devices?.facts) ?? new Map<number, import('../kit/pr-aging/fleet-triage.js').FleetFacts>();
  let factsInfo: FleetFileBody['facts'];
  const openHeads = new Set(prs.map(p => `${p.number}@${p.head}`));
  const closeFailures = Object.fromEntries(Object.entries(prev.closeFailures ?? {}).filter(([key]) => openHeads.has(key)));
  const pendingJudge = Object.values(prev.book?.jobs ?? {}).some(job => job.prs.some(p => !closeFailures[`${p.pr}@${p.head}`]));
  if ((!devices || devices.route) && enabled && !expired() && (force || due.due || (!lastFailure && pendingJudge))) {
    const { execOnRoutedHost } = require('../kit/host-exec/index.js') as typeof import('../kit/host-exec/index.js');
    try {
      const command = fleetFactsCommand(loadReadinessPolicy().repoPaths, prs.map(p => p.number), pol.mainPatchIdDays,
        new Map(inputs.map(p => [p.pr, cleanupCell(p) ?? ''])));
      const factsTimeoutMs = Math.max(1, Math.min(pol.factsTimeoutMs, pol.runBudgetMs - (Date.now() - started)));
      const r = devices?.route ? devices.route(command) : execOnRoutedHost({ purpose: pol.routePurpose as Parameters<typeof execOnRoutedHost>[0]['purpose'], command, timeoutMs: factsTimeoutMs, maxOutputBytes: 4_000_000 });
      const status = r.status === 'ok' && r.exitCode !== 0 ? 'command-failed' : r.status;
      if (status === 'ok') facts = parseFleetFacts(r.stdout);
      factsInfo = { host: r.host, status, n: facts.size };
    } catch {
      factsInfo = { host: '', status: 'facts-read-error', n: 0 };
    }
  }
  const stamp = now.toISOString();
  const success = factsInfo ? factsInfo.status === 'ok' : !!devices?.facts && !devices.route;
  const failedAt = success ? undefined : factsInfo ? stamp : lastFailure;
  const board = devices ? devices.board : triageBoard();
  const eligible = repairEligibility(prs, board, policy);
  const boardBy = new Map((board ?? []).map(i => [i.id, i] as const));
  const queue = devices?.queue ?? landTrainQueuePath(d.stateRoot);
  // A new installation may have no queue yet. Other read failures must never look empty.
  const queued = new Set(parseQueue(existsSync(queue) ? readFileSync(queue, 'utf8') : '').map(q => q.pr));
  const lastEv = new Map<number, { event: string; at: string }>();
  for (const x of readLedger(d.stateRoot)) if (x.event === 'landing' || x.event === 'landed' || x.event === 'refused') lastEv.set(x.pr, { event: x.event, at: x.at });
  const riding = (n: number) => { const e = lastEv.get(n); return !!e && e.event === 'landing' && now.getTime() - Date.parse(e.at) < pol.ridingTrainHours * 3_600_000; };
  const bases = new Set(prs.map(p => p.base));
  const infoOf = new Map(prs.map(p => [p.number, p] as const));
  const inputByNo = new Map(inputs.map(p => [p.pr, p] as const));
  const { liveWriter } = await import('../kit/work-pull/index.js');
  const { livePullPolicy } = await import('../kit/work-pull/policy.js');
  const pull = livePullPolicy().policy;
  const money = loadJudgingSignPolicy().samePrFix.money.map(r => new RegExp(r, 'u'));
  const { personOnly: isPersons } = await import('../kit/pr-aging/person-only.js'), personOnly = (p: TriagePr) => isPersons(p, { words: pol.personWords, money });
  const fleetPrs: FleetPr[] = inputs.map(p => {
    const info = infoOf.get(p.pr);
    const idle = p.headAt ? Math.max(0, (now.getTime() - p.headAt.at) / 3_600_000) : null;
    const it = p.cell ? boardBy.get(p.cell.id) : undefined;
    const upd = (it as { updatedAt?: string } | undefined)?.updatedAt;
    const lr = boardBy.get(`LAND-REPAIR-${p.pr}`);
    return {
      pr: p.pr, head: p.head, base: p.base, headRef: p.headRef ?? info?.headRef ?? '', author: info?.authorLogin ?? (devices ? info?.author : undefined) ?? '', title: p.title, draft: p.draft, labels: p.labels,
      reviewed: existsSync(join(getElanousConfigDir(), 'review-results', `pr-${p.pr}-${p.head.slice(0, 12)}.json`)),
      personOnly: personOnly(p),
      crossRepo: info?.crossRepo, leasedBy: it ? liveWriter(it, { nowMs: now.getTime() }, pull) : undefined,
      idleHours: idle, green: p.green !== null && greenStatuses.includes(p.green), triageCls: p.held || p.labels.some(l => policy.keepLabels.includes(l)) ||
        policy.keepTitleMarkers.some(m => p.title.toLowerCase().includes(m)) || readyHoldOf(p, policy) ||
        p.landRefusals.some(c => ['security-finding', 'review-fail', 'review-required'].includes(c)) ||
        p.labels.some(l => /security|sec-?4/i.test(l)) || security4PathHits(p.files ?? []).length || p.redSteps.length || personOnly(p) ? 'keep' : 'wait',
      cell: p.cell ? { id: p.cell.id, status: p.cell.status, movedHours: upd ? (now.getTime() - Date.parse(upd)) / 3_600_000 : null } : p.cell,
      queued: queued.has(p.pr), ridingTrain: riding(p.pr), stackParent: !!p.headRef && bases.has(p.headRef),
      landRepairOpen: !!lr && !closeCellStatuses.includes(lr.status),
    };
  });
  const cleanup = new Map<number, Cleanup>();
  if (enabled && success) {
    const hours = opsNumber('pr-aging.yaml#triage.cleanup_stale_hours', d.stateRoot);
    inputs.forEach((p, i) => {
      const plan = cleanupOf(p, fleetPrs[i]!, facts.get(p.pr), policy, pol, now.getTime(), hours);
      if (plan) cleanup.set(p.pr, plan);
    });
  }
  const fleetByNo = new Map(fleetPrs.map(p => [p.pr, p]));
  const home = landHome(d.stateRoot);
  const gd = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
  const { submit } = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
  const store = gd.liveDeskStore(d.stateRoot);
  const kinds = gd.loadJobKinds();
  const drops = queueDropReader(queueDropFile(queue), { stateRoot: d.stateRoot });
  let closedOne = false;
  const closedNow = new Set<number>();
  const effects: TriageEffects = {
    ...external,
    ready(n) {
      const info = infoOf.get(n)!;
      const input = inputByNo.get(n);
      if (security4PathHits(info.files ?? []).length || (info.labels ?? []).some(l => /security|sec-?4/i.test(l)) ||
          input?.landRefusals.includes('security-finding') || input?.redSteps.some(step => /security/i.test(step)))
        return { ok: false, why: 'Sensitive PR requires director review' };
      if (droppedHeadOf(drops(), n, info.head)) return { ok: false, why: 'Head dropped from queue' };
      if (info.draft) {
        const ready = external.ready(n);
        if (!ready.ok) return ready;
      }
      const q = enqueueCanonical(queue, { pr: n, note: `pr-triage head=${info.head.slice(0, 12)}` });
      return { ok: q.ok, why: q.reason };
    },
    close(n, comment) {
      const p = fleetByNo.get(n);
      if (failedAt) return { ok: false, why: 'Fleet facts unavailable' };
      const fact = facts.get(n);
      const landed = !!p && fact?.head === p.head && factInMain(fact);
      const twin = p && fleetPrs.find(x => x.pr !== n && x.head === p.head && x.base === p.base && !closedNow.has(x.pr));
      if (!p || (!landed && !twin && cleanup.get(n)?.action !== 'close' && p.cell?.status !== 'green'))
        return { ok: false, why: 'No green cell or landed evidence for closure' };
      const checked = cleanup.get(n)?.action === 'close' ? { ...p, triageCls: 'wait' as const } : p;
      if (!checked || expired() || fleetProtections(checked, pol, closeCellStatuses).hard.length)
        return { ok: false, why: 'Protected PR' };
      try {
        if (existsSync(queue) && parseQueue(readFileSync(queue, 'utf8')).some(q => q.pr === n)) return { ok: false, why: 'Already queued' };
        const last = readLedger(d.stateRoot).reverse().find(x => x.pr === n && ['landing', 'landed', 'refused'].includes(x.event));
        if (last?.event === 'landing' && Date.now() - Date.parse(last.at) < pol.ridingTrainHours * 3_600_000)
          return { ok: false, why: 'Already landing' };
        const gitLanded = !!p && fact?.head === p.head && (fact.inMain || fact.patchIdInMain);
        const cleanupClose = cleanup.get(n)?.action === 'close';
        const greenCellClose = p.cell?.status === 'green';
        const evidence = landed ? `Same-head git evidence: already in main.${fact!.landedBy?.length ? ` Last commit of main per file: ${fact!.landedBy.join(' · ')}.` : ''}` : cleanupClose
          ? cleanup.get(n)!.why : greenCellClose ? `Cell ${p.cell!.id} is green.` : `#${twin!.pr} is open at the same commit ${p.head.slice(0, 12)}.`;
        const withEvidence = `${comment} Evidence: ${evidence}`;
        // The first closes of the two new kinds (by its lines · one commit opened twice) are read by hand per kind within every_hours:
        // legacy closes (same tree, same patch, cleanup, green cell) are never held by this cap.
        const book = join(home, 'pr-triage-on-main.jsonl');
        const onMainKind: 'lines-in-main' | 'twin' | null = (gitLanded || cleanupClose || greenCellClose) ? null : landed ? 'lines-in-main' : twin ? 'twin' : null;
        const max = opsNumber('pr-aging.yaml#triage.on_main_closes_max', d.stateRoot);
        if (onMainKind) {
          const windowMs = pol.everyHours * 3_600_000;
          const active = !existsSync(book) ? 0 : readFileSync(book, 'utf8').split('\n').filter(Boolean).filter(line => {
            try {
              const row = JSON.parse(line) as { at?: string; kind?: string };
              if (row.kind && row.kind !== onMainKind) return false;
              const atMs = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
              return !Number.isFinite(atMs) || now.getTime() - atMs < windowMs;
            } catch {
              return true;
            }
          }).length;
          if (active >= max)
            return { ok: false, why: `${max} ${onMainKind} closes wait to be read inside ${pol.everyHours}h (ops value pr-aging.yaml#triage.on_main_closes_max)` };
        }
        if (closedOne && !devices) sleepSync(pol.closeGapMs); // wait-ok: GitHub's secondary limit counts writes per minute; the policy names the gap
        closedOne = true;
        const closeKey = `${n}@${p.head}`;
        if (closeFailures[closeKey] && now.getTime() - Date.parse(closeFailures[closeKey]) < pol.retryMinutes * 60_000)
          return { ok: false, why: 'Close retry pending' };
        let done: ReturnType<typeof external.close>;
        try {
          done = external.close(n, withEvidence.includes('gh pr reopen') ? withEvidence : withEvidence + ' Reopen with `gh pr reopen ' + n + '`.');
        } catch (e) {
          closeFailures[closeKey] = stamp;
          throw e;
        }
        if (done.ok) { closedNow.add(n); delete closeFailures[closeKey]; }
        else closeFailures[closeKey] = stamp;
        if (done.ok && onMainKind) appendFileSync(book, JSON.stringify({ at: now.toISOString(), kind: onMainKind, pr: n, head: p.head, evidence }) + '\n');
        return done;
      } catch (e) { return { ok: false, why: String(e).slice(0, 160) }; }
    },
    launchPregate(n) {
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'pr-triage', params: { pr: String(n), head: infoOf.get(n)!.head } }, now.getTime());
      return { ok: true, log: job.key };
    },
  };
  const { liveJobPorts, standingJobs } = await import('../kit/pr-triage/node.js');
  const remainingMs = () => pol.runBudgetMs - (Date.now() - started);
  const ports = devices ? devices.jobPorts : await liveJobPorts(undefined, undefined, remainingMs);
  const doors = ports && enabled ? standingJobs(d.stateRoot, now, ports) : undefined;
  const parked = enabled ? parkedHeads(d.stateRoot, inputs, queue) : [];
  if (options.inventory) {
    // #49130 ships separately. Use its read-only classification when installed. Only the
    // standing, protected PR-LEAD doors may apply a verdict after a fresh head check.
    const script = join(import.meta.dir, '../kit/pr-aging/lead-backlog.ts');
    const classes = new Map<string,string>();
    if (!devices && existsSync(script)) {
      const plan = spawnSync('bun', [script], { encoding:'utf8', timeout: Math.max(1, remainingMs()) });
      if (plan.status !== 0) {
        mkdirSync(home, { recursive: true });
        appendFileSync(join(home, 'pr-triage.jsonl'), JSON.stringify({ at: now.toISOString(), phase: 'fleet', state: 'inventory-failed',
          why: (plan.stderr || `exit ${plan.status}`).trim().slice(0, 160) }) + '\n');
      } else {
        for (const line of plan.stdout.split('\n')) {
          const [pr,head,cls] = line.split('\t');
          if (pr && head && cls) classes.set(pr + '@' + head,cls);
        }
      }
    }
    const taken = new Set(parked.map(r => r.pr));
    for (const p of inputs) {
      const cls = classes.get(p.pr + '@' + p.head);
      if (!taken.has(p.pr) && (!classes.size || cls === 'C' || cls === 'E'))
        parked.push({ pr:p.pr, head:p.head, cause:'inventory ' + (cls ?? 'review') });
    }
  }
  const dir = join(home, 'pr-triage-fleet');
  const judge = devices?.judge ?? {
    dispatch(prompt: string, out: string) {
      if (devices || expired()) return { ok: false, why: 'No judge device or budget exhausted' };
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(out + '.prompt.md', prompt);
        const { spawnElanousSync } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
        const result = spawnElanousSync(['mission', 'run', '--agent', pol.judge.agent, '--deliverable', 'document', '--prompt-file', out + '.prompt.md', '--out', out, '--json'],
          { encoding: 'utf8', timeout: Math.max(1, remainingMs()) });
        const { missionId } = JSON.parse(String(result.stdout));
        return { ok: !!missionId, missionId };
      } catch { return { ok: false, why: 'Judge mission launch failed' } };
    },
    readOut(job: import('../kit/pr-aging/fleet-triage.js').FleetJudgeJob) {
      try { return readFileSync(job.out, 'utf8'); } catch { return null; }
    },
  };
  const book: FleetBook = { jobs: { ...(prev.book?.jobs ?? {}) }, judged: { ...(prev.book?.judged ?? {}) } };
  // Inventory reviews remain eligible on the next ordinary tick, even after the WATCH pass is gone.
  for (const job of Object.values(book.jobs)) for (const p of job.triage ?? [])
    if (p.cause.startsWith('inventory ') && inputs.some(x => x.pr === p.pr && x.head === p.head) && !parked.some(x => x.pr === p.pr)) parked.push(p);
  // What a person looks at is not given to a body either, not even to read.
  const kept = new Set(inputs.filter(personOnly).map(p => p.pr));
  const lead = enabled ? leadAssignments(d.stateRoot, parked.filter(p => !cleanup.has(p.pr) && !kept.has(p.pr)), now,
    { book, policy: pol, effects: judge, outPath: key => join(dir, key + '.json'), collect: !failedAt }) : undefined;
  const roomRead = (() => {
    const freshMaxMs = opsNumber('pr-aging.yaml#triage.room_max_age_min', d.stateRoot) * 60_000;
    const lastMaxMs = policy.roomLastMaxAgeMin * 60_000;
    let bestLast: { value: number; at: string; ageMs: number } | null = null;
    try {
      const report = JSON.parse(readFileSync(join(gd.deskRoot(d.stateRoot), 'last-scale.json'), 'utf8'));
      const age = now.getTime() - Date.parse(report.at);
      // The lane's total row; what already waits for the room takes it first (12-24 05:26: room 1, 105 waiting for up to 76 minutes).
      const lane = report.lanes?.find((row: { lane: string; jobKind?: string }) => row.lane === 'pregate' && !row.jobKind);
      const room = lane?.room, queued = Number.isFinite(lane?.queued) ? Math.max(0, lane.queued) : 0;
      if (typeof room === 'number' && Number.isFinite(room) && room >= 0 && age >= 0) {
        const value = Math.max(0, Math.floor(room - queued));
        if (age <= freshMaxMs) return { checkRoom: value, roomSource: 'measured' as const, roomAgeMin: Math.round(age / 60_000), checkRoomRecord: { value, at: now.toISOString() } };
        if (age <= lastMaxMs) bestLast = { value, at: report.at, ageMs: age };
      }
    } catch { /* desk report unreadable */ }
    try {
      const prev = JSON.parse(readFileSync(triageFile(d.stateRoot), 'utf8')) as Partial<TriageFileBody>;
      const prevRoom = prev.check_room;
      if (prevRoom && typeof prevRoom.value === 'number' && Number.isFinite(prevRoom.value) && prevRoom.value >= 0) {
        const age = now.getTime() - Date.parse(prevRoom.at);
        if (age >= 0 && age <= lastMaxMs && (!bestLast || age < bestLast.ageMs)) {
          bestLast = { value: Math.max(0, Math.floor(prevRoom.value)), at: prevRoom.at, ageMs: age };
        }
      }
    } catch { /* no prior triage observation */ }
    if (bestLast) return { checkRoom: bestLast.value, roomSource: 'last-hour' as const, roomAgeMin: Math.round(bestLast.ageMs / 60_000), checkRoomRecord: { value: bestLast.value, at: bestLast.at } };
    return { checkRoom: null, roomSource: 'unmeasured' as const, roomAgeMin: undefined, checkRoomRecord: undefined };
  })();
  const { checkRoom, roomSource, roomAgeMin, checkRoomRecord } = roomRead;
  const r = await runTriageShards({ doors, lead, cleanup, checkRoom, roomSource, roomAgeMin,
    jobTimeoutMs: Math.max(1, Math.min(pol.factsTimeoutMs, remainingMs())),
    checkCeiling: opsNumber('pr-aging.yaml#triage.check_ceiling', d.stateRoot),
    sameFailure: { max: opsNumber('pr-aging.yaml#triage.same_failure_max', d.stateRoot), againHours: opsNumber('pr-aging.yaml#triage.same_failure_again_hours', d.stateRoot),
      build: options.build ?? (require('../version/code-revision.js') as typeof import('../version/code-revision.js')).installedBuildMetadata()?.commit },
    repairLimit: opsNumber('pr-aging.yaml#triage.repair_per_run', d.stateRoot), async recover(row) {
    const { livePorts } = await import('../kit/pr-triage/node.js');
    return (await livePorts()).mail(d.stateRoot, 'pr-cleanup:' + row.pr + '@' + row.head,
      'PR-LEAD', 'RECOVERY', 'Recover PR #' + row.pr + ' at ' + row.head + ': ' + row.why, 'request');
  }, board: devices ? devices.leadBoard : leadBoard, inputs, fleet: fleetPrs, facts, policy, fleetPolicy: pol, now, home, effects,
    jobs: readTriageJobs(d.stateRoot), expired, decide: devices?.decide ?? (enabled ? async request => {
      const { agentVoiceLlm } = require('../loop-agent/role-llm.js') as typeof import('../loop-agent/role-llm.js');
      const { llm } = agentVoiceLlm({ id: 'train-manager', voice: { role: 'coordinator' } },
        { site: 'pr-triage-overlap', purpose: 'brain', timeoutMs: pol.decisionTimeoutMs });
      if (!llm) throw new Error('No triage Brain available');
      return (await llm.complete(`${request.prompt} Return JSON {choice: "hand-back" or "keep", rationale: string, confidence: number}.`, JSON.stringify(request.input))).text;
    } : undefined) });
  // Retire completed read-seat jobs only after the same-head verdict has passed through the protected shard path.
  for (const [key, job] of Object.entries(book.jobs)) {
    if (!job.triage || !job.leadVerdicts) continue;
    const keep = job.triage.filter(p => {
      const current = infoOf.get(p.pr);
      if ((!current && options.listComplete) || (current && current.head !== p.head)) return false;
      return !p.cause.startsWith('inventory ') || !r.ledger.some(x => x.pr === p.pr && x.head === p.head && x.lead?.verdict);
    });
    if (!keep.length) delete book.jobs[key];
    else if (keep.length !== job.triage.length) {
      const keys = new Set(keep.map(p => p.pr + '@' + p.head));
      book.jobs[key] = { ...job, triage: keep, prs: job.prs.filter(p => keys.has(p.pr + '@' + p.head)),
        leadVerdicts: job.leadVerdicts.filter(v => keys.has(v.pr + '@' + v.head)) };
    }
  }
  if (legacyFailure || (enabled && (devices || factsInfo || Object.keys(book.jobs).length || Object.keys(prev.book?.jobs ?? {}).length))) {
    // Shards already applied the facts. Only untouched grey rows may receive a judge action.
    const kept = new Set(r.ledger.filter(x => x.cls === 'keep' && !lead?.has(x.pr)).map(x => x.pr));
    const rows = r.facts.map(x => x.cls === 'judge' && kept.has(x.pr) ? x : { ...x, cls: 'none' as const });
    const items = new Map<number, JudgeItem>();
    for (const row of rows) {
      if (row.cls !== 'judge' || (devices && !devices.judge)) continue;
      const p = fleetByNo.get(row.pr)!;
      const f = facts.get(p.pr);
      items.set(p.pr, { pr: p.pr, head: p.head, branch: p.headRef, title: p.title, draft: p.draft,
        idleHours: p.idleHours, cell: p.cell?.id ?? '', cellStatus: p.cell?.status ?? '',
        conflict: f?.head === p.head ? f.conflict : null, why: row.why });
    }
    const dir = join(home, 'pr-triage-fleet');
    const judge = devices?.judge ?? {
      dispatch(prompt: string, out: string) {
        if (devices || expired()) return { ok: false, why: 'No judge device or budget exhausted' };
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(out + '.prompt.md', prompt);
          const { spawnElanousSync } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
          const result = spawnElanousSync(['mission', 'run', '--agent', pol.judge.agent, '--deliverable', 'document', '--prompt-file', out + '.prompt.md', '--out', out, '--json'],
            { encoding: 'utf8', timeout: Math.max(1, remainingMs()) });
          const { missionId } = JSON.parse(String(result.stdout));
          return { ok: !!missionId, missionId };
        } catch { return { ok: false, why: 'Judge mission launch failed' }; }
      },
      readOut(job: import('../kit/pr-aging/fleet-triage.js').FleetJudgeJob) {
        try { return readFileSync(job.out, 'utf8'); } catch { return null; }
      },
    };
    const remaining = Math.max(0, Math.min(pol.closePerRun, policy.perRun.close) - r.acts.filter(a => a.state === 'closed').length);
    // Preserve pending verdicts until a successful read can recheck their heads and protections.
    const result = failedAt ? { acts: [], book } : applyFleet(rows, items, { ...pol, closePerRun: expired() ? 0 : remaining },
      { ...judge, close: effects.close }, book, now, key => join(dir, key + '.json'));
    // Retain a failed close verdict for retry without retaining unrelated verdicts in the same job.
    for (const [key, job] of Object.entries(prev.book?.jobs ?? {})) {
      const prs = job.prs.filter(p => closeFailures[`${p.pr}@${p.head}`] && !result.book.jobs[key]?.prs.some(x => x.pr === p.pr));
      if (prs.length) result.book.jobs[key] = { ...job, prs };
    }
    const body: FleetFileBody = { at: success ? stamp : lastSuccess, failedAt, closeFailures, due: due.why, facts: factsInfo ?? prev.facts,
      rows: failedAt ? [] : success ? r.facts.filter(x => x.cls !== 'none') : prev.rows, ...result };
    if (failedAt && !prev.failedAt) {
      appendFileSync(join(home, 'pr-triage.jsonl'), JSON.stringify({ at: stamp, phase: 'fleet', state: 'facts-failed',
        ...body.facts, retryMinutes: pol.retryMinutes }) + '\n');
    }
    for (const act of result.acts) {
      appendFileSync(join(home, 'pr-triage.jsonl'), JSON.stringify({ at: now.toISOString(), phase: 'fleet', ...act }) + '\n');
      if (act.state === 'closed') r.acts.push({ ...act, cls: 'close', state: 'closed' });
      const entry = r.ledger.find(x => x.pr === act.pr);
      if (entry) Object.assign(entry, { cls: 'judge', state: act.state, why: act.why });
    }
    const tmp = `${fleetFile(d.stateRoot)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(body)); renameSync(tmp, fleetFile(d.stateRoot));
  }
  // PR-STEWARD-ELAN review r1: the steward closes through this same protected door (queue · landing · hard protections)
  return Object.assign(r, { checkRoomRecord, protectedClose: effects.close, submitRepair(pr: number, head: string, branch: string) {
    if (!eligible(pr, branch)) return;
    submit(store, kinds, { kind: 'pr-repair', by: 'PR-LEAD', params: { pr: String(pr), head, branch } }, now.getTime());
  } });
}

/** PR-STEWARD-ELAN: one steward tick after the triage (src/kit/pr-steward/tick.ts) · null = policy unreadable or off (logged, never
 *  a failed run — the triage's own acts stand). Close and ready go through the triage's own external doors (re-check before close). */
export function stewardStep(d: Pick<LandDeps, 'stateRoot' | 'post'>, inputs: readonly TriagePr[], pol: PrTriagePolicy, now: Date,
  acted: ReadonlySet<number>, external: Pick<TriageEffects, 'ready' | 'close'>, policy = liveStewardPolicy(),
  closedThisRun: ReadonlySet<number> = new Set()): ReturnType<typeof runStewardTick> | null {
  if (!policy?.enabled) return null;
  return runStewardTick({ stateRoot: d.stateRoot, prs: inputs, policy, triage: pol, now, acted, closedThisRun,
    effects: { ready: n => external.ready(n), close: (n, c) => external.close(n, c), post: (to, body, opts) => d.post(to, body, opts) } });
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────────────────

function emit(v: unknown, json: boolean, text: () => string): void { console.log(json ? JSON.stringify(v) : text()); }
function handle(fn: () => Promise<void> | void): Promise<void> {
  return Promise.resolve().then(fn).catch(e => { console.error(`land: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; });
}

const liveWinStore = (root = effectiveInstanceRoot(), repo = landTarget().root ?? process.cwd()) =>
  winStore(root, head => landReceiptIdentity(root, repo).patchId(head), undefined, repo);

export function registerWinReceiptCommands(land: Command, target?: { root: string; repo: string }, emit: (json: string) => void = console.log) {
  const win = land.command('win-receipt');
  registerParallelsSnapshotDoor(win);
  const receipts = () => liveWinStore(target?.root, target?.repo);
  land.command('carrier').command('prepare <host>').requiredOption('--bundle <zip>', 'Elanous Windows app-folder ZIP: bun, runtime, node_modules')
    .requiredOption('--by <actor>', 'registry writer identity (audited)')
    .action((host, o) => handle(async () => {
      const { prepareCarrier } = await import('../land-graph/win-carrier-prepare.js');
      const result = await prepareCarrier({ host, bundle: o.bundle, by: o.by });
      emit(JSON.stringify(result));
      if (!['applied', 'noop'].includes(result.result)) process.exitCode = 1;
    }));
  land.command('win-real-machine').requiredOption('--merged <prs...>', 're-check landed PR heads on Windows')
    .action(o => handle(async () => {
      const root = target?.root ?? effectiveInstanceRoot();
      const repo = landTarget();
      const prs = o.merged.map((value: string) => {
        if (!/^[1-9][0-9]*$/.test(value)) throw Error('Invalid PR number');
        const pr = landedPrFromGh(Number(value), args => ghJson(args, repo), {}, true);
        if (!pr || pr.state !== 'MERGED') throw Error('Expected a merged PR: ' + value);
        return pr;
      });
      const { runMerged } = await import('../land-graph/win-receipt-runner.js');
      const results = await runMerged({ root, repo: target?.repo ?? repo.root ?? process.cwd(), store: receipts(), open: () => [] }, prs);
      emit(JSON.stringify(results));
      if (results.some(r => !['pass', 'already-recorded'].includes(r.reason))) process.exitCode = 1;
    }));
  const prl = (c: Command) => c.option('--prl-host <host>', 'Parallels host (ssh alias or local) — explicit target, not the world ledger')
    .option('--prl-vm <name>', 'Parallels VM name or UUID').option('--prl-snapshot <id>', 'snapshot restored before and after the run');
  win.command('rehearsal <pr>').requiredOption('--head <sha>').requiredOption('--scenario <name>')
    .option('--dry-run').option('--capture').option('--installer <name>', 'signed installer policy key', 'atelier')
    .description('Run three serial rounds on the dedicated Azure x64 lane (one shared instance root)')
    .action((pr, o) => handle(async () => {
      const { runRehearsal } = await import('../land-graph/rtcu-rehearsal-lane.js');
      const result = await runRehearsal({ root: target?.root ?? effectiveInstanceRoot(), store: receipts(),
        pr: Number(pr), head: o.head, scenario: o.scenario, dryRun: o.dryRun, capture: o.capture, installer: o.installer });
      emit(JSON.stringify(result));
      if (result.result !== 'pass' && result.result !== 'dry-run') process.exitCode = 1;
    }));
  prl(win.command('scenario <pr>').requiredOption('--head <sha>').requiredOption('--scenario <name>').option('--dry-run')
    .option('--consecutive', 'require consecutive live pass receipts (policy count; ledger hosts only)')
    .option('--capture').option('--installer <name>', 'signed installer (policy scenario.installers key)', 'atelier')
    .option('--skip <step=reason>', 'skip a step without a receipt', (value: string, prior: string[]) => [...prior, value], []))
    .action((pr, o) => handle(async () => {
      const { runScenario, scenarioConfig, scenarioPython } = await import('../land-graph/win-scenario-runner.js');
      const base = { root: target?.root ?? effectiveInstanceRoot(), store: receipts(),
        pr: Number(pr), head: o.head, scenario: o.scenario, dryRun: o.dryRun,
        capture: o.capture, installer: o.installer, skip: o.skip };
      if (o.consecutive) {
        if (o.prlHost || o.prlVm || o.prlSnapshot) throw Error('Consecutive runs require a ledger host');
        const { runConsecutiveScenario } = await import('../land-graph/win-scenario-consecutive.js');
        const out = await runConsecutiveScenario(base);
        emit(JSON.stringify(out));
        if (out.result !== 'pass') process.exitCode = 1;
        return;
      }
      if (!o.prlHost && !o.prlVm && !o.prlSnapshot) return emit(JSON.stringify(await runScenario(base)));
      const t = await import('../land-graph/win-scenario-prlctl-transport.js');
      const { runnerPolicy, prlTransportOptions } = await import('../land-graph/win-receipt-runner.js');
      const vm = t.prlTarget(o);
      const run = t.prlRun(vm.host);
      // PRL-TRANSPORT-DEPLOY-RETRY: files through the dedicated share (one copy per file) · transient retry for idempotent calls
      const po = prlTransportOptions();
      const share = t.carrierShare(vm.host, po.share);
      const go = () => runScenario({ ...base, target: 'prl:' + vm.vm + '@' + vm.host,
        transport: (_host, dir) => t.prlctlTransport({ run, vm: vm.vm, dir, timeoutMs: runnerPolicy().timeout_sec * 1000,
          python: scenarioPython(), config: (steps, settings) => scenarioConfig(steps, o.head, settings),
          share, retry: po.retry, settle: po.settle, denyGuestPaths: po.denyGuestPaths }) });
      // r1 m3: the single path keeps the plain snapshot switch — unsticking a transitional VM here needs elapsed-time ⊕
      // concurrent-run guards first (separate PR) · only the fan-out path unsticks for now.
      if (o.dryRun) return emit(JSON.stringify(await go()));
      // WIN-TEST-HOST-PARALLELS-REGISTER C2: one run per VM (receipt runner · scenario · fanout · vm-probe share the lock).
      const lock = t.prlVmLock(vm, { run, sh: t.carrierSh(vm.host), dir: runnerPolicy().prl.lock_dir, ttlSec: runnerPolicy().prl.lock_ttl_sec });
      if ('reason' in lock) { emit(JSON.stringify({ error: lock.reason, target: 'prl:' + vm.vm + '@' + vm.host })); process.exitCode = 1; return; }
      const out = await (async () => { try { return await t.withSnapshot(vm, run, go); } finally { lock.unlock(); share.cleanup(); } })();
      emit(JSON.stringify(out));
      if (!o.dryRun && (!('value' in out) || !out.restore.ok || out.value?.result !== 'pass')) process.exitCode = 1;
    }));
  // RTCU-FANOUT-ONE-SENTENCE: one sentence (or --scenario) → every eligible ledger Windows host ⊕ the explicit Parallels target, in
  // parallel → one bundle card (fanout/<id>/card.md). The VM always ends reverted (withSnapshot).
  prl(win.command('fanout <pr>').requiredOption('--head <sha>').option('--scenario <name>', 'registered scene (graphs/policies/win-scenarios)')
    .option('--say <sentence>', 'one sentence → the registered scene whose `says:` phrase it contains (model 0)')
    .option('--no-ledger', 'only the explicit Parallels target (skip ledger hosts)').option('--dry-run'))
    .action((pr, o) => handle(async () => {
      const r = await import('../land-graph/win-scenario-runner.js');
      const f = await import('../land-graph/win-scenario-fanout.js');
      const { resourceFacts } = await import('../kit/resource-facts/index.js');
      if (!!o.scenario === !!o.say) throw Error('give exactly one of --scenario / --say');
      const scene = o.say ? f.resolveSentence(o.say).scene : o.scenario as string;
      // dry-run validates the same inputs a real run does (r1 should ②): PR · 40-hex head · a registered scene
      if (!Number.isSafeInteger(Number(pr)) || Number(pr) <= 0) throw Error('<pr> must be a positive integer');
      if (!/^[0-9a-f]{40}$/.test(String(o.head))) throw Error('--head must be a 40-hex sha');
      if (!f.sceneRegistry().some(x => x.scene === scene)) throw Error(`--scenario ${scene}: not a registered scene`);
      const root = target?.root ?? effectiveInstanceRoot();
      const base = { root, store: receipts(), pr: Number(pr), head: o.head, scenario: scene, dryRun: o.dryRun };
      const hosts = o.ledger === false ? [] : r.eligibleWinHosts(resourceFacts({ fresh: true }).hosts);
      const all = resourceFacts({ fresh: true }).hosts;
      const targets: import('../land-graph/win-scenario-fanout.js').FanoutTarget[] = hosts.map(h => ({ target: h, kind: 'ledger' as const,
        run: () => r.runScenario({ ...base, hosts: all.filter(x => x.host === h) }) as Promise<Record<string, unknown>> }));
      if (o.prlHost || o.prlVm || o.prlSnapshot) {
        const t = await import('../land-graph/win-scenario-prlctl-transport.js');
        const { runnerPolicy, prlTransportOptions } = await import('../land-graph/win-receipt-runner.js');
        const vm = t.prlTarget(o); const run = t.prlRun(vm.host);
        const po = prlTransportOptions();
        const share = t.carrierShare(vm.host, po.share);
        const go = () => r.runScenario({ ...base, target: 'prl:' + vm.vm + '@' + vm.host,
          transport: (_h, dir) => t.prlctlTransport({ run, vm: vm.vm, dir, timeoutMs: runnerPolicy().timeout_sec * 1000,
            python: r.scenarioPython(), config: (steps, settings) => r.scenarioConfig(steps, o.head, settings),
            share, retry: po.retry, settle: po.settle, denyGuestPaths: po.denyGuestPaths }) });
        targets.push({ target: 'prl:' + vm.vm + '@' + vm.host, kind: 'prl',
          run: async () => {
            if (o.dryRun) return { value: await go(), restore: { ok: true, state: 'dry-run' } };
            // C2: a busy VM waits (vm-busy) and its snapshots stay untouched
            const lock = t.prlVmLock(vm, { run, sh: t.carrierSh(vm.host), dir: runnerPolicy().prl.lock_dir, ttlSec: runnerPolicy().prl.lock_ttl_sec });
            if ('reason' in lock) return { error: lock.reason, restore: { ok: true, state: 'untouched' } };
            try { return await t.withSnapshot(vm, run, go, t.prlUnstick(vm.host)) as Record<string, unknown>; } finally { lock.unlock(); share.cleanup(); }
          } });
      }
      if (o.dryRun) { emit(JSON.stringify({ result: 'dry-run', scene, targets: targets.map(t => t.target) })); return; }
      const out = await f.fanout(targets);
      const bundle = { ...(o.say ? { sentence: o.say } : {}), scene, pr: Number(pr), head: o.head, result: out.result, rows: out.rows, at: new Date().toISOString() };
      const w = f.writeBundle(join(root, winPolicy().receipt_dir), bundle);
      emit(JSON.stringify({ ...bundle, bundleDir: w.dir }));
      if (out.result !== 'pass') process.exitCode = 1;
    }));
  prl(win.command('vm-probe').requiredOption('--out <dir>', 'evidence folder (probe-run.json · probe.png)'))
    .action(o => handle(async () => {
      const t = await import('../land-graph/win-scenario-prlctl-transport.js');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(o.out, { recursive: true, mode: 0o700 });
      const { runnerPolicy, prlTransportOptions } = await import('../land-graph/win-receipt-runner.js');
      const vm = t.prlTarget(o);
      const po = prlTransportOptions();
      const lock = t.prlVmLock(vm, { run: t.prlRun(vm.host), sh: t.carrierSh(vm.host), dir: runnerPolicy().prl.lock_dir, ttlSec: runnerPolicy().prl.lock_ttl_sec });
      if ('reason' in lock) { emit(JSON.stringify({ result: 'fail', error: lock.reason })); process.exitCode = 1; return; }
      const share = t.carrierShare(vm.host, po.share);
      const r = await (async () => { try { return await t.vmProbe(vm, o.out, t.prlRun(vm.host), undefined, { share, retry: po.retry, settle: po.settle, denyGuestPaths: po.denyGuestPaths }); }
        finally { lock.unlock(); share.cleanup(); } })();
      emit(JSON.stringify(r));
      if (r.result !== 'pass') process.exitCode = 1;
    }));
  win.command('run').option('--once').option('--pr <n>').action((o: { pr?: string }) => handle(async () => {
    const pr = o.pr === undefined ? undefined : Number(o.pr);
    if (pr !== undefined && (!Number.isSafeInteger(pr) || pr <= 0)) throw Error('--pr');
    const { runOnce } = await import('../land-graph/win-receipt-runner.js');
    const root = target?.root ?? effectiveInstanceRoot();
    try {
      const input = { root, repo: target?.repo ?? landTarget().root ?? process.cwd(), store: receipts(), pr, open: () => readLandTickSnapshot(root).prs };
      const { bundlesPending, runBundles } = await import('../land-graph/machine-bundles.js');
      if (!target && !pr && bundlesPending(root)) {
        const { machineDoors } = await import('../land-graph/machine-live.js');
        emit(JSON.stringify(await runBundles(root, machineDoors(input))));
      } else emit(JSON.stringify(await runOnce(input)));
    } catch { throw Error('win-receipt-runner'); }
  }));
  win.command('queue').description('Windows real-machine queue KPI: held PRs and the oldest hold age (WIN-REAL-MACHINE-STANDING-EXECUTOR)')
    .action(() => handle(async () => {
      const { winQueueAge } = await import('../land-graph/win-receipt-runner.js');
      const root = target?.root ?? effectiveInstanceRoot();
      emit(JSON.stringify(winQueueAge({ root, store: receipts(), open: () => readLandTickSnapshot(root).prs }, Date.now())));
    }));
  win.command('record <pr>').requiredOption('--head <sha>').requiredOption('--host <host>')
    .requiredOption('--result <pass|fail>').requiredOption('--summary <rows>').option('--log <file>')
    // WIN-RECEIPT-RECORD-ARCH: --arch names the machine's arch — an arm64 receipt is never x64 proof, and an
    // x64-sensitive PR (policy prl.x64_sensitive) must not accept one (win-receipt-runner-target.guardReceiptArch).
    .option('--arch <arm64|x86_64>', "recording machine's CPU arch (part of the evidence)")
    .action((pr, o) => handle(async () => {
      const { guardReceiptArch } = await import('../land-graph/win-receipt-runner-target.js');
      const info = o.arch === undefined ? null : resolveLandPrNow(Number(pr), { repo: landTarget(readConfig()), stateRoot: effectiveInstanceRoot() });
      if (info === null) {
        // Unresolvable PR: only the value check runs (a value-less receipt stays recordable).
        const bad = guardReceiptArch(o.arch, { number: Number(pr), files: [], labels: [], title: '', body: '' });
        if (bad && o.arch !== undefined) throw Error(bad);
      } else {
        const bad = guardReceiptArch(o.arch, info);
        if (bad) throw Error(bad);
      }
      const arch = o.arch === 'arm64' || o.arch === 'x86_64' ? o.arch : undefined;
      emit(JSON.stringify(receipts().write({ pr: Number(pr), head: o.head,
        host: o.host, result: o.result, summary: o.summary, log: o.log, ...(arch ? { arch } : {}) })));
    }));
  win.command('waive <pr>').requiredOption('--head <sha>').requiredOption('--reason <text>').requiredOption('--by <seat>')
    .action((pr, o) => {
      // Plain text is head-bound. Baseline requests require paired runner evidence at admission.
      let reason: string = o.reason;
      let baseline = false;
      if (reason.trimStart().startsWith('{')) {
        let declaration;
        try { declaration = JSON.parse(reason); } catch { throw Error('--reason'); }
        if (typeof declaration.reason !== 'string' || declaration.baseline !== true) throw Error('--reason');
        reason = declaration.reason;
        baseline = true;
      }
      emit(JSON.stringify(receipts().write({ pr: Number(pr), head: o.head, result: 'waived', reason, baseline, by: o.by })));
    });
  win.command('show <pr>').action(pr => { emit(JSON.stringify(receipts().show(Number(pr)))); });
}

export async function runWarmSmartMerge(pr: number, expectedHead?: string, move?: { pr: PrInfo; green: boolean }) {
  const seat = process.env.ELANOUS_TRACK ?? landingOwner();
  if (!mayRunSmartMerge(seat)) throw new Error(`seat ${seat} may not run land ops (smart-merge-graph pushes to PR branches)`);
  const cfg = readConfig(); const target = landTarget(cfg); const repo = target.root ?? process.cwd();
  const stateRoot = effectiveInstanceRoot();
  const snapTarget = { slug: target.slug, ...(target.root ? { cwd: target.root } : {}) };
  const sm = await import('../land-graph/smart-merge/live.js');
  const { runSmartMergeGraph } = await import('../land-graph/smart-merge/body.js');
  const policy = sm.loadSmartMergeGraphPolicy();
  const rl = require('../kit/smart-merge/repair-lane.js') as typeof import('../kit/smart-merge/repair-lane.js');
  const focusedHosts = repairFocusedHosts(rl.loadRepairPolicy()?.focusedRoute ?? 'test-run');
  const b = sm.liveBoundaries({ repo, stateRoot, by: seat, focusedHosts, resolvePr: async (n) => {
    if (move) return { ok: true, pr: n, branch: move.pr.headRef!, head: move.pr.head, body: move.pr.body ?? '' };
    const resolved = resolveSmartMergePrTarget({ repo, pr: n, stateRoot, caller: 'smart-merge-graph',
      snapshotLookup: () => resolveLandPrNow(n, { repo: target, stateRoot }),
      staleHint: () => {
        const file = readOpenPrSnapshotFile(stateRoot, snapTarget);
        const hit = file?.prs.find(p => p.number === n);
        return hit ? { head: hit.headRefOid, ...(hit.headRefName ? { headRef: hit.headRefName } : {}), ...(hit.state ? { state: hit.state } : {}), ...(hit.isCrossRepository ? { crossRepo: true } : {}) } : null;
      } });
    if (!resolved.ok) return { ok: false, pr: n, why: resolved.why };
    if (expectedHead && resolved.head !== expectedHead) return { ok: false, pr: n, why: 'Repair head moved' };
    const body = readOpenPrSnapshotFile(stateRoot, snapTarget)?.prs.find(p => p.number === n)?.body ?? '';
    return { ok: true, pr: n, head: resolved.head, branch: resolved.branch, body };
  } }, policy);
  const env = sm.liveEnv(repo, stateRoot);
  if (move) {
    const p = move.pr;
    env.expectedHead = p.head;
    env.deltaChecks = move.green;
    env.reworkOwner = sm.prCell(pr, p.head, p.headRef!, p.body ?? '', p.files, p.title)?.owner || p.author || policy.card.ownerFallback;
  }
  const r = await runSmartMergeGraph(Number(pr), env, b, policy);
  if (r.headAfter && r.headAfter !== r.headBefore) { try { invalidateOpenPrSnapshot(stateRoot, { slug: target.slug }, headChange(Number(pr), r.headAfter, repo)); } catch { /* next tick */ } }
  return r;
}

export function registerLandCommands(program: Command, deps: () => LandDeps = () => defaultLandDeps()): void {
  const wakeNospinOnce = async () => {
    const { wakeNospin } = await import('../land-graph/no-spin/review-wake.js');
    const res = await wakeNospin(deps(), join(getElanousConfigDir(), 'review-results'));
    // A failed re-judge is visible to the operator (stderr of the tick job), never swallowed.
    for (const w of res) if (w.action === 'error') console.error(`nospin-wake: #${w.pr} @${w.head.slice(0, 12)} re-judge failed · ${w.why}`);
    return res;
  };
  const land = program.command('land').description('Land graph — judge → land under judge-kingdom autonomy (shadow by default)');
  registerWinReceiptCommands(land);
  (require('./land-overlap-cli.js') as typeof import('./land-overlap-cli.js')).registerLandOverlapCommand(land); // FEATURE-OVERLAP-MAP
  (require('./land-writers-cli.js') as typeof import('./land-writers-cli.js')).registerLandWritersCommand(land, deps); // LAND-WRITERS-ONE
  (require('./land-train-cli.js') as typeof import('./land-train-cli.js')).registerLandTrainCommand(land); // LAND-TRAIN-BUNDLE
  (require('./land-direct-cli.js') as typeof import('./land-direct-cli.js')).registerLandDirectCommand(land); // LAND-DIRECT-FOLLOWS-LEASE
  land.command('kpi').description('Daily landing count and measurement coverage').action(() => {
    const { formatLandingKpi, readLandingKpi } = require('../kit/landing-kpi.js') as typeof import('../kit/landing-kpi.js');
    console.log(formatLandingKpi(readLandingKpi(new Date(), process.env.ELANOUS_FED_GIT_DIR ?? effectiveInstanceRoot())));
  });
  const graph = land.command('graph').description('Land graph status · plan · tick · replay · synth');
  graph.command('security-fu').description('List open post-land security follow-ups by descending score').option('--json')
    .action((o: { json?: boolean }) => handle(async () => {
      const queue = readSecurityFuQueue(deps().stateRoot);
      emit(queue, !!o.json, () => queue.map(r => `#${r.pr} @${r.head.slice(0, 12)} · ${r.score} · ${r.owner} · ${r.findingsRef}`).join('\n'));
    }));
  // OP-WAIVER-CORE-SCOPE: the daily post-audit list of OP core-scope waivers (security first) · --post-cos = the daily COS digest
  // (graphs/triggers/op-core-waiver-audit.yaml · once per KST day · one mail to COS when any).
  graph.command('op-core-waiver-audit').description('List OP core-scope waivers admitted in the last window (security first) · --post-cos posts the daily COS digest')
    .option('--hours <n>', 'window in hours', '24').option('--post-cos', 'post the daily digest mail to COS (once per KST day)').option('--json')
    .action((o: { hours: string; postCos?: boolean; json?: boolean }) => handle(async () => {
      const ocw = await import('../land-graph/op-core-waiver.js');
      const scope = loadReviewHoldPolicy().opCoreScope;
      if (o.postCos) {
        if (!scope) { emit({ outcome: 'ok', posted: false, why: 'op_core_scope off' }, !!o.json, () => 'op_core_scope off'); return; }
        const { openMsgStore } = await import('../msg/msg-store.js');
        const r = ocw.postOpCoreWaiverAuditDigest(deps().stateRoot, scope, body => {
          const store = openMsgStore();
          try { store.post({ from: 'land-graph', to: 'COS', kind: 'info', intent: 'info', body } as Parameters<typeof store.post>[0]); } finally { store.close(); }
        });
        emit({ outcome: 'ok', ...r }, !!o.json, () => `op-core-waiver digest ${r.day} · rows ${r.rows} · ${r.posted ? 'posted to COS' : r.skipped ?? 'nothing to post'}`);
        return;
      }
      const rows = scope ? ocw.opCoreWaiverAuditList(deps().stateRoot, scope, new Date(), Number(o.hours) > 0 ? Number(o.hours) : 24) : [];
      emit(rows, !!o.json, () => (scope ? ocw.opCoreWaiverAuditLines(rows).join('\n') || 'none' : 'op_core_scope off'));
    }));
  graph.command('status').option('--json').action((o: { json?: boolean }) => handle(async () => {
    const d = deps(); const rows = readLedger(d.stateRoot).filter(r => !r.synthetic);
    const latest = new Map<number, (typeof rows)[number]>();
    for (const r of rows) if (r.event === 'decision' || r.event === 'refused' || r.event === 'landed') latest.set(r.pr, r);
    // LAND-STEWARD: closed / merged PRs leave the view (11-27 #39114 · #39243 still listed «refuse stale-base-revert» after close).
    // Fail-open: when gh cannot list, the ledger view stays whole.
    // LAND-STACK-BASE-WAIT: never display legacy `refuse base-not-main` in status — project stacked PRs as `wait waits-on-base` and clear stale base-not-main when base is already main.
    const openPrs = await d.listPrs().then(ps => ps.filter(p => p.state === 'OPEN'), () => null);
    if (openPrs) {
      const openMap = new Map(openPrs.map(p => [p.number, p] as const));
      const openByHeadRef = new Map<string, number>();
      for (const p of openPrs) if (p.headRef && !p.crossRepo) openByHeadRef.set(p.headRef, p.number);
      for (const [prNum, r] of [...latest.entries()]) {
        const livePr = openMap.get(prNum);
        if (!livePr) { latest.delete(prNum); continue; }
        if (r.cls === 'base-not-main') {
          if (livePr.base === 'main') {
            latest.delete(prNum);
          } else {
            const parentNo = openByHeadRef.get(livePr.base);
            latest.set(prNum, {
              ...r,
              event: 'decision',
              action: 'wait',
              cls: 'waits-on-base',
              why: parentNo !== undefined ? `waits-on-base #${parentNo} (${livePr.base})` : `waits-on-base (${livePr.base})`,
            });
          }
        }
      }
    } else {
      for (const [prNum, r] of [...latest.entries()]) {
        if (r.cls === 'base-not-main') {
          latest.set(prNum, { ...r, event: 'decision', action: 'wait', cls: 'waits-on-base', why: `waits-on-base (${r.why ?? ''})` });
        }
      }
    }
    const today = new Date().toISOString().slice(0, 10);
    // 11-29 «ready 19» read as landable — ready = landable now · gate-refused = receipt gates pass but a sticky refusal binds ·
    // incidents = INCIDENT-ONE-OWNER-CLOCK cases (open · overdue · owner action inside the clock).
    const lt = (() => { try { return JSON.parse(readFileSync(join(landHome(d.stateRoot), 'last-tick.json'), 'utf8')) as { ready?: number; gateRefused?: number; orderBasis?: string; listIncomplete?: string; skipped?: string; lastSkipped?: { at?: string; why?: string }; incidents?: { open: number; overdue: number; ownerActedRatio: number | null; acted: number; expired: number } }; } catch { return {}; } })();
    const postLandSecurity = d.postLandPolicy ? postLandSecurityStatus(d.stateRoot, d.postLandPolicy.receiptLine) : null;
    const conflictScan = readConflictScanSummary(d.stateRoot);
    const v = { mode: d.mode, postLandSecurity, conflictScan, postLandRepair: postLandRepairStatus(d.stateRoot), waiting: waitingRefusals(fileRefusalWaits(landHome(d.stateRoot))), slots: d.slots, holds: readHolds(d.stateRoot), landsLastHour: landedLastHour(d.now()), landedToday: rows.filter(r => r.event === 'landed' && r.at.startsWith(today)).map(r => r.pr), latest: [...latest.values()],
      ready: lt.ready ?? null, gateRefused: lt.gateRefused ?? null, orderBasis: lt.orderBasis ?? null, incidents: lt.incidents ?? null,
      listIncomplete: lt.listIncomplete ?? null,
      lastSkipped: lt.skipped && typeof lt.lastSkipped?.why === 'string' ? lt.lastSkipped : null };
    const inc = v.incidents;
    emit(v, !!o.json, () => [`land graph · mode ${v.mode} · slots ${v.slots} · lands/h ${v.landsLastHour ?? '?'} (git first-parent) · landed today ${v.landedToday.length} · ready ${v.ready ?? '?'} · gate-refused ${v.gateRefused ?? '?'}`,
      ...(v.orderBasis ? [v.orderBasis] : []),
      ...(v.listIncomplete ? [`last tick · ${v.listIncomplete}`] : []),
      ...(v.lastSkipped ? [`last tick skipped${v.lastSkipped.at ? ` (${v.lastSkipped.at})` : ''} · ${v.lastSkipped.why}`] : []),
      ...(v.postLandSecurity ? [v.postLandSecurity] : []), v.postLandRepair,
      ...(v.conflictScan ? [`conflict scan ${v.conflictScan.at} · unmeasured ${v.conflictScan.unmeasured.length}`, ...v.conflictScan.closeCandidates.map(c => `close candidate #${c.pr} @${c.head.slice(0, 12)} · ${c.evidence}`), ...v.conflictScan.unmeasured.map(u => `unmeasured #${u.pr} since ${u.since} · ${u.why}`)] : ['conflict scan · unmeasured']),
      ...(inc ? [`incidents · open ${inc.open} · overdue ${inc.overdue} · owner action ≤ clock ${inc.ownerActedRatio === null ? '-' : `${Math.round(inc.ownerActedRatio * 100)}%`} (${inc.acted}/${inc.acted + inc.expired})`] : []),
      ...(v.waiting.length ? [`refused for a missing or old check, no repair cell yet · ${v.waiting.length}`, ...v.waiting] : []),
      ...Object.entries(v.holds).map(([pr, h]) => `HOLD #${pr} · ${h.reason} (${h.by})`),
      ...v.latest.map(r => `#${r.pr} @${r.head.slice(0, 12)} ${r.event === 'decision' ? r.action : r.event}${r.cls ? ` ${r.cls}` : ''} · ${r.why ?? ''}`)].join('\n'));
  }));
  graph.command('plan').option('--json')
    .option('--reap', 'list open >24h PRs whose whole diff is already in main (dry run)').option('--apply', 'with --reap: close them with a comment')
    .action((o: { json?: boolean; reap?: boolean; apply?: boolean }) => handle(async () => {
    const res = await tickLand({ ...deps(), dry: true, ...(o.reap ? { reap: o.apply ? 'apply' as const : 'dry' as const } : {}) });
    emit(res, !!o.json, () => [`plan · mode ${res.mode} · ready ${res.ready ?? 0} · gate-refused ${res.gateRefused ?? 0}${res.error ? ` · ${res.error}` : ''}`, ...(res.orderBasis ? [res.orderBasis] : []), ...res.decisions.map(x => `#${x.pr} ${x.action}${x.cls ? ` ${x.cls}` : ''} · ${x.why}`),
      ...(res.finisher ?? []).map(f => `finisher #${f.pr} @${f.head.slice(0, 12)} ${f.kind} ${f.state} · ${f.why}`),
      ...(res.autofixPerHour !== undefined ? [`KPI autofix/h ${res.autofixPerHour}`] : []),
      ...(res.stale ?? []).map(s => `stale #${s.pr} ${s.ageH}h · ${s.reason}`),
      ...(res.reaped ?? []).map(r => `reap #${r.pr} ${r.action} · ${r.why}`),
      ...(res.cells ?? []).map(c => c.cell ? `cell #${c.pr} ${c.action} ${c.cell} (${c.basis})` : `cell #${c.pr} landed-no-cell`)].join('\n'));
    if (res.error) process.exitCode = 1;
  }));
  const runTick = (o: { json?: boolean }) => handle(async () => {
    const d = deps();
    // Land ops: landing owner (org duty «landing») or the HQ seat; the trigger runs as the landing owner.
    const seat = process.env.ELANOUS_TRACK ?? landingOwner();
    const res = d.mode === 'live' && !mayRunLandOps(seat) ? { ...(await tickLand({ ...d, mode: 'shadow' })), error: `seat ${seat} may not run land ops (live → shadow)` } : await tickLand(d);
    emit(res, !!o.json, () => res.locked ? 'tick: another tick holds the lock' : [`tick · mode ${res.mode} · landed ${res.landed.join(',') || '—'}${res.error || res.recordError ? ` · ${res.error ?? res.recordError}` : ''}`,
      ...res.decisions.map(x => `#${x.pr} ${x.action}${x.cls ? ` ${x.cls}` : ''} · ${x.why}`),
      ...(res.finisher ?? []).map(f => `finisher #${f.pr} @${f.head.slice(0, 12)} ${f.kind} ${f.state} · ${f.why}`),
      ...(res.autofixPerHour !== undefined ? [`KPI autofix/h ${res.autofixPerHour}`] : []),
      ...(res.cells ?? []).map(c => c.cell ? `cell #${c.pr} ${c.action} ${c.cell} (${c.basis})${c.why ? ` · ${c.why}` : ''}` : `cell #${c.pr} landed-no-cell`)].join('\n'));
    if (res.recordError || (res.error && (!res.skipped || res.skipped === 'gh-error'))) process.exitCode = 1;
  });
  graph.command('tick').option('--json').action(runTick);
  program.command('land-graph').description('Run one landing graph tick').requiredOption('--once').option('--json').action(runTick);
  // CLASH-LINE-OWN-CLOCK (graphs/triggers/head-moves.yaml): the answers that are back are taken and the free places handed out, apart from the land tick.
  graph.command('head-moves').description('One turn of the line of clashing pull requests: take the solved ones, hand out the next')
    .option('--json', 'one JSON line').action((o: { json?: boolean }) => handle(async () => {
      const seat = process.env.ELANOUS_TRACK ?? landingOwner();
      if (!mayRunLandOps(seat)) throw new Error(`seat ${seat} may not run land ops`);
      const r = await headMovesTurn(deps());
      console.log(o.json ? JSON.stringify({ outcome: 'ok', ...r }) : `clashes ${r.waiting} · taken ${r.collected} · handed out ${r.submitted} · at work ${r.inFlight}${r.skipped ? ` · ${r.skipped}` : ''}${r.errors.length ? `\n${r.errors.join('\n')}` : ''}`);
    }));
  graph.command('clash-hours').description('Clashes per hour: how many came, solved alone, solved by a brain, and why not the rest')
    .option('--last <n>', 'how many hours', '24').option('--json', 'JSON lines').action((o: { last: string; json?: boolean }) => handle(async () => {
      const { clashHours } = await import('../land-graph/smart-merge/clash-hour.js');
      const rows = clashHours(deps().stateRoot).slice(-Math.max(1, Number(o.last) || 1));
      console.log(rows.map(r => o.json ? JSON.stringify(r) : `${r.from.slice(0, 13)}Z · ${r.line}`).join('\n') || 'no full hour written yet');
    }));
  // LAND-GRAPH-NOSPIN-WAKE-ON-REVIEW: a PR in nospin wait is re-judged when a review for its current head arrives or its head moves.
  graph.command('wake-nospin').description('Re-judge PRs parked on review-required (nospin) whose current head got a new review or whose head changed')
    .option('--json', 'one JSON line').action((o: { json?: boolean }) => handle(async () => {
      const res = await wakeNospinOnce();
      console.log(o.json ? JSON.stringify(res) : res.map(w => `#${w.pr} @${w.head.slice(0, 12)} ${w.reason} → ${w.action}${w.cls ? ` ${w.cls}` : ''} · ${w.why}`).join('\n') || 'nospin-wake: nothing to wake');
    }));
  // TRAIN-MANAGER v4: the land-run job's body (the gate desk's detached runner calls it) — the golden-path land command for ONE land
  // the tick reserved. Refuses without that reservation (a `landing` row of this head with no landed / refused after it) · prints
  // one JSON line {rc, text} (text = the land command's output · the tick classifies it on collect).
  graph.command('land-one').argument('<pr>').argument('<head>').option('--why <text>', 'the land decision', '').option('--lane <lane>')
    .option('--tsc-attempt <n>', 'land-time tsc tries so far', '0').option('--ratchet-attempt <n>', 'land-time ratchet-unmeasured tries so far', '0').option('--json')
    .action((prArg: string, head: string, o: { why: string; lane?: string; tscAttempt: string; ratchetAttempt: string; json?: boolean }) => handle(async () => {
      const d = { ...deps(), desk: null };   // the detached run never re-dispatches to the desk
      const res = await landOne(d, Number(prArg), head, o);
      console.log(JSON.stringify({ rc: res.rc, text: res.text.length > 200_000 ? res.text.slice(-200_000) : res.text })); // not-policy: receipt text cap
    }));
  graph.command('finish-batch', { hidden: true }).argument('<key>').argument('<attempt>')
    .action((key: string, attempt: string) => handle(async () => {
      const d = deps();
      const { liveDeskStore } = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
      const job = liveDeskStore(d.stateRoot).read(key);
      if (d.mode !== 'live' || !d.finisher || job?.kind !== FINISHER_KIND || job.by !== FINISHER_BY
        || job.status !== 'running' || String(job.attempt) !== attempt) throw new Error('No active finisher desk reservation');
      const book = readBook(d.stateRoot);
      if (job.params.observed) {
        await finishHeadMoveJob(d, job);
        console.log(JSON.stringify({ result: { jobs: {}, outcomes: [] } }));
        return;
      }
      const batch = await admitFinishBatch(d, book, finisherCandidates(job));
      const result = executeFinisherBatch(book, batch, { ...d.finisher, stateRoot: d.stateRoot, now: d.now, hasReceipt: () => null });
      console.log(JSON.stringify({ result }));
    }));
  graph.command('replay').option('--date <yyyymmdd>', 'evidence day', '20261125').option('--json').action((o: { date: string; json?: boolean }) => handle(() => {
    const dir = join(seatState(), 'OP', 'evidence', o.date);
    const cache = new Map<number, string[]>();
    const target = landTarget();
    const files = (pr: number) => {
      if (!cache.has(pr)) {
        const local = target.root ? git(target.root, ['log', 'origin/main', `--grep=(#${pr})`, '-n', '1', '--name-only', '--pretty=format:']) : null;
        const fromGit = local && local.status === 0 ? (local.stdout ?? '').split('\n').map(s => s.trim()).filter(Boolean) : [];
        if (fromGit.length) { cache.set(pr, fromGit); }
        else { try { cache.set(pr, resolveLandPrNow(pr, { repo: target, stateRoot: effectiveInstanceRoot() })?.files ?? []); } catch { cache.set(pr, []); } }
      }
      return cache.get(pr)!;
    };
    const rows = replayDay(dir, files);
    emit(rows, !!o.json, () => replayMarkdown(rows));
  }));
  graph.command('synth').requiredOption('--seat <seat>', 'test seat that receives the shadow cards (never JUD)').option('--json').action((o: { seat: string; json?: boolean }) => handle(async () => {
    if (/^(JUD|OP)$/i.test(o.seat)) throw new Error('synth cards go to a test seat, not JUD/OP');
    const s = synthPrs(); const base = deps();
    const res = await tickLand({ ...base, mode: 'shadow', synthetic: true, cardSeat: o.seat,
      listPrs: async () => s.prs, prNow: async n => s.prs.find(p => p.number === n) ?? null,
      receipt: pr => s.receipts[pr] ?? null, olderReceiptHead: pr => s.older[pr] ?? null,
      focused: r => s.focused[Number(r.dir.split('/')[1])] ?? 'unreadable', security: pr => s.security[pr] ?? [],
      land: async () => { throw new Error('synthetic never lands'); } });
    emit(res, !!o.json, () => res.decisions.map(x => `[synthetic] #${x.pr} ${x.action}${x.cls ? ` ${x.cls}` : ''} · ${x.why}`).join('\n'));
  }));
  // PR-TRIAGE (graphs/triggers/pr-triage.yaml · owner loop:train-manager): count = the KPI sensor (outcome due | idle) · run = one
  // class per open PR and its action. No mode: run acts (policy graphs/policies/pr-aging.yaml triage:).
  const triage = land.command('triage').description('PR triage — every open PR into one class (ready · pregate · incident · close · candidate) · KPI');
  triage.command('count').description('measure green_draft_prs · inactive_prs · open_prs · duplicate_work_pairs (outcome due when one breaches)').option('--json').action((o: { json?: boolean }) => handle(async () => {
    const pol = livePrTriagePolicy();
    if (!pol) throw new Error('pr-triage policy unreadable (graphs/policies/pr-aging.yaml triage:)');
    const d = deps();
    const { kpi, dup, outcome } = await triageCountOnce(d, pol);
    emit({ outcome, kpi, duplicate_work_pairs: dup.pairs, duplicate_groups: dup.groups }, !!o.json, () => `triage count · ${outcome} · green drafts ${kpi.green_draft_prs} · inactive ${kpi.inactive_prs} · open ${kpi.open_prs} · dup pairs ${dup.pairs}${kpi.breaches.length ? ` · breach ${kpi.breaches.join(', ')}` : ''}`);
  }));
  triage.command('run').description('classify open PRs in shards and queue, submit pregate, hand back, close or keep').option('--json').option('--no-fleet', 'skip the fleet step').option('--fleet-now', 'run the fleet step even when not due').action((o: { json?: boolean; fleet?: boolean; fleetNow?: boolean }) => handle(async () => {
    const pol = livePrTriagePolicy();
    if (!pol) throw new Error('pr-triage policy unreadable (graphs/policies/pr-aging.yaml triage:)');
    const seat = process.env.ELANOUS_TRACK ?? landingOwner();
    if (!mayRunLandOps(seat)) throw new Error(`seat ${seat} may not run land ops (pr triage closes and readies PRs)`);
    const d = deps(); const now = d.now();
    const release = acquireLock(d.stateRoot, now.getTime(), undefined, 'pr-triage.lock');
    if (!release) { emit({ outcome: 'ok', skipped: 'another triage run holds the lock' }, !!o.json, () => 'triage run: another run holds the lock'); return; }
    try {
      // PR-STEWARD-ELAN (12-19): the PR steward's tick over the same open set — done drafts ready · RED/FAIL left untouched → one
      // bundled DSP repair mail · abandoned (cell done / newer same-cell PR) close · an open cell's PR is repaired, never aged out.
      const { kpi, r, steward } = await triageRunOnce(d, pol, now, { force: !!o.fleetNow, enabled: o.fleet !== false, started: Date.now() }, prs => triageEffects(d, prs, now),
        undefined, undefined, (inputs, rr, external) => stewardStep(d, inputs, pol, now, new Set(rr.acts.map(a => a.pr)), { ready: external.ready, close: rr.protectedClose }, undefined, new Set(rr.acts.filter(a => a.state === 'closed').map(a => a.pr))));
      try { observeSteward({ stateRoot: d.stateRoot, home: join(d.stateRoot, 'pr-steward'), nowMs: now.getTime(), windowMs: 3_600_000 }); }
      catch { /* observation failure never fails the triage run */ }
      const counts: Record<string, number> = {};
      for (const x of r.ledger) counts[x.cls] = (counts[x.cls] ?? 0) + 1;
      const stewardOut = steward ? { acts: steward.acts, repairMail: steward.repairMail } : { skipped: 'pr-steward policy unreadable or off' };
      emit({ outcome: 'ok', kpi, counts, acts: r.ledger, incidents: r.incidents, steward: stewardOut }, !!o.json, () =>
        [...r.ledger.map(a => `#${a.pr} @${a.head.slice(0, 12)} ${a.cls} ${a.state} · ${a.why}`),
          ...(steward?.acts ?? []).map(a => `steward #${a.pr} ${a.act} ${a.ok ? 'ok' : 'refused'} · ${a.why}`)].join('\n'));
    } finally { release(); }
  }));
  // REPAIR-LANE (landing-heal · 대표 12-01 08:5x «수리 레인 · 새너타이징»): repeated churn refusals · triage class c · stale base →
  // one repair per PR in an isolated worktree (kit/smart-merge repair-lane.ts) · plain push · rework case · board. Live from the first tick.
  // Remote repairs lease test-run slots for the whole merge, focused check and push.
  const repair = land.command('repair').description('Repair lane — bring repeatedly refused / stale PRs onto main by policy (landing-heal)');
  repair.command('run').option('--json').action((o: { json?: boolean }) => handle(async () => {
      const seat = process.env.ELANOUS_TRACK ?? landingOwner();
      if (!mayRunLandOps(seat)) throw new Error(`seat ${seat} may not run land ops (the repair lane pushes to PR branches)`);
      const rl = require('../kit/smart-merge/repair-lane.js') as typeof import('../kit/smart-merge/repair-lane.js');
      const policy = rl.loadRepairPolicy();
      if (!policy) throw new Error('repair-lane policy unreadable (src/kit/smart-merge/policy.yaml repair_lane:)');
      const { repairRun, cachedBehindByMain, readRebuildLandings } = require('../land-graph/repair-run.js') as typeof import('../land-graph/repair-run.js');
      const { parse } = require('yaml') as typeof import('yaml');
      const { refreshPrRebuildBase } = await import('../autopilot/runner.js');
      const { bindsCell, prCellBinding } = await import('../land-graph/cell-link.js');
      const { readBoardPointer } = await import('../ops-dashboard/current-version.js');
      const { listChecklist } = await import('../release-loop/checklist.js');
      const rawRebuild = parse(readFileSync(rl.POLICY_PATH, 'utf8'))?.repair_lane?.rebuild;
      if (typeof rawRebuild?.base !== 'string' || !rawRebuild.base || typeof rawRebuild.seat !== 'string' || !rawRebuild.seat) {
        throw new Error('repair_lane.rebuild requires base and seat');
      }
      // PR-REBUILD-SAY-TARGET-PATHS: the say's path cap and the failed-goal retry ladder (policy.yaml · no literal here) —
      // a missing or malformed value refuses the run (a silently uncapped say or a silently disabled retry is the defect class)
      const { rebuildRetryPolicy } = await import('../autopilot/runner.js');
      const rebuildKnobs = rebuildRetryPolicy(rawRebuild);
      const rebuildPolicy = { base: rawRebuild.base as string, seat: rawRebuild.seat as string, maxTargetPaths: rebuildKnobs.maxTargetPaths, minutes: rebuildKnobs.minutes, substrate: rebuildKnobs.substrate };
      const rebuildRetry = rebuildKnobs.retry;
      const { rebuildQueueOutcome, rebuildFailureReason, fleetRebuildRows } = await import('../autopilot/runner.js');
      const d = deps(); const now = d.now();
      const cfg = readConfig(); const target = landTarget(cfg); const repo = target.root ?? process.cwd();
      const release = acquireLock(d.stateRoot, now.getTime(), undefined, 'repair-lane.lock');
      if (!release) { emit({ outcome: 'ok', skipped: 'another repair run holds the lock' }, !!o.json, () => 'repair run: another run holds the lock'); return; }
      try {
        const llmCap = (await import('../kit/smart-merge/api.js')).loadSmartMergePolicy()?.llmCap;
        const g = gitAt(repo, { timeoutMs: 60_000 });
        const baseRef = `origin/${rebuildPolicy.base}`;
        let main = '';
        let baseRefreshFailure: unknown;
        try { main = refreshPrRebuildBase(g, rebuildPolicy.base); }
        catch (error) { baseRefreshFailure = error; }
        if (policy.mergeOn !== 'remote') sweepStaleSmartDirs({ lockDir: smartMergeLockDir(), repo: g, nowMs: now.getTime() });
        const behindCache = cachedBehindByMain(d.stateRoot, main, head => { if (!main) return null; const c = g(['rev-list', '--count', `${head}..${main}`]); const n = Number(c.stdout.trim()); return c.status === 0 && Number.isFinite(n) ? n : null; });
        const hosts = repairFocusedHosts(policy.focusedRoute);
        // SMART-MERGE-REMOTE ①: the whole repair runs on a room host whose installed eln answers `land repair one --here`
        // (probed once per run · no room defers repair) — the HQ only waits on ssh and records the outcome.
        const { loadLandChecksPolicy } = require('../land-graph/land-checks-remote.js') as typeof import('../land-graph/land-checks-remote.js');
        const remoteDir = (() => { try { return loadLandChecksPolicy().sourceDirs?.[0] ?? null; } catch { return null; } })();
        const handing = new Set<string>();
        const capable = policy.mergeOn === 'remote' && remoteDir ? hosts.filter((h) => {
          const probe = spawnSync('ssh', rl.remoteRepairArgv(h, remoteDir, seat, ['land', 'repair', 'one', '--help'], 10).slice(1), { encoding: 'utf8', timeout: 30_000 });
          if (probe.status === 0 && /--handed\b/u.test(probe.stdout ?? '')) handing.add(h);
          return probe.status === 0 && /--here\b/u.test(probe.stdout ?? '');
        }) : [];
        const gr = await import('../self-implement/gate-remote.js');
        const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
        const { liveRepairHand } = await import('../land-graph/repair-hand.js');
        const { loadFleetConductorPolicy } = await import('../kit/fleet-conductor/graph-nodes.js');
        const pool = policy.mergeOn === 'remote' ? rl.repairPlacement(capable, {
          capacity: h => gr.gateRemoteHostCap(settings, h), dir: remoteDir ?? '', seat,
          hand: liveRepairHand({ repo, dir: remoteDir ?? '', policy: loadFleetConductorPolicy(undefined, d.stateRoot), on: h => handing.has(h),
            stillOpen: t => isPrStillOpenWithLsRemoteFallback({ repo, pr: t.pr, branch: t.branch, head: t.head, stateRoot: d.stateRoot, caller: 'repair-lane:take',
              snapshotState: () => resolveLandPrNow(t.pr, { repo: target, stateRoot: d.stateRoot })?.state ?? null }) }),
          run: argv => spawnLand(argv[0]!, argv.slice(1), { cwd: repo, env: process.env, timeoutMs: 20 * 60_000 }),
        }) : null;
        let r: Awaited<ReturnType<typeof repairRun>>;
        const viewRebuildPr = (n: number) => ghJson(['pr', 'view', String(n), '--json', 'state,headRefOid,baseRefName,title,body,headRefName'], target) as GhPr;
        const rebuildChecks = new Map<number, GhPr>();
        let rebuildBoard: { version: string; items: ReturnType<typeof listChecklist>['items'] } | undefined;
        const boardForRebuild = () => {
          if (!rebuildBoard) {
            const version = readBoardPointer();
            if (!version) throw new Error('current release board unavailable');
            rebuildBoard = { version, items: listChecklist(version).items };
          }
          return rebuildBoard;
        };
        try {
          const prs = await d.listPrs();
          r = await repairRun({ stateRoot: d.stateRoot, now, prs, policy: { ...policy, parallel: pool?.parallel ?? policy.parallel }, incident: d.incident ?? null,
            completedAt: d.now,
            overlap: () => {
              const { liveOverlapMap } = require('../kit/feature-overlap/live.js') as typeof import('../kit/feature-overlap/live.js');
              return liveOverlapMap({ stateRoot: d.stateRoot, repo, gitFree: true, nowMs: now.getTime(),
                openPrs: prs.filter(p => p.state === 'OPEN').map(p => ({ number: p.number, headRefOid: p.head, headRefName: p.headRef,
                  title: p.title, body: p.body, updatedAt: p.updatedAt, isDraft: p.draft, files: p.files.map(path => ({ path })) })) }).map.nodes;
            },
            capsule: async t => {
              const { elanousInvocation } = await import('../instance/spawn-elanous.js');
              const { trainPolicyReader } = await import('../land-graph/train/live.js');
              const inv = elanousInvocation(['land', 'smart-merge', String(t.pr), '--head', t.head, '--branch', t.branch, '--llm', '--json'], { cwd: repo });
              const out = await spawnLand(inv.command, inv.args, { cwd: repo, env: inv.env, timeoutMs: trainPolicyReader(d.stateRoot)().check.timeoutSec * 1000 });
              const res = JSON.parse(out.stdout.trim().split('\n').at(-1) ?? '{}') as SmartRefreshResult;
              const base = { pr: t.pr, head: t.head };
              if (out.status === 0 && (res.result === 'merged' || res.result === 'rebuilt') && res.newHead !== t.head && /^[a-f0-9]{40}$/i.test(res.newHead))
                return { ...base, result: 'repaired', newHead: res.newHead, why: 'Smart merge capsule pushed main' };
              if (res.result === 'up-to-date') return { ...base, result: 'up-to-date', why: 'Already contains main' };
              const retry = ['busy', 'hand-busy', 'head-moved', 'closed'].includes(res.result);
              return { ...base, result: retry ? 'transient' : 'rework', why: smartResultToRefresh(res).why ?? 'Smart merge failed' };
            },
            behind: behindCache.behind,
            classify: (t, semanticOnHead) => {
              // the head must be local for merge-tree — the land graph's prefetch usually has it; fetch only a missing one
              if (g(['cat-file', '-e', `${t.head}^{commit}`], { env: { GIT_NO_LAZY_FETCH: noLazyFetchEnv().GIT_NO_LAZY_FETCH! } }).status !== 0) g(['fetch', '-q', 'origin', `+refs/heads/${t.branch}:refs/remotes/origin/${t.branch}`]);
              return main ? rl.classifyTarget(g, { head: t.head, main, policy, semanticOnHead, ...(llmCap ? { llmCap } : {}) }) : { cls: 'normal', why: 'origin/main unreadable' };
            },
            p0: () => rosterP0Prs(now),
            landCap: () => stageSlots.liveLandSlots()?.cap ?? null,
            resolveMissingBranch: prInfo => resolvePrViaLsRemote(repo, prInfo.number, { hintHead: prInfo.head }),
            repair: async (t, i) => {
              if (pool) {
                const res = await pool.repair(t);
                if (res.result === 'repaired' && res.newHead) {
                  // the HQ re-decides the PR on its new head (the room host never touches HQ state)
                  try {
                    invalidateOpenPrSnapshot(d.stateRoot, { slug: target.slug }, headChange(t.pr, res.newHead, repo));
                    const cur = resolveLandPrNow(t.pr, { repo: target, stateRoot: d.stateRoot });
                    if (cur && cur.head !== res.newHead) return res;
                    const prInfo: PrInfo = cur ?? { number: t.pr, head: res.newHead, base: 'main', draft: false, state: 'OPEN', title: `#${t.pr}`, author: '', files: [], headRef: t.branch };
                    redecideSinglePr(deps(), prInfo, { trigger: 'repair-push' });
                  } catch { /* fail-open: the next tick picks up the new head */ }
                }
                return res;
              }
              const { elanousInvocation } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
              const inv = elanousInvocation(['land', 'repair', 'one', String(t.pr), '--head', t.head, '--branch', t.branch, '--class', t.cls ?? 'normal', '--hosts', rl.hostOrderFor(hosts, i).join(',') || '-'], { cwd: repo });
              const out = await spawnLand(inv.command, inv.args, { cwd: repo, env: inv.env, timeoutMs: 15 * 60_000 }); // Source: worktree merge ⊕ remote focused ≤ ~10 min (gate-remote slot wait 600 s)
              try { return JSON.parse(out.stdout.trim().split('\n').at(-1) ?? '') as import('../kit/smart-merge/repair-lane.js').RepairOutcome; }
              catch { return { pr: t.pr, head: t.head, result: out.status === null ? 'transient' : 'failed', why: `repair child rc ${out.status}: ${(out.stderr || out.stdout).trim().slice(-300)}` }; }
            },
            rebuild: {
              base: rebuildPolicy.base,
              landed: () => {
                let fleet: ReturnType<typeof fleetRebuildRows> = [];
                try { fleet = fleetRebuildRows(d.stateRoot); } catch { /* No fleet evidence. */ }
                const items = boardForRebuild().items;
                // A rebuild sent before the fleet door has no fleet row: its landing is still read from the cell.
                return [...readRebuildLandings(d.stateRoot, boardForRebuild().version), ...prs.flatMap(source => {
                  const correlation = `pr-rebuild:${target.slug ?? repo}#${source.number}`;
                  const binding = prCellBinding(source, items);
                  const cells = [...new Set([...binding.declared, ...binding.title, ...binding.branch])].filter(cell => bindsCell(binding, cell).ok);
                  return fleet.filter(g => g.correlation === correlation && g.goal?.includes(`Rebuild the intent of PR #${source.number} at head ${source.head} on a new branch`) && typeof g.pr === 'number' && g.pr !== source.number)
                    .map(g => ({ pr: g.pr!, cells }));
                })];
              },
              knownCells: () => boardForRebuild().items.map(item => item.id),
              verifyLanding: (cell, n) => {
                const merged = rebuildChecks.get(n) ?? viewRebuildPr(n);
                rebuildChecks.set(n, merged);
                if (merged.state !== 'MERGED' || merged.baseRefName !== rebuildPolicy.base) return false;
                const binding = prCellBinding({ title: merged.title, body: merged.body ?? null, headRef: merged.headRefName ?? null }, boardForRebuild().items);
                if (bindsCell(binding, cell).ok) return true;
                try {
                  return fleetRebuildRows(d.stateRoot).some(g => g.pr === n && prs.some(source =>
                    g.correlation === `pr-rebuild:${target.slug ?? repo}#${source.number}` && g.goal?.includes(`Rebuild the intent of PR #${source.number} at head ${source.head} on a new branch`)
                    && bindsCell(prCellBinding(source, boardForRebuild().items), cell).ok));
                } catch { return false; }
              },
              close: (pr, body) => {
                const current = viewRebuildPr(pr.number);
                if (current.state !== 'OPEN' || current.headRefOid !== pr.head || current.baseRefName !== pr.base
                  || current.title !== pr.title || current.body !== pr.body || current.headRefName !== pr.headRef) return false;
                return d.closePr?.(pr, body).ok ?? false;
              },
              launch: async pr => {
                if (!main) throw baseRefreshFailure ?? new Error(`${baseRef} refresh failed`);
                const current = await d.prNow?.(pr.number);
                if (current?.state !== 'OPEN' || current.head !== pr.head || current.base !== pr.base) throw new Error('PR head changed or unavailable');
                const items = boardForRebuild().items;
                const binding = prCellBinding(pr, items);
                const linked = items.filter(item => item.contract && bindsCell(binding, item.id).ok);
                return queueReviewedPrRebuild(join(getElanousConfigDir(), 'review-results'), { ...pr, ...(linked.length === 1 ? { contract: linked[0]!.contract } : {}) }, { repo: target.slug ?? repo, cwd: repo }, rebuildPolicy, d.stateRoot, { baseCommit: main });
              },
              outcome: id => rebuildQueueOutcome(id, d.stateRoot),
              failureReason: id => rebuildFailureReason(id, d.stateRoot),
              retry: rebuildRetry,
            },
            // REPAIR-LANE-STOP-AFTER-N: one comment per PR·head the lane gave up on (the repair row marks it posted)
            comment: (n, body) => ghRun(['pr', 'comment', String(n), '--body', body], target).ok,
            post: (to, body, opts) => d.post(to, body, opts) });
        } finally { behindCache.flush(); }
        emit(r, !!o.json, () => [rl.repairLaneLine(r.board), `pre-sort ${Object.entries(r.byClass).map(([k, v]) => `${k} ${v}`).join(' · ')} · focused hosts ${hosts.join(',') || 'none'}${r.landAlarm ? ' · ⚠ 착지 슬롯 대기 초과 → GUARDIAN' : ''}`,
          ...r.outcomes.map(x => `#${x.pr} @${x.head.slice(0, 12)} ${x.result} · ${x.why.split('\n')[0]}`),
          ...r.rebuildActions.map(x => `#${x.pr} ${x.action} · ${x.evidence}`)].join('\n'));
      } finally { release(); }
    }));
  // One repair prints one RepairOutcome line. On a room host --here keeps the focused checks with the merge and push.
  repair.command('one <pr>').requiredOption('--head <sha>').requiredOption('--branch <name>').option('--class <cls>').option('--hosts <list>', 'without --class and --hosts: ask the repair lane for this PR (rc 0 asked · 3 already in repair · 4 no repair cell · 5 a cell nobody runs)')
    .option('--here', 'SMART-MERGE-REMOTE: this host is the room host — focused tests run here, the HQ re-decides from the outcome line')
    .option('--handed <main>', 'with --here: HQ put the head and this main commit on this host and will push the result (a host without a GitHub login)')
    .action((pr: string, o: { head: string; branch: string; class?: string; hosts?: string; here?: boolean; handed?: string }) => handle(async () => {
      const seat = process.env.ELANOUS_TRACK ?? landingOwner();
      if (!mayRunLandOps(seat)) throw new Error(`seat ${seat} may not run land ops (the repair lane pushes to PR branches)`);
      const rl = require('../kit/smart-merge/repair-lane.js') as typeof import('../kit/smart-merge/repair-lane.js');
      const policy = rl.loadRepairPolicy();
      if (!policy) throw new Error('repair-lane policy unreadable (src/kit/smart-merge/policy.yaml repair_lane:)');
      if (o.class === undefined && o.hosts === undefined && !o.here) {
        const { requestRepair, REQUEST_EXIT } = await import('../land-graph/repair-request.js');
        const board = repairCellDeps().repairCell!.board();
        if (!board) throw new Error('current release board unreadable');
        const answer = requestRepair({ stateRoot: effectiveInstanceRoot(), pr: Number(pr), head: o.head, branch: o.branch, policy, now: new Date(), openCells: [...board.items!.values()].filter(i => i.status !== 'done').map(i => i.id) });
        console.log(JSON.stringify(answer)); process.exitCode = REQUEST_EXIT[answer.result]; return;
      }
      if (o.class === undefined || o.hosts === undefined) throw new Error('--class and --hosts go together');
      const cls = o.class; const hostList = o.hosts;
      const cfg = readConfig(); const target = landTarget(cfg); const repo = rl.repairCheckout.worked({ here: o.here, cwd: process.cwd(), root: target.root });
      const exec = (argv: readonly string[], cwd: string) => {
        const r = spawnSync(argv[0]!, argv.slice(1), { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
        return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
      };
      const gr = require('../self-implement/gate-remote.js') as typeof import('../self-implement/gate-remote.js');
      const settings = (() => { try { return gr.resolveGateRemoteSettings(getUserConfig().gateRemote); } catch { return gr.resolveGateRemoteSettings(undefined); } })();
      const focused: import('../kit/smart-merge/repair-lane.js').Focused = o.here
        ? rl.focusedHere(repo, exec)
        : rl.remoteFocused(hostList === '-' ? [] : hostList.split(',').filter(Boolean), (host, wt, head, files) => {
        const r = gr.runOnRemote({ repo: wt, host, mirror: settings.mirror, commit: head, argv: ['bun', 'test', `--timeout=${rl.FOCUSED_TEST_MS}`, ...files], hostCap: gr.gateRemoteHostCap(settings, host), timeoutMs: 10 * 60_000 });
        return r.kind === 'ran' ? { kind: 'ran', ok: r.rc === 0, out: `${r.stdout.toString('utf8')}${r.stderr.toString('utf8')}` } : { kind: r.kind, why: r.kind === 'busy' ? `busy ${r.occupied ?? '?'}` : r.reason };
      });
      const n = Number(pr);
      const stateRoot = effectiveInstanceRoot();
      const out = rl.repairPr({ repo, pr: n, head: o.head, branch: o.branch, lockDir: smartMergeLockDir(), ...(o.handed ? { handed: o.handed } : {}),
        onPushAttempt: candidate => process.stderr.write(`repair-push ${n} ${o.head} ${candidate}\n`),
        stillOpen: () => isPrStillOpenWithLsRemoteFallback({
          repo, pr: n, branch: o.branch, head: o.head, stateRoot, caller: 'repair-lane:one',
          snapshotState: () => resolveLandPrNow(n, { repo: target, stateRoot })?.state ?? null,
        }) },
        policy, { exec, focused }, cls === 'mechanical');
      // LAND-DECIDE-INCREMENTAL: immediately re-decide this PR after a repair push so graph status reflects the new head right away.
      if (out.result === 'repaired' && out.newHead && !o.here) {
        try {
          const stateRoot = effectiveInstanceRoot();
          invalidateOpenPrSnapshot(stateRoot, { slug: target.slug }, headChange(n, out.newHead, repo));
          const cur = resolveLandPrNow(n, { repo: target, stateRoot });
          const prInfo: PrInfo = cur
            ? { ...cur, head: out.newHead }
            : { number: n, head: out.newHead, base: 'main', draft: false, state: 'OPEN', title: `#${n}`, author: '', files: [], headRef: o.branch };
          redecideSinglePr(deps(), prInfo, { trigger: 'repair-push' });
        } catch { /* fail-open: repair outcome JSON still stands; next tick picks up the new head */ }
      }
      process.stdout.write(`${JSON.stringify(out)}\n`);
    }));
  // SMART-MERGE capsule / hand entry: rebuild-or-merge one PR onto main with the full ladder (rerere → structural → LLM).
  land.command('smart-merge <pr>').description('Bring a PR branch onto main: stack rebuild after a squash or main merge · conflict ladder · revert guard · plain push')
    .option('--head <sha>', 'expected PR head (default: the PR\'s current head from snapshot / git ls-remote)').option('--branch <name>', 'PR head branch (default: from snapshot / git ls-remote)')
    .option('--parent-heads <shas>', 'comma-separated squash-landed heads that may be inside the branch (default: the last 60 merged PR heads)').option('--llm', 'allow the LLM step for hunks rerere / structural left')
    .option('--dry', 'compute and guard, push nothing').option('--json')
    .action((pr: string, o: { head?: string; branch?: string; parentHeads?: string; llm?: boolean; dry?: boolean; json?: boolean }) => handle(async () => {
      const cfg = readConfig(); const target = landTarget(cfg); const repo = target.root ?? process.cwd();
      const prNum = Number(pr);
      const stateRoot = effectiveInstanceRoot();
      const snapTarget = { slug: target.slug, ...(target.root ? { cwd: target.root } : {}) };
      const caller = o.llm ? 'land-graph-capsule' : 'eln-land-smart-merge';
      const resolved = resolveSmartMergePrTarget({
        repo,
        pr: prNum,
        ...(o.head ? { head: o.head } : {}),
        ...(o.branch ? { branch: o.branch } : {}),
        stateRoot,
        caller,
        snapshotLookup: () => resolveLandPrNow(prNum, { repo: target, stateRoot }),
        staleHint: () => {
          const file = readOpenPrSnapshotFile(stateRoot, snapTarget);
          const hit = file?.prs.find(p => p.number === prNum);
          return hit ? { head: hit.headRefOid, ...(hit.headRefName ? { headRef: hit.headRefName } : {}), ...(hit.state ? { state: hit.state } : {}), ...(hit.isCrossRepository ? { crossRepo: true } : {}) } : null;
        },
      });
      if (!resolved.ok) throw new Error(`#${pr}: ${resolved.why}`);
      const { head, branch } = resolved;
      const given = o.parentHeads ? o.parentHeads.split(',').map(x => x.trim()).filter(Boolean)
        : (() => { try { return [...smartMergeDeps(target).mergedHeads()]; } catch { return []; } })();
      const parentHeads = withDiscoveredParents(repo, prNum, head, given, target);
      const input = { repo, pr: prNum, head, branch, lockDir: smartMergeLockDir(), push: !o.dry, ...(parentHeads.length ? { parentHeads } : {}) };
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const llm = o.llm ? (require('../kit/smart-merge/llm.js') as typeof import('../kit/smart-merge/llm.js')).defaultSmartMergeLlm() : null;
      // SMART-MERGE-ONE ②: both features' context (kit/feature-map · ledgers only) rides the LLM step and the card · fail-open.
      const feature = (() => {
        if (!llm) return null;
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const fm = require('../kit/feature-map/index.js') as typeof import('../kit/feature-map/index.js');
          const block = fm.featureContext(prNum, fm.liveFeatureDeps({ repoRoot: repo }))?.block ?? '';
          return block ? { block } : null;
        } catch { return null; }
      })();
      const r = await smartMergeRefresh({ ...input, ...(llm ? { llm } : {}), ...(feature ? { feature } : {}), caller });
      // LAND-DECIDE-INCREMENTAL: immediately re-decide this PR after a smart-merge push so `eln land graph status` updates to the new head without waiting for a full tick.
      let redecided: ReturnType<typeof redecideSinglePr> | null = null;
      if (!o.dry && (r.result === 'merged' || r.result === 'rebuilt') && 'newHead' in r && r.newHead) {
        try {
          invalidateOpenPrSnapshot(stateRoot, { slug: target.slug }, headChange(prNum, r.newHead, repo));
          const cur = resolveLandPrNow(prNum, { repo: target, stateRoot });
          const prInfo: PrInfo = cur
            ? { ...cur, head: r.newHead }
            : { number: prNum, head: r.newHead, base: 'main', draft: false, state: 'OPEN', title: `#${pr}`, author: '', files: [], headRef: branch };
          redecided = redecideSinglePr(deps(), prInfo, { trigger: o.llm ? 'smart-merge-llm-push' : 'smart-merge-push' });
        } catch { /* fail-open: push already succeeded; next tick still sees the new head */ }
      }
      const out = {
        ...r,
        ...(resolved.source === 'git-ls-remote' ? { refSource: resolved.source, resolvedBranch: branch, resolvedHead: head } : {}),
        ...(redecided ? { redecided } : {}),
      };
      console.log(o.json
        ? JSON.stringify(out)
        : `smart-merge #${pr} ${r.result}${'newHead' in r ? ` → ${r.newHead.slice(0, 12)}` : ''}${resolved.source === 'git-ls-remote' ? ` [ls-remote ${branch}]` : ''}${redecided ? ` · status→${redecided.action}${redecided.cls ? `(${redecided.cls})` : ''} (${redecided.elapsedMs}ms)` : ''}${'why' in r ? ` · ${r.why}` : ''}${'card' in r ? `\n${r.card}` : ''}`);
      if (!['merged', 'rebuilt', 'up-to-date'].includes(r.result)) process.exitCode = 1;
    }));
  // SMART-MERGE-GRAPH (대표 12-04 06:50): the same job as a graph — graphs/land/smart-merge.yaml (known patterns · LLM hunks with both
  // sides' intent · move-aware stale-base · verify · plain push · receipt for the train · autopsy@1 → lesson → card on failure).
  land.command('smart-merge-graph <pr>').description('Bring one PR onto main through graphs/land/smart-merge.yaml (verified merge · plain push · train receipt)')
    .option('--json')
    .action((pr: string, o: { json?: boolean }) => handle(async () => {
      const r = await runWarmSmartMerge(Number(pr));
      console.log(o.json ? JSON.stringify(r) : [
        `smart-merge-graph #${pr} · ${r.outcome} (${r.status}) · ${r.headBefore?.slice(0, 12) ?? '-'} → ${r.headAfter?.slice(0, 12) ?? '-'}${r.state ? ` · ${r.state}` : ''}`,
        ...r.resolutions.map(x => `  ${x.type}${x.brain ? `(${x.brain})` : ''} ${x.path}`),
        ...(r.receiptPath ? [`  receipt ${r.receiptPath}`] : []),
        ...(r.cls ? [`  ${r.cls}${r.autopsy ? ` · autopsy → ${r.autopsy}` : ''}: ${(r.detail ?? '').split('\n')[0]}`] : []),
        `  path ${r.path.join(' → ')}`].join('\n'));
      if (r.outcome !== 'merged' && r.outcome !== 'up-to-date') process.exitCode = 1;
    }));
  land.command('latest-refresh').description('Sync origin/main + open PR heads into local git refs (API 0 · LATEST-LOCAL-GIT-SOURCE)')
    .option('--force', 'bypass refresh_interval_sec cadence').option('--json')
    .action((o: { force?: boolean; json?: boolean }) => handle(() => {
      const cfg = readConfig(); const target = landTarget(cfg);
      const repo = target.root;
      if (!repo || !existsSync(repo)) throw new Error('latest-refresh: local git repo missing (config land.graph.repo)');
      const policy = liveGhGovernorPolicy();
      if (!policy) throw new Error('latest-refresh: gh-governor policy unreadable (graphs/policies/gh-governor.yaml)');
      const stateRoot = effectiveInstanceRoot();
      const prs = openPrsFromSnapshot(target, stateRoot);
      const res = refreshLocalGitLatest({ slug: target.slug, cwd: repo }, {
        stateRoot, repo, now: Date.now, policy, prNumbers: prs.map(p => p.number), ...(o.force ? { force: true } : {}),
      });
      emit(res, !!o.json, () => res.ok
        ? `latest-refresh ok${res.skipped ? ` (${res.skipped})` : ''}${res.recovered ? ' (recovered)' : ''} · main ${(res.state.mainSha ?? '').slice(0, 12)} · prs ${Object.keys(res.state.prHeads).length}${res.missingPrs.length ? ` · missing ${res.missingPrs.join(',')}` : ''}`
        : `latest-refresh fail · ${res.reason}`);
      if (!res.ok) process.exitCode = 1;
    }));
  land.command('hold <pr>').requiredOption('--reason <text>').option('--by <seat>', 'who holds', process.env.ELANOUS_TRACK ?? 'JUD')
    .option('--after <pr>', 'release after PR lands (repeatable)', (v: string, prev: string[]) => [...prev, v], [] as string[])
    .option('--until-review', 'release after a clearing review on the current head')
    .option('--until-new-head <sha>', 'release when PR head differs from <sha>')
    .option('--until <time>', 'release not before ISO timestamp or HH:MM clock time')
    .action((pr: string, o: { reason: string; by: string; after: string[]; untilReview?: boolean; untilNewHead?: string; until?: string }) => handle(() => {
      if (!/^\d+$/.test(pr) || !Number.isSafeInteger(Number(pr)) || Number(pr) <= 0) throw new Error(`invalid PR "${pr}": hold PR number must be a positive integer`);
      const now = new Date();
      const conditions: HoldCondition[] = [];
      for (const raw of o.after) {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid --after PR "${raw}"`);
        conditions.push({ kind: 'after', pr: n });
      }
      if (o.untilReview) conditions.push({ kind: 'review' });
      if (o.untilNewHead !== undefined) {
        const head = o.untilNewHead.trim();
        if (!HOLD_HEAD.test(head)) throw new Error(`invalid --until-new-head "${head}": give 7 to 40 characters of the commit id`);
        conditions.push({ kind: 'new-head', head });
      }
      if (o.until !== undefined) conditions.push({ kind: 'until', at: parseHoldUntil(o.until, now) });
      setHold(deps().stateRoot, Number(pr), o.reason, o.by, now, conditions);
      // TRAIN-HONOR-LAND-HOLD: a mark the lanes will not stop for says so here — never a silent «HOLD» that boards anyway
      const v = holdVerdict({ reason: o.reason, by: o.by });
      const condText = conditions.length ? ` · conditions: ${formatHoldConditions(conditions)}` : '';
      console.log(`HOLD #${pr} · ${o.reason}${condText}${v.block ? '' : ` · ⚠ ${v.ignored ?? 'not binding'} — the land graph and the train do not stop for it`}`);
    }));
  // LAND-TRAIN-HOLD-REVIEW-REQUIRED: a CROWN / OP waiver of an over-strict review FAIL for exactly one head (policy waiver.actors).
  // The waiving seat is the calling seat (ELANOUS_TRACK) — no --by, no default: a hand seat cannot sign as OP.
  // Break-glass only (대표 16:37 «터미널에서 애시당초 CLI 로 트리거하지 않게»): the normal path is the Telegram decision card the land
  // graph raises by itself. --reason is optional: without it the AI reason node drafts it (template when the AI fails · hard timeout).
  land.command('waive-review <pr>').description('Break-glass CROWN waiver of a review FAIL for one head (normal path: the decision card)')
    .requiredOption('--head <sha>', 'full 40-hex head the waiver covers').option('--reason <text>', 'custom reason (capsule-refusal: <reason> overrides a capsule hold; default: AI-drafted)')
    .action((pr: string, o: { head: string; reason?: string }) => handle(async () => {
      // Verified identity only (proxy-identity.ts — env / cwd are self-declared and never proof): a person's own terminal
      // (stdin TTY · no agent runtime among the ancestors) signs as CROWN; the verified CLAUDE-OP proxy session (grant bound to
      // its process · audited · noticed to OP) signs as OP. Any other caller — an LLM seat exporting ELANOUS_TRACK=OP — is refused.
      const proxy = require('../proxy/proxy-identity.js') as typeof import('../proxy/proxy-identity.js');
      // An explicit capsule reason uses the existing break-glass door, but never creates a review waiver.
      if (o.reason?.startsWith('capsule-refusal:')) {
        const terminal = proxy.humanTerminalPreflight({ selfPid: process.pid, stdinIsTTY: process.stdin.isTTY === true, lookup: proxy.defaultProcLookup(), meta: proxy.defaultProcMeta(), command: 'land waive-review' });
        if (!terminal.ok) throw new Error(`${terminal.line} · a person must authorize the capsule override`);
        const reason = o.reason.slice('capsule-refusal:'.length).trim();
        const d = deps();
        const current = await d.prNow(Number(pr)).catch(() => null);
        if (!current || current.state !== 'OPEN' || current.head !== o.head || !current.body?.includes('workspace-requires-child-harness: subagent result not exported'))
          throw new Error('current open PR and exact capsule refusal head could not be verified');
        const { recordCapsuleOverride } = await import('../land-graph/capsule-refusal.js');
        recordCapsuleOverride(d.stateRoot, Number(pr), o.head, reason, 'CROWN');
        console.log(`CAPSULE-OVERRIDE #${pr}@${o.head.slice(0, 12)} by CROWN · ${reason}`);
        return;
      }
      const target = `#${pr}@${o.head.slice(0, 12)}`;
      let by: string;
      const claimed = (process.env.ELANOUS_TRACK ?? '').trim().toUpperCase();
      if (claimed === proxy.PROXY_PRINCIPAL) {
        const r = proxy.resolveProxyActor({ claimed, op: 'land-waive-review', target });
        if (r.kind !== 'proxy') throw new Error(r.kind === 'refused' ? r.line : 'waive-review: proxy not verified');
        by = r.actor;
      } else {
        const t = proxy.humanTerminalPreflight({ selfPid: process.pid, stdinIsTTY: process.stdin.isTTY === true, lookup: proxy.defaultProcLookup(), meta: proxy.defaultProcMeta(), command: 'land graph waive-review' });
        if (!t.ok) throw new Error(`${t.line} · a seat asks CROWN or the verified CLAUDE-OP session to waive`);
        by = 'CROWN';
      }
      const rw = require('../land-graph/review-waiver.js') as typeof import('../land-graph/review-waiver.js');
      const r = await rw.resolveWaiverReason(o.reason, async () => {
        const d = deps();
        const ports = liveReviewWaiverPorts(d);
        const policy = rw.loadReviewWaiverPolicy();
        const p = await d.prNow(Number(pr)).catch(() => null);
        const review = (() => { try { return ports.review(Number(pr), o.head); } catch { return null; } })();
        return rw.draftAiReason({ pr: Number(pr), title: p?.title ?? `#${pr}`, securityFindings: review?.securityFindings ?? [], mustFix: review?.mustFix ?? [], rationale: null,
          diffStats: p ? ports.diffStats(p) : null }, policy, ports.callLLM ?? null, { root: join(d.stateRoot, 'land-graph', 'review-waiver-reason-runs') });
      });
      if (r.reasonSource !== 'custom') console.log(`${r.reasonSource === 'ai' ? 'AI reason' : 'Template reason (AI unavailable)'}: ${r.reason}`);
      // writeReviewWaiver still checks the signer against the policy's actors (land-review-hold.yaml waiver.actors).
      // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the signature names the FAILs on file as it signs (`answers`) — this head's ⊕ the head its
      // blocking FAIL was carried from (#46778 r3 · rw.signedFailKeys) · a FAIL stored after it (or a recurrence on another head) needs a
      // new signature · the PR moved past --head = this head's FAILs only.
      const answers = await (async () => {
        try {
          const d = deps(); const ports = liveReviewWaiverPorts(d);
          const now = await d.prNow(Number(pr)).catch(() => null);
          return now && now.head === o.head ? rw.signedFailKeys(ports, now) : [...(ports.failKeys?.(Number(pr), [o.head]) ?? [])];
        } catch { return []; }
      })();
      const row = writeReviewWaiver(deps().stateRoot, loadReviewHoldPolicy(), { pr: Number(pr), head: o.head, by, reason: r.reason, via: 'tty', reasonSource: r.reasonSource, ...(r.aiDraft ? { aiDraft: r.aiDraft } : {}), ...(answers.length ? { answers } : {}) });
      console.log(`REVIEW-WAIVED #${pr}@${row.head.slice(0, 12)} by ${row.by} · ${row.reason} (reason: ${r.reasonSource})`);
    }));
  // REVIEW-WAIVER-OWN-TICK (대표 12-06): the review waiver's own short tick (graphs/triggers/review-waiver.yaml) · its stale watch
  // (graphs/triggers/review-waiver-stale-absent.yaml · one channel line on loop:train-manager per stale episode · no mail) · status.
  const rw = land.command('review-waiver').description('Review waiver delegation — its own short tick, stale watch and status (REVIEW-WAIVER-OWN-TICK)');
  rw.command('tick').description('Run the review-waiver graph once (FAIL-reviewed PRs only) and record the run (land-graph/review-waiver-tick.json)')
    .option('--json', 'one JSON line').option('--only-waiver', 'Skip the work that rides on this tick (Windows receipts, goal walks, review wakes): the land tick starts it this way')
    .action((o: { json?: boolean; onlyWaiver?: boolean }) => handle(async () => {
      const d = deps();
      const { runReviewWaiverTick } = await import('../land-graph/review-waiver-tick.js');
      const { channelPort } = await import('../land-steward/cli.js');
      // The idle brain worker would keep this process up after its report (12-22: 146 s of a 360 s run · its schedule slot held).
      const { result, row } = await runReviewWaiverTick(liveReviewWaiverPorts(d), { channel: channelPort(d.stateRoot) })
        .finally(async () => (await import('../llm/acp-llm/route.js')).disposeAcpBrainPools().catch(() => { /* the exit hook reaps it */ }));
      // Existing review-waiver trigger. A bounded one-shot child keeps SSH off the review clock.
      if (!o.onlyWaiver && d.mode === 'live' && !d.synthetic && process.argv[1] &&
          ((await import('../land-graph/machine-live.js')).bundlesCanMove({ root: d.stateRoot, store: liveWinStore(d.stateRoot) }) ||
           (await import('../land-graph/win-receipt-runner.js')).pendingWindows(d.stateRoot).size)) {
        const child = spawn(process.execPath, [process.argv[1], '--config-dir', getElanousConfigDir(), 'land', 'win-receipt', 'run', '--once'],
          { detached: true, stdio: 'ignore' });
        child.on('error', () => console.error('win-receipt-runner: spawn')).unref();
      }
      // GOAL-WALKS-START: the same tick gives fleet PRs their run of goal-to-main.yaml. The fleet's refill does it too, and comes round sooner.
      if (!o.onlyWaiver) await startOpenPrWalks(d);
      // LAND-GRAPH-NOSPIN-WAKE-ON-REVIEW: the review loop's short tick also wakes nospin PRs whose review arrived (fail-open).
      if (!o.onlyWaiver) try { await wakeNospinOnce(); } catch { /* the next tick retries · the full land tick re-decides through its fingerprint */ }
      const outcome = result.status === 'done' || result.status === 'locked' ? 'ok' : 'fail';
      console.log(o.json ? JSON.stringify({ outcome, status: result.status, recorded: !!row, line: row?.line ?? null, timing: result.timing ?? null, lockHeld: result.lockHeld ?? null })
        : `review-waiver ${result.status}${row?.line ? ` · ${row.line}` : ''}`);
    }));
  rw.command('watch').description('Stale watch: no completed run within run.stale_alarm_min → one channel line on loop:train-manager per episode')
    .option('--json', 'one JSON line').action((o: { json?: boolean }) => handle(async () => {
      const d = deps();
      const { watchReviewWaiver } = await import('../land-graph/review-waiver-tick.js');
      const { loadReviewWaiverPolicy } = await import('../land-graph/review-waiver.js');
      const { channelPort } = await import('../land-steward/cli.js');
      const r = watchReviewWaiver(d.stateRoot, loadReviewWaiverPolicy(), d.now(), channelPort(d.stateRoot));
      console.log(o.json ? JSON.stringify({ outcome: 'ok', ...r }) : `review-waiver ${r.stale ? 'STALE' : 'fresh'} · age ${r.ageMin ?? '-'}m${r.alarmed ? ' · alarm posted' : ''}${r.recovered ? ' · recovery posted' : ''}`);
    }));
  // TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ④: the review-reject repair owner's attempt ledger → «자동 수리 성공 n/m» (read only).
  rw.command('repair-kpi').description('Review-reject auto repair: pushed / finished launches ⊕ re-review verdicts (land-graph/review-reject-owner attempts ledger)')
    .option('--since <iso>', 'launches at or after this time').option('--json', 'one JSON line')
    .action((o: { since?: string; json?: boolean }) => handle(async () => {
      const d = deps();
      const { loadRepairOwnerPolicy, readRepairLedger, repairKpi, repairLedgerPath } = await import('../land-graph/review-reject-owner.js');
      const k = repairKpi(readRepairLedger(repairLedgerPath(d.stateRoot, loadRepairOwnerPolicy())), o.since);
      console.log(o.json ? JSON.stringify(k) : k.line);
    }));
  rw.command('status').description('Last completed run · KPI review_waiver_decision_age_min').option('--json', 'one JSON line')
    .action((o: { json?: boolean }) => handle(async () => {
      const d = deps();
      const { readReviewWaiverAttempt, readReviewWaiverTick, reviewWaiverStale } = await import('../land-graph/review-waiver-tick.js');
      const { loadReviewWaiverPolicy } = await import('../land-graph/review-waiver.js');
      const row = readReviewWaiverTick(d.stateRoot);
      const st = reviewWaiverStale(d.stateRoot, loadReviewWaiverPolicy(), d.now());
      const attempt = readReviewWaiverAttempt(d.stateRoot);
      console.log(o.json ? JSON.stringify({ review_waiver_decision_age_min: st.ageMin, stale: st.stale, last: row, lastAttempt: attempt })
        : `review_waiver_decision_age_min ${st.ageMin ?? '-'}${st.stale ? ' (STALE)' : ''} · last ${row ? `${row.completedAt} ${row.by} ${row.status} · ${row.line || '—'}` : 'never'}${attempt ? ` · last attempt ${attempt.at} ${attempt.status}: ${attempt.why}` : ''}`);
    }));
  // LAND-TRAIN-HOLD-REVIEW-REQUIRED: the one admission door for any lander outside the land graph / train (seat scripts call it
  // before landing): rc 0 = admitted · rc 3 = refused (held · review FAIL · review required) · rc 1 = unreadable.
  land.command('review-gate <pr>').option('--json', 'one JSON line')
    .action((n: string, o: { json?: boolean }) => handle(async () => {
      // REVIEW-ONE-READER-PR-LAND: the same read `pr land`'s review evidence asks (src/land-graph/review-gate-live.ts).
      const r = await liveReviewGate(Number(n));
      if (!r) throw new Error(`review-gate: #${n} unreadable`);
      const pr = r.pr; const landed = r.answer();
      if (landed) {
        console.log(o.json ? JSON.stringify({ pr: pr.number, head: pr.head, ...landed }) : `REVIEW-GATE #${pr.number} ALREADY LANDED · ${landed.mergeSha}`);
        process.exitCode = 3; // Terminal observation, not permission to land.
        return;
      }
      const a = r.admission();
      if (!a) throw new Error('Receipt review information could not be verified');
      console.log(o.json ? JSON.stringify({ pr: pr.number, head: pr.head, ...a }) : `REVIEW-GATE #${pr.number}@${pr.head.slice(0, 12)} ${a.admit ? 'ADMIT' : `REFUSE ${a.cls}`} · ${a.why}`);
      if (!a.admit) process.exitCode = 3;
    }));
  const goalLine = (r: import('../land-graph/goal-flow/live.js').ShadowResult, json?: boolean) => {
    console.log(json ? JSON.stringify(r) : `GOAL-TO-MAIN #${r.pr}@${r.head.slice(0, 12)} ${r.green ? 'GREEN' : `RED ${r.code}`} · ${r.why}\n${r.steps.map(x => `  ${x.node} ${x.outcome} ${x.sec}s${x.code ? ` · ${x.code}` : ''}${x.rev !== undefined ? ` · rev ${x.rev}` : ''}${x.brain ? ` · ${x.brain}` : ''}${x.changed ? ` · ${x.changed}` : ''}`).join('\n')}`);
    if (!r.green) process.exitCode = 3;
  };
  land.command('goal-shadow <pr>').description('Walk one PR through every landing gate as a graph; repairs nothing, merges nothing')
    .option('--replay <file>', 'judge a past head again from its cheap-check row {head, main, failures}').option('--started-by <name>', 'the part of the system that starts this; absent = a person').option('--json')
    .action((n: string, o: { replay?: string; startedBy?: string; json?: boolean }) => handle(async () => {
      const { shadowGoal } = await import('../land-graph/goal-flow/live.js');
      goalLine(await shadowGoal(deps().stateRoot, process.cwd(), Number(n), o.replay ? JSON.parse(readFileSync(o.replay, 'utf8')) : undefined, o.startedBy), o.json);
    }));
  land.command('self-check').description('Run the evidence of this change without the change: its scene must be green, and red after each cut line (run it on a server that may run tests)')
    .option('--file <self-check.json>', 'the evidence: run, cuts, none, callers', 'self-check.json').option('--base <commit>', 'where the change starts (default: merge-base with origin/main)')
    .option('--pr <n>', 'the pull request of this head').option('--out <folder>', 'leave the head-receipt@1 here (needed for a run)').option('--callers', 'only list the places that use an edited function').option('--ask', 'only print what the evidence must hold').option('--json')
    .action((o: { file: string; base?: string; pr?: string; out?: string; callers?: boolean; ask?: boolean; json?: boolean }) => handle(async () => {
      const { callersHere, selfCheckHere } = await import('../worker/self-check-here.js');
      if (o.ask) { console.log((await import('../worker/self-check.js')).selfCheckInstruction(process.cwd())); return; }
      if (o.callers) { const at = callersHere(process.cwd(), o.base); console.log(o.json ? JSON.stringify(at) : at.map(c => `"${c.at}" uses ${c.uses.join(', ')}`).join('\n') || 'No other place uses an edited function.'); return; }
      if (!o.out) throw new Error('--out <folder> is needed: the receipt of a passed check goes there');
      const r = await selfCheckHere({ cwd: process.cwd(), file: o.file, out: o.out, ...(o.base ? { base: o.base } : {}), ...(o.pr ? { pr: Number(o.pr) } : {}) });
      console.log(o.json ? JSON.stringify(r) : r.no ?? [r.report, r.why].filter(Boolean).join('\n'));
      if (r.no !== null) process.exitCode = 3;
    }));
  land.command('goal-run').description('Take one goal from the fleet to main as a graph; the landing itself stays with the train or a person')
    .option('--goal <file>', 'goal text; the fleet picks host and body').option('--pr <n>', 'start from this open PR').option('--repair', 'let a refusal start a repair body').option('--started-by <name>', 'the part of the system that starts this; absent = a person').option('--json')
    .action((o: { goal?: string; pr?: string; repair?: boolean; startedBy?: string; json?: boolean }) => handle(async () => {
      const { runGoal } = await import('../land-graph/goal-flow/live.js');
      goalLine(await runGoal(deps().stateRoot, process.cwd(), { ...(o.goal ? { goal: readFileSync(o.goal, 'utf8') } : {}), ...(o.pr ? { pr: Number(o.pr) } : {}), ...(o.startedBy ? { startedBy: o.startedBy } : {}) }, !!o.repair), o.json);
    }));
  land.command('unhold <pr>').action((pr: string) => handle(() => {
    const claimed = (process.env.ELANOUS_TRACK ?? '').trim().toUpperCase();
    if (claimed === 'CLAUDE-OP') {
      const { resolveProxyActor, auditProxyRefusal } = require('../proxy/proxy-identity.js') as typeof import('../proxy/proxy-identity.js');
      const hold = readHolds(deps().stateRoot)[String(Number(pr))];
      if (hold && /^JUD/i.test(hold.by.trim())) {
        auditProxyRefusal('land-unhold', `#${pr}`, 'jud-hold');
        throw new Error(`land unhold: #${pr} is held by ${hold.by} (JUD veto) — the proxy never lifts a JUD hold`);
      }
      const r = resolveProxyActor({ claimed, op: 'land-unhold', target: `#${pr}` });
      if (r.kind === 'refused') throw new Error(r.line);
    }
    // Check the current owner under the same lock as deletion, including after a concurrent replacement.
    const actor = claimed === 'CLAUDE-OP' ? 'OP' : (process.env.ELANOUS_TRACK === undefined ? 'JUD' : claimed);
    const cleared = clearHold(deps().stateRoot, Number(pr), h => {
      if (!actor || h.by.trim().toUpperCase() !== actor) throw new Error(`land unhold: #${pr} is held by ${h.by} — only ${h.by} ends that hold`);
      return true;
    });
    const { inheritedHold, noteLetGo } = require('../land-graph/inherited-hold.js') as typeof import('../land-graph/inherited-hold.js');
    const from = () => inheritedHold(deps().stateRoot, { number: Number(pr) }, readHolds(deps().stateRoot), h => !!holdVerdict(h).block);
    const had = from();
    if (actor && (cleared || had)) noteLetGo(deps().stateRoot, Number(pr), actor);
    const still = from();
    console.log(`${cleared || (had && !still) ? `unhold #${pr}` : had ? `#${pr} is not let go` : `#${pr} was not held`}${still ? ` · ${still}: only that holder ends it` : had ? ` · with it: ${had}` : ''}`);
  }));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('./land-rail-watch-cli.js') as typeof import('./land-rail-watch-cli.js')).registerRailWatch(land);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('../land-steward/cli.js') as typeof import('../land-steward/cli.js')).registerStewardCommands(land, deps);
}

/**
 * LAND-REVIEW-WAIVER-DELEGATION (0.4.6 P0 · 대표 12-05 15:31): the live ports of graphs/land/review-waiver.yaml (src/land-graph/
 * review-waiver.ts) over the land deps of this tick — the same review admission, receipts and review reader the land graph uses ·
 * PR comments through the governed gh door (only for FAILs a rationale can still decide) · the decision ledger of the operating
 * state root (the Telegram card service reads the same ledger) · 대표 = the Telegram decision owner of the user config.
 */
/** The AI reason's LLM (graphs/land/review-waiver-reason.yaml): the brain door (role-llm agentVoiceLlm) on the policy's `ai.brain`
 *  grade — declared brain only, never the conversational fallback · null = no route (template reasons). */
function reviewWaiverReasonLlm(): ((prompt: string) => Promise<string>) | null {
  try {
    const { loadReviewWaiverPolicy } = require('../land-graph/review-waiver.js') as typeof import('../land-graph/review-waiver.js');
    const rl = require('../loop-agent/role-llm.js') as typeof import('../loop-agent/role-llm.js');
    const p = loadReviewWaiverPolicy();
    const llm = rl.agentVoiceLlm({ id: 'train-manager', voice: { role: 'coordinator', model: p.ai.brain } },
      { site: 'review-waiver-reason', timeoutMs: p.ai.timeoutMs, declaredModelOnly: true, purpose: 'brain' }).llm;
    if (!llm) return null;
    return async (prompt) => (await llm.complete('You write short, factual reasons for review waivers. Answer exactly in the requested JSON.', prompt)).text;
  } catch { return null; }
}

/** DELEGATION-SEC4-EDGE: the independent security-4 check's LLM on one brain (security4_rule.check.brain_by_reviewer_family) —
 *  declared brain only · the answer carries the model that answered (the check refuses a same-family / forbidden-family answer). */
function reviewWaiverSec4Llm(site = 'review-waiver-sec4-check', system = 'You are an independent security reviewer. Answer exactly in the requested JSON.'): import('../land-graph/review-waiver.js').Sec4Llm {
  return (brain) => {
    try {
      const { loadReviewWaiverPolicy } = require('../land-graph/review-waiver.js') as typeof import('../land-graph/review-waiver.js');
      const rl = require('../loop-agent/role-llm.js') as typeof import('../loop-agent/role-llm.js');
      const p = loadReviewWaiverPolicy();
      const llm = rl.agentVoiceLlm({ id: 'train-manager', voice: { role: 'coordinator', model: brain } },
        { site, timeoutMs: p.security4Rule?.check.timeoutMs ?? p.ai.timeoutMs, declaredModelOnly: true, purpose: 'brain' }).llm;
      if (!llm) return null;
      return async (prompt) => {
        const r = await llm.complete(system, prompt);
        return { text: r.text, model: r.model };
      };
    } catch { return null; }
  };
}

export function routeRepairConflict(d: LandDeps, repoCwd: string, pr: PrInfo): void {
  const release = acquireLock(d.stateRoot, Date.now());
  if (!release) return;
  const line = acquireLock(d.stateRoot, Date.now(), undefined, 'head-moves-tick.lock'); // HEAD_MOVE_LOCK: the short clock is at work now, and it takes this one too
  try {
    const desk = d.finisherDesk;
    if (!line || !desk?.submitHeadMove || !desk.headMoves) return;
    const moving = new Set(desk.headMoves());
    const busy = new Set(desk.open());
    const main = git(repoCwd, ['rev-parse', '--verify', 'refs/remotes/origin/main'], 30_000);
    const mainSha = main.status === 0 && /^[0-9a-f]{40}$/.test(main.stdout.trim()) ? main.stdout.trim() : null;
    const { queueHeadMoves } = require('../land-graph/smart-merge/head-move.js') as typeof import('../land-graph/smart-merge/head-move.js');
    queueHeadMoves(d.stateRoot, [pr], d.now().getTime(), moving,
      p => busy.has(p.number) || !!vetoFor(d, readHolds(d.stateRoot), p), desk.submitHeadMove, mainSha);
  } finally { line?.(); release(); }
}

export function liveReviewWaiverPorts(d: LandDeps): import('../land-graph/review-waiver.js').ReviewWaiverPorts {
  const target = landTarget(readConfig());
  const repoCwd = target.root ?? process.cwd();
  const reviewDir = join(getElanousConfigDir(), 'review-results');
  const hold = () => liveReviewHoldFor(d.stateRoot, dirname(reviewDir), repoCwd);
  const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
  const ledger = new DecisionLedger();
  const { createReviewIndex, reviewFailKeys } = require('../land-graph/review-hold.js') as typeof import('../land-graph/review-hold.js');
  const reviewIndex = createReviewIndex(dirname(reviewDir), (r) => (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).acceptReviewRecord(r).ok);
  const { security4Hits } = require('../judge-butler/done-when.js') as typeof import('../judge-butler/done-when.js');
  const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
  return {
    callLLM: reviewWaiverReasonLlm(),
    sec4Llm: reviewWaiverSec4Llm(),
    // OP 12-14 20:5x: the hand door's «same claim as an r1 core» overlap (graphs/policies/review-r1-eval.yaml · REVIEW-TRIAGE-AT-HAND-DOOR)
    // — absent until that door ships = no r1 comparison (no r1Eval rows exist without it either).
    r1ClaimOverlap: () => {
      try {
        const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'policies', 'review-r1-eval.yaml'), 'utf8')) as { regression_overlap?: unknown } | null;
        return typeof doc?.regression_overlap === 'number' ? doc.regression_overlap : null;
      } catch { return null; }
    },
    notice: (to, text, correlationId) => d.post(to, text, { kind: 'event', correlationId }),
    now: () => d.now(),
    stateRoot: d.stateRoot,
    listPrs: () => d.listPrs(),
    admission: (pr) => hold().admission(pr, d.receipt(pr.number, pr.head)?.dir ?? null, null),
    // REVIEW-WAIVER-COLLECT-PREFILTER: the same review index and FAIL verdicts the admission reads (cached on the ledger's size ⊕ mtime).
    // REVIEW-WAIVER-BUDGET: what the admission reads besides the receipt (head ⊕ reviews ⊕ waivers fingerprint) — the cache key.
    admissionKey: (pr) => `${pr.head}|${hold().fp(pr)}`,
    hasFail: (pr) => { const fails = loadReviewHoldPolicy().failVerdicts; return reviewIndex(pr).some(r => fails.includes(r.verdict.toLowerCase())); },
    // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the FAILs a CROWN signature adjudicates (its `answers`) — the same index the admission reads.
    failKeys: (pr, heads) => reviewFailKeys(pr, reviewIndex(pr), loadReviewHoldPolicy().failVerdicts, heads),
    // REVIEW-WAIVER-COLLECT-THROUGHPUT: the land lane queue (the same file the train intake reads) and the newest FAIL of the review index.
    laneLines: () => readFileSync(join(landHome(d.stateRoot), 'train', 'hq-lane.queue'), 'utf8').split('\n'),
    lastFailAt: (pr) => { const fails = loadReviewHoldPolicy().failVerdicts; return reviewIndex(pr).filter(r => fails.includes(r.verdict.toLowerCase())).map(r => r.at).filter(a => Number.isFinite(Date.parse(a))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null; },
    pregate(pr) {
      const r = d.receipt(pr.number, pr.head);
      if (!r) return null;
      if (r.red) return { status: 'RED', head: r.head, carried: !!r.reusedFrom };
      const j = readJsonFile(join(r.dir, 'receipt.json'));
      // `carried` = the receipt stands for this head by PR-own diff identity (reusedFrom) — another head's receipt without it never counts.
      if (r.head !== pr.head && !r.reusedFrom) return { status: 'OTHER-HEAD', head: r.head, carried: false };
      return { status: typeof j?.status === 'string' ? j.status : 'UNREADABLE', head: r.head, carried: !!r.reusedFrom };
    },
    review(pr, failHead) {
      const t = readTerraReview(reviewDir, pr, failHead);
      if (!t) return null;
      const fail = reviewIndex(pr).filter(x => x.head === failHead && x.verdict.toLowerCase() === 'fail').at(-1);
      const legacy = d.security(pr, failHead);
      return { securityFindings: [...new Set([...t.securityFindings, ...legacy])], mustFix: [...(t.mustFix ?? [])], reviewer: fail?.reviewer ?? '?', failAt: fail?.at || null };
    },
    securityPathContact: (pr) => security4Hits([...pr.files]).length > 0,
    // SECURITY-PRE-LAND-GATE-REMOVE: the one switch (graphs/policies/security-review.yaml) — post-land = no pre-land security card.
    securityPostLand: () => (require('../land-graph/security-review-policy.js') as typeof import('../land-graph/security-review-policy.js')).liveSecurityReviewState(new Date()).advisory,
    // REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE: the residual terra findings are classified by policy (core blocks · the rest is delegated).
    reviewTriagePolicy: () => (require('../land-graph/review-finding-triage.js') as typeof import('../land-graph/review-finding-triage.js')).tryLoadReviewTriagePolicy(),
    // 대표 12-13 «코어 C 줄의 정합성을 깨면 must · 엣지는 거절»: the C / E / U lines of the PR's cell on the board in play.
    contractOf: (() => {
      let cache: { at: number; items: import('../release-loop/checklist.js').ChecklistItem[] } | null = null;
      return (pr: PrInfo) => {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
        const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
        const { matchCell } = require('../land-graph/cell-link.js') as typeof import('../land-graph/cell-link.js');
        /* eslint-enable @typescript-eslint/no-require-imports */
        if (!cache || Date.now() - cache.at > 60_000) { const v = readBoardPointer(); cache = { at: Date.now(), items: v ? listChecklist(v).items : [] }; }
        const m = matchCell(pr, cache.items); const k = m ? cache.items.find(i => i.id === m.id)?.contract : undefined;
        return k ? { core: k.core.map(x => x.claim), edges: [...k.edges.map(x => x.case), ...(k.universe ?? []).map(x => x.event)] } : null;
      };
    })(),
    async comments(pr) {
      if (!target.slug) throw new Error('land repo slug unknown');
      // Every page (a rationale written after the 100th comment still counts).
      const rows = readIssueCommentRows(target.slug, pr, { bin: gh(), timeoutMs: 60_000 }) as Array<{ body?: unknown; created_at?: unknown; html_url?: unknown; user?: { login?: unknown } }>;
      return rows.flatMap(c => typeof c.body === 'string' && typeof c.created_at === 'string'
        ? [{ text: c.body, at: c.created_at, author: String(c.user?.login ?? '?'), ...(typeof c.html_url === 'string' ? { url: c.html_url } : {}) }] : []);
    },
    async comment(pr, body) {
      if (!target.slug) return false;
      const { runGh } = require('../decisions/decision-cards.js') as typeof import('../decisions/decision-cards.js');
      return (await runGh(['pr', 'comment', String(pr), '--repo', target.slug, '--body-file', '-'], body)) === 0;
    },
    async prState(pr) { return (await d.prNow(pr).catch(() => null))?.state ?? null; },
    async prNow(pr) { return (await d.prNow(pr).catch(() => null)) ?? null; },
    // REVIEW-WAIVER-FRESH-HEAD: dispositions keyed by the PR-own diff (the one identity door) when identity.disposition_key = own-diff.
    ownDiffId: (_pr, head) => { try { return loadReceiptIdentityPolicy().dispositionKey === 'own-diff' ? landReceiptIdentity(d.stateRoot, repoCwd).ownDiffId(head) : null; } catch { return null; } },
    prUrl: (pr) => (target.slug ? `https://github.com/${target.slug}/pull/${pr}` : null),
    diffStats(pr) {
      const r = git(repoCwd, ['diff', '--shortstat', `origin/main...${pr.head}`], 30_000);
      return r.status === 0 && (r.stdout ?? '').trim() ? (r.stdout ?? '').trim() : null;
    },
    ledger,
    cardMessage(id) {
      const state = readJsonFile(join(dirname(ledger.path), 'cards-telegram.json')) as { cards?: Record<string, { refs?: Array<{ message?: unknown }> }> } | null;
      const m = state?.cards?.[id]?.refs?.[0]?.message;
      return typeof m === 'string' || typeof m === 'number' ? String(m) : null;
    },
    cardStatus(id, line) {
      const { appendCardStatus } = require('../decisions/decision-cards.js') as typeof import('../decisions/decision-cards.js');
      appendCardStatus(dirname(dirname(ledger.path)), id, line);
    },
    crownIds() {
      const { telegramDecisionOwner } = require('../decisions/telegram-decision-cards.js') as typeof import('../decisions/telegram-decision-cards.js');
      const owner = telegramDecisionOwner(getUserConfig());
      return owner ? [owner] : [];
    },
    async sendBack(pr, head, reason, findings, decisionId, o) {
      const body = `[기차 매니저 · 리뷰 면제 거절] #${pr.number}@${head.slice(0, 12)} «${pr.title}» — 대표가 면제를 거절했습니다(결정 ${decisionId}).\n사유: ${reason}\n아래 지적을 고쳐 새 head 로 pregate → 리뷰를 다시 받으세요.\n${findings.map(f => `- ${f}`).join('\n') || '- (지적 원문은 리뷰 원장)'}`;
      let mailed = false;
      if (o.mail) { try { d.post(pr.author || landingOwner(), body, { kind: 'request', correlationId: `review-waiver:${pr.number}:${head.slice(0, 12)}` }); mailed = true; } catch { mailed = false; } }
      // No repo slug = no comment went out (never reported as delivered · retried next tick).
      const commented = !o.comment || (target.slug ? await this.comment(pr.number, body) : false);
      return { mailed, commented };
    },
    async digest(text, kind) {
      const { sendTelegramReport } = await import('../telegram-report.js');
      return sendTelegramReport(getUserConfig(), text, { markdown: false, kind });
    },
    event: (row) => { try { debug.log('land.review-waiver', String(row.event ?? 'event'), row); } catch { /* observation only */ } },
    // REVIEW-REJECT-AUTO-REPAIR-OWNER: a core-returned PR whose author is gone → a repair owner (fleet batch door · PR card row).
    repairOwner: { ...(require('../land-graph/review-reject-owner-live.js') as typeof import('../land-graph/review-reject-owner-live.js')).liveRepairOwnerPorts({
      stateRoot: d.stateRoot, repoCwd, slug: target.slug ?? null,
      // The card row is keyed by the patch id the receipt rows carry. The door's key is `lines:<sha256>`, which no card accepts.
      ownDiffId: (head) => landReceiptIdentity(d.stateRoot, repoCwd).patchId(head),
      post: (to, text, correlationId) => d.post(to, text, { kind: 'event', correlationId }),
      reviews: (pr) => reviewIndex(pr),
    }),
      conflict: pr => routeRepairConflict(d, repoCwd, pr),
    },
  };
}
