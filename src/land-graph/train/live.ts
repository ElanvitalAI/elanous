import { resolveReaderPool } from './resolve-reader-pool.js';
import { mainWithServerBun } from './main-server-bun.js';
import { serverBunPolicy } from '../../kit/server-bun/index.js';
import { liveSsh } from '../../kit/host-readiness/live.js';
import { noProduct, proofOnly, type ProofOnly } from './proof-only.js';
import { proofFacts } from './proof-facts.js';
import { takeHostSeat } from '../../kit/resource-facts/host-seat.js';
import { liveMergePacing, waitForMergeSlot, reserveMergeSlot, type MergePacing } from '../../kit/gh-governor/merge-pacing.js';
import { buildOnPool, DESKTOP_BUILD_SCRIPT, START_BUILD_SCRIPT, RUN_ON_MAIN_COPY, WEB_BUILD_SCRIPT, webBuildVerdict, type BuildAsk, type WebBuildIo } from './main-web-build.js';
import { screenBeforeLand, screenChanged } from './screen-before-land.js';
import { MAIN_TYPES_SCRIPT, mainTypesBun, mainTypesVerdict, type MainTypesIo } from './main-types.js';
import { parseLandingBody } from '../../kit/land-attribution/body.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { hostEnvironment, retryHost } from './host-environment.js';
import { receiptRepair, type Repair } from './regate-repair.js';
import { landOverlap } from '../../kit/land-overlap/index.js';
import { standsAcrossMain, type AcrossMain } from '../../kit/receipt-carry/across-main.js';
// LAND-TRAIN-BUNDLE v1 — live ports of graphs/land/train.yaml. They wrap what the landing lane proved by hand on 12-04 05:59–06:13
// (scratch train.sh: 4 trains · 17 lands): merge-tree train commit on main · ONE ratchet ⊕ tsc ⊕ isolation preflight on it ·
// op-direct-land-v2.sh per car with LAND_BATCH_RECEIPT (its TRAIN-LIGHT branch skips the per-PR preflights when the receipt names
// this PR@head, a main that is an ancestor of the current main, and is younger than the policy age). Every other guard of the land
// command (base · stale-base revert · name diff · waiver · JUD hold at merge · squash --match-head-commit) still runs per car.
// v2 absorbs the preflight scripts into graph nodes (map-reduce check units on the worker pool).
import { missingDependencies, observeMissingDependency } from './host-env.js';
import { reportTests } from './known-tests.js';
import { observeTestOutcomes, unsteadyTestNames } from './unsteady-tests.js';
import { recordPrelandVerdict, type PrelandEvidence } from './preland-verdict.js';
import { baselineRatchet, ratchetNames, ratchetMeasurementIssue, type RatchetRun } from './ratchet-baseline.js';
import { mainStatus, recordFastMain } from './main-status.js';
import { closeFixed, qualifiedName, repairIo, repairKey } from './repair-pr.js';
import { recordGreen, mainRepairPolicy, closeRatchetIncident, ratchetIncident, pendingRatchetIncident, retryableRepair, saveIncident, type Incident } from './main-red-state.js';
import { fileURLToPath } from 'node:url';
import { recordBatchLandOrder } from '../../task-agent/land-order-ledger.js';
import { taskAgentStatePath } from '../../task-agent/task-card-state.js';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { keepMergedPrs, readMergedPrs, type MergedPr } from './merged-prs.js';
import { spotDrain, trackSpotBody, watchSpotDrain } from '../../worker/spot-park.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { withOpsValues } from '../../kit/ops-values/live.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { FLEET_LEFT_KEY, LEFT_KEY, notOurs, PERSON_WHY, systemOwns } from './system-share.js';
import { readableRelease, readMustLandList } from './must-land.js';
import { readUrgent } from './urgent.js';
import { askDesk, deskTickets, openCheck, type LightAnswer } from './desk-ticket.js';
import { handGreens } from './hand-green.js';
import { BIG_GREEN_KEY, bigGreen, bigRedAt, resetBigGreenCache } from './big-green.js';
import { goalOfPr, redTestOf } from '../../kit/gate-desk/main-repair-proof.js';
import { liveMain } from './hand-compare.js';
import { bring, bringAsync, bringCommit, commitHere } from '../../kit/git-bring/index.js';
import { askClashRepairs, CLASH, clashWithMain } from './clash-before-boarding.js';
import { brokenByMerge, runFilesBrought } from './parse-before-land.js';
import { keptForPerson, readByDirector, READ_KINDS, reviewIsClear, reviewOnFile } from './director-read.js';
import { askHandBack, DESK_UNREAD, HANDED_BACK, handedBack, headReadyAt, noteHeadReady, systemBusyWith, urgentHandedBack, urgentHandBack, workerStands } from './hand-back.js';
import { fleetHead, handPath } from './fleet-lands.js';
import { activeResourcePools, readResourceLedgerShared, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { parse as parseYaml } from 'yaml';
import { loadavg, cpus, hostname, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { defaultLandDeps, liveReviewHoldFor } from '../../cli/land-graph-cli.js';
import { checkLanded, postFailure } from './post-pregate.js';
import { guardCrashed } from '../../land-guard/direct-land-result.js';
import { liveIncidentIo, msgStoreMail } from '../../kit/incident/live.js';
import { opCoreWaiverFile } from '../op-core-waiver.js';
import { opTickets } from './pregate-waiver.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { carriedHold, heldCommitsOnFile, heldOpenPrs, withoutEnded, type PrState, type PullsWith, type StatesOf } from '../carried-hold.js';
import { assessLocalGitLatest, lastOpenPrSnapshotFile, readOpenPrSnapshotFile, type SnapshotTarget } from '../../kit/gh-governor/open-pr-snapshot.js';
import { endedPrs, ledgerWaits, type OpenList } from './ended-prs.js';
import { activeCooldown, detectRateLimit, liveGhGovernorPolicy, type GhGovernorPolicy } from '../../kit/gh-governor/index.js';
import { appendLedger, graphLandingClaims, holdKind, holdVerdict, holdsUnreadable, pidAlive, readHolds, readLedger, reviewHoldOf, security4Hits, vetoFor, withClaimLock, type LandDeps, type LedgerRow, type PrInfo } from '../land-graph.js';
import { PREGATE_RATCHET_STEPS, launchKey, TERMINAL, type JobKind } from '../../kit/gate-desk/index.js';
import { cheapConflict, validCheapReceipt } from '../../kit/gate-desk/cheap-check.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import { LAND_DESK_BY, LAND_RUN_KIND, rehomeState } from '../land-desk.js';
import { carryAcrossMain, carryReceipt, KEEP_KEY } from '../../kit/receipt-carry/index.js';
import { appendRepairRow, noteRepairWake, readRepairRows, readRepairWake, repairLedgerPath, repairWakePath } from '../../kit/smart-merge/repair-lane.js';
import { reserveRepair } from '../../kit/work-pull/repair-reservation.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { readRepairCellClaims, type FleetBatchLiveness } from '../../worker/assign.js';
import { loadRepairYieldPolicy, repairLeaseWhy } from '../../kit/work-pull/repair-cells.js';
import { liveSecurityReviewState } from '../security-review-policy.js';
import { CUT_WAIT, FAST_CHECKS, heavyReason, inCut, refusals, releaseCuts, type LandDoor } from './fast-lane.js';
import { deskAlone, fastParts, withRatchets } from './fast-parts.js';
import { benchLimits, trainShardHealth } from './shard-health.js';
import { gatePlacement, type PlacementRoom } from '../../kit/gate-desk/placement.js';
import { recordHostDispatch } from '../../kit/resource-facts/host-spread.js';
import { FREE_UNASKED } from './main-gate-ask.js';
import { liveCapacityRanking } from '../land-check-hosts.js';
import { capacityRouteOrder, loadCapacityPolicy, type CapacityPolicy } from '../../kit/resource-facts/capacity.js';
import { hostSlots, memFloorGb, reserveKindOf, readRatchetRegistry, cachedSlotProbe, createTscSlotReserve, liveReserveKind, loadLandChecksPolicy, orderByTscMemory, SLOT_PROBE, SLOT_WAIT_ENV, type LandChecksPolicy, type ReserveKind, type SlotProbeResult, type TscSlotReserve } from '../land-checks-remote.js';
import { materializeResolution } from '../../kit/smart-merge/api.js';
import { readGreenSmartMergeParent, readSmartMergeReceipt } from '../smart-merge/body.js';
import { elanousCliArgv } from '../../instance/cli-bin.js';
import { parseTrainSituations, type TrainSituations } from './adapt.js';
import { seatStateRoot } from '../../loops/trigger-cli.js';
import { runGhCliWithResult, runGhCliWithResultAsync } from '../../git-fs/gh-cli.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { memoizeGit } from '../../kit/hq-git-offload/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, sharedIdentityStore } from '../../kit/receipt-identity/index.js';
import type { Car, LandTrainPolicy, ShardKind, TrainBoardingEnvelope } from './plan.js';
import { CHURN_REFUSALS } from '../lane-order.js';
import { leverageFacts, scoreLeverage } from './leverage.js';
import { infraRedOf, parseLandTrainPolicy as parseLandTrainPolicyText } from './plan.js';
import { PretscHosts, pretscHostFit, pretscWithRepick, readPretscAttempts } from './pretsc-fit.js';
import { kindsOf, type SystemLands } from './system-share.js';
import { dispatchTrainReview, reviewSettledOn, trainReviewVerdict } from './review-dispatch.js';
import { requestReview, fileReviewLedgerStore, projectReviewLedger, REVIEW_STAGE, type ReviewLedgerProjection } from '../../kit/stage-ledger/review.js';
import { stageLedgerPath } from '../../kit/stage-ledger/index.js';
import { REVIEW_PLACEMENT_FAILED } from '../../agent-substrate/review-placement.js';
import { liveSelfLevers } from '../../kit/elan-organ/self-breach-act.js';
import { LEASE_OVER, type PreparedLand, REVIEW_FAIL_AFTER_BOARDING, LAND_TRAIN_GRAPH, LAND_TRAIN_SITUATIONS, type CheckResult, type ReviewResult, type ShardResult, type TrainPorts, type TrainPredictor, type TrainAutopsyCard, type TrainClassifyMemory } from './body.js';
import { landTrainQueuePath, parseQueue, trainAsidesPath, trainParkedKpiPath, type QueueStore, type TrainAsides, type TrainParkedKpi } from './queue.js';
import { withTrainMergeLock } from './upgrade-handoff.js';
import { stackHeadInMain, type StackDeps } from './stacks.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { appendGoalContract, appendReceiptRow, indexPregateReceiptDirs, readPregateRedReceipts, readPregateReceipt, readReceiptRows } from '../../kit/receipt/index.js';
import { saysTypesNotChecked, typesAnswered } from '../../kit/receipt/types-answer.js';
import { contractFromDocument } from '../../kit/goal-contract/index.js';
import { greenIntakeReviewOverCap, reviewRoundsByOwnDiff, type RoundCapReleaseFacts } from '../../agent-substrate/self-review-cli.js';
import { expectChanges, loadReviewHoldPolicy, readReviewWaivers, verifyReceiptSecurity, weakerTestsDiff } from '../review-hold.js';
import { loadInterRoundPolicy, readSavedRounds, triageRound, type RoundTriage } from '../../kit/review-loop/inter-round.js';
import { greenReceiptIn, intakeBlockers, type GreenCarries, type GreenPr } from './green-intake.js';
import { loadPregateRatchet } from '../../kit/gate-desk/live.js';
import type { classifyTrainPregateCarry } from '../../../scripts/release-loop/gate-train-receipts.js';
import { rehomeCurrent, type ReceiptRehome, type RehomeOutcome } from '../receipt-rehome.js';
import { loadHostTagSchema, ratchetGateHosts } from '../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../kit/resource-facts/types.js';
import { eligibleOverride, liveKnobLookup, type KnobCarrier } from '../../kit/resource-facts/cap-knobs.js';
import { liveTrainRepo, portableHostPathLive } from '../../kit/host-paths/live.js';

/** TRAIN-REGATE-ROW-ONCE: the last train.receipt-regate row written per PR (serve process lifetime). */
const lastKeptRow = new Map<string, string>();

type RegateFacts = { main: string | null; base: string | null; shared: { files: readonly string[]; count: number } | null };
type RegateRequest = Record<string, unknown> & { event: 'train.receipt-regate'; pr: number; head: string; job?: string; at: number };
type RegateResult = Record<string, unknown> & { event: 'train.receipt-regate-result'; pr: number; head: string; job: string; attempt: number; at: number };
type RegateEntry = { key: string; request: RegateRequest; attempts: Record<string, RegateResult> };
type RegateState = { version: 1; entries: RegateEntry[] };
type RegateCache = { ino: number; size: number; mtime: number; state: RegateState };
const regateCache = new Map<string, RegateCache>();

function regateStateFile(paths: Pick<LivePaths, 'ledgerFile'>): string { return join(dirname(paths.ledgerFile), 'train-regate.json'); }
function validRegateState(value: unknown): value is RegateState {
  return !!value && typeof value === 'object' && (value as RegateState).version === 1 && Array.isArray((value as RegateState).entries);
}
function cacheRegateState(file: string, state: RegateState): void {
  try { const st = statSync(file); regateCache.set(file, { ino: st.ino, size: st.size, mtime: st.mtimeMs, state }); } catch { regateCache.delete(file); }
}
function loadRegateState(paths: Pick<LivePaths, 'ledgerFile'>): RegateState {
  const file = regateStateFile(paths);
  try {
    const st = statSync(file), hit = regateCache.get(file);
    if (hit && hit.ino === st.ino && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.state;
    const state = readJson<RegateState>(file);
    if (!validRegateState(state)) return { version: 1, entries: [] };
    cacheRegateState(file, state); return state;
  } catch { return { version: 1, entries: [] }; }
}
/** These rows only tell the story of a check. A record that is locked or cannot be written never keeps a pull request from boarding. */
function tryRegate<T>(run: () => T, otherwise: T): T { try { return run(); } catch { return otherwise; } }
function updateRegateState<T>(paths: Pick<LivePaths, 'ledgerFile'>, now: number, update: (state: RegateState) => T): T {
  const file = regateStateFile(paths); mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(file + '.lock', () => {
    const loaded = loadRegateState(paths), state: RegateState = { version: 1, entries: loaded.entries.map(e => ({ ...e, request: { ...e.request }, attempts: { ...e.attempts } })) };
    const before = JSON.stringify(state.entries);
    state.entries = state.entries.filter(e => Number.isFinite(e.request.at) && now - e.request.at <= 7 * 24 * 60 * 60 * 1000); // not-policy: a week of rows is enough to read back
    const result = update(state);
    if (before !== JSON.stringify(state.entries)) writeJsonAtomic(file, state);
    else cacheRegateState(file, state);
    return result;
  }, { breakDeadHolder: true });
}
function recordRegateRequest(paths: Pick<LivePaths, 'ledgerFile'>, row: RegateRequest, ledger: (row: Record<string, unknown>) => void): void {
  const key = `${row.pr}@${row.head}@${row.job ?? `${String(row.action)}:${String(row.why)}`}`;
  if (loadRegateState(paths).entries.some(e => e.key === key)) return;
  const inserted = tryRegate(() => updateRegateState(paths, row.at, state => {
    if (state.entries.some(e => e.key === key)) return false;
    state.entries.push({ key, request: row, attempts: {} }); return true;
  }), true);
  if (inserted) { ledger(row); }
}
function recordRegateResults(paths: Pick<LivePaths, 'ledgerFile' | 'stateRoot'>, pr: number, head: string, cause: string | null, now: number,
  ledger: (row: Record<string, unknown>) => void): void {
  if (!loadRegateState(paths).entries.some(e => e.request.pr === pr && e.request.head === head)) return;
  const rows = tryRegate(() => updateRegateState(paths, now, state => {
    const out: RegateResult[] = [];
    for (const entry of state.entries.filter(e => e.request.pr === pr && e.request.head === head && typeof e.request.job === 'string')) {
      try {
        const job = liveDeskStore(paths.stateRoot).read(entry.request.job as string);
        if (!job || !TERMINAL.has(job.status) || typeof job.result?.rc !== 'number') continue;
        const attempt = Number.isInteger(job.attempt) && job.attempt > 0 ? job.attempt : 1;
        const key = String(attempt);
        if (entry.attempts[key]) continue;
        const result: RegateResult = { event: 'train.receipt-regate-result', pr, head, job: job.key,
          main: entry.request.main ?? null, base: entry.request.base ?? null, shared: entry.request.shared ?? null,
          result: job.result.rc === 0 ? 'green' : 'red', cause: job.result.rc === 0 ? null : cause, attempt, at: now };
        entry.attempts[key] = result; out.push(result);
      } catch { /* a desk result that cannot be read remains unmeasured */ }
    }
    return out;
  }), []);
  for (const row of rows) ledger(row);
}
function dropRegateEntries(paths: Pick<LivePaths, 'ledgerFile'>, pr: number, head: string | undefined, now: number): void {
  // asked for every pull request of every look: no lock unless there is something to drop
  const old = (e: RegateEntry): boolean => e.request.pr === pr && (head === undefined || e.request.head !== head);
  if (loadRegateState(paths).entries.some(old)) tryRegate(() => updateRegateState(paths, now, state => { state.entries = state.entries.filter(e => !old(e)); }), undefined);
}

/** TRAIN-READS-THE-LIST-IT-HAS (12-24): one refresh of the list of 1,230 open PRs takes 44 to 80 s and every push of a repair sets the list aside, so each
 *  look waited for a new one, two or three times. The head comes from git all the same, and the merge asks GitHub again. */
const LIST_MAX_AGE_SEC = 180; // not-policy: the age fleet-conductor.yaml refill.open_prs_max_age_sec has for the same list

/** One PR as that list and git know it now. */
const prListed = (d: LandDeps, pr: number) => d.prNow(pr, d.openSnapshot?.(LIST_MAX_AGE_SEC) ?? undefined);

export function greenGitHub(paths: LivePaths, gitTimeoutMs: number, d = defaultLandDeps()) {
  // GREEN-INTAKE-ONE-READ: each PR re-read the 4 MB list and could sleep on its refresh lock (12-22: 10 PRs = 14 to 26 s, train stopped).
  let sweep: ReturnType<NonNullable<typeof d.openSnapshot>> = null;
  return {
    async listPrs() {
      const prs = await d.listPrs('land-graph', LIST_MAX_AGE_SEC);
      sweep = d.openSnapshot?.(LIST_MAX_AGE_SEC) ?? null;
      return prs;
    },
    prNow: (pr: number) => d.prNow(pr, sweep ?? undefined),
    // TRAIN-SERVE-LOOP-STARVE: the intake's git fetch and GitHub read are awaited children (the serve's event loop stays free)
    heads: (prs: readonly number[]) => fetchPrHeadsAsync(paths.repo, prs, gitTimeoutMs),
    head: (pr: number) => fetchPrHeadAsync(paths.repo, pr, gitTimeoutMs),
    view: (pr: number) => runGhCliWithResultAsync(['api', `repos/{owner}/{repo}/pulls/${pr}`], { cwd: paths.repo }),
  };
}

export interface GreenGitHub {
  listPrs(): Promise<readonly { number: number; draft?: boolean; state?: string }[]>;
  prNow(pr: number): Promise<Omit<GreenPr, 'roundCap'> | null>;
  heads(prs: readonly number[]): ReadonlyMap<number, string> | Promise<ReadonlyMap<number, string>>;
  head(pr: number): string | null | Promise<string | null>;
  view(pr: number): { ok: boolean; stdout: Buffer } | Promise<{ ok: boolean; stdout: Buffer }>;
}

/** `gitTimeoutMs` = the wall of one awaited git child (default: the shipped land-train.yaml check.timeout_sec). */
export function liveGreenSource(paths: LivePaths, githubIn?: GreenGitHub, env = process.env,
  gitTimeoutMs = (parseLandTrainPolicyText(loadLandTrainPolicyFile())).check.timeoutSec * 1000) {
  const github = githubIn ?? greenGitHub(paths, gitTimeoutMs);
  const readCurrent = async (pr: number) => {
    const result = await github.view(pr);
    if (!result.ok) return;
    const row = JSON.parse(result.stdout.toString()) as { head?: { sha?: string }; state?: string; draft?: boolean; merged_at?: string | null };
    if (row.head?.sha && row.state && typeof row.draft === 'boolean') {
      return { head: row.head.sha, state: row.merged_at ? 'MERGED' : row.state.toUpperCase(), draft: row.draft };
    }
  };
  const tickets = liveTickets(env), desk = liveDeskTickets(paths.stateRoot), hand = liveHandGreens(paths);
  // SMART-RECEIPT-ONE: the intake asks the same identity door (shared disk store) the train's verifyReceipt asks for its cars.
  let identity: ReturnType<typeof createReceiptIdentity> | undefined;
  const carries: GreenCarries = (_pr, receiptHead, head, recorded) =>
    (identity ??= createReceiptIdentity({ git: gitAt(paths.repo), policy: loadReceiptIdentityPolicy, store: sharedIdentityStore(paths.stateRoot) }))
      .carries('pregate-green', receiptHead, head, recorded);
  // Snapshot and locked recheck must use the same admission for both review and cap release.
  function reviewNow(n: number, head: string, info: Omit<GreenPr, 'roundCap'>, checkRounds = true,
    reviews = liveReviewHoldFor(paths.stateRoot, getElanousConfigDir(env), paths.repo)) {
    const { reviewFail, opCoreWaiver, opCoreRefused } = intakeReview(n, head, info as Partial<PrInfo>, () => reviews);
    if (!liveLane(ownPaths(paths.repo, head), paths.stateRoot, new Date()))
      return { reviewFail, roundCap: false, opCoreRefused };
    const roundCap = checkRounds && greenIntakeReviewOverCap(n, head, paths.stateRoot,
      { ...roundCapFacts(paths, n), opCoreWaiver });
    // No stamp means the judge had nothing to reject. Keep its precise carry/time refusal when present.
    if (roundCap && !opCoreRefused) {
      const file = opCoreWaiverFile(n, head);
      if (!existsSync(join(getElanousConfigDir(env), 'review-results', file))) {
        return { reviewFail, roundCap, opCoreRefused: `missing stamp: ${file}` };
      }
    }
    return { reviewFail, roundCap, opCoreRefused };
  }
  return {
    hostRetryRoot: paths.stateRoot,
    // The snapshot is a cheap independent witness, never a substitute for an unread facts answer.
    parkedInputs: () => {
      const list = sharedOpenList(paths);
      if (!list || Date.now() - (list.askedAt ?? list.fetchedAt) > 60_000) return null;
      const holds = readHolds(paths.stateRoot);
      if (holdsUnreadable(holds)) return null;
      const skipped = new Set((list.skipped ?? []).map(row => row.number));
      return new Map(list.prs.filter(row => !skipped.has(row.number) && /^[a-f0-9]{40}$/i.test(row.headRefOid))
        .map(row => [row.number, { head: row.headRefOid, hold: holdVerdict(holds[String(row.number)]).block }]));
    },
    op: { ticket: (pr: number, head: string) => tickets.ticket(pr, head) ?? desk.ticket(pr, head) ?? hand.ticket(pr, head), scan: (since: number) => [...tickets.scan(since), ...desk.scan(since), ...hand.scan(since)] },
    dir: liveGreenDir(paths.seatState, env),
    readCurrent,
    carries,
    // GREEN-INTAKE-NO-STALE-OVERWRITE: commit times from the local objects already on this host (no fetch).
    commitTimes: (shas: readonly string[]) => greenIntakeCommitTimes(paths.repo, shas, gitTimeoutMs),
    /** TRAIN-STALE-PR-EVICT: head ⊕ commit date (git fetch of refs/pull/N/head · only for PRs past min_refusals) */
    headAge: (pr: number) => livePrHeadAgeAsync(paths.repo, pr, gitTimeoutMs),
    headAges: (prs: readonly number[]) => livePrHeadAgesAsync(paths.repo, prs, gitTimeoutMs),
    reviewNow,
    async facts(prs: readonly number[], checkRounds = true) {
      const open = new Map((await github.listPrs()).map(pr => [pr.number, pr]));
      const heads = await github.heads(prs.filter(n => open.has(n)));
      const facts = new Map<number, GreenPr>();
      // TRAIN-HONOR-LAND-HOLD: the binding land hold per PR — the same mark boardingBlock (vetoFor) parks a queued car on
      const holds = readHolds(paths.stateRoot);
      const reviews = liveReviewHoldFor(paths.stateRoot, getElanousConfigDir(env), paths.repo);
      // A PR that landed stays landed, so GitHub is asked once, also after a restart (merged-prs.ts).
      const landed = readMergedPrs(paths.stateRoot), nowLanded = new Map<number, MergedPr>();
      for (const n of prs) {
        const listed = open.has(n);
        // Snapshot pagination can omit an open PR. A direct GitHub read supplies its state and head.
        await new Promise(resolve => setImmediate(resolve)); // the git reads below are synchronous: let finished children and timers run between PRs
        const row = open.get(n);
        // A draft never boards, so its landing and changed files are not read.
        const draft = row?.draft && row.state === 'OPEN' ? { ...row, head: '', state: 'OPEN', draft: true } : null;
        const pr = draft ?? (listed ? await github.prNow(n) : landed.get(n)) ?? await readCurrent(n);
        if (!pr) continue;
        if (pr.state === 'MERGED' && !landed.has(n)) nowLanded.set(n, { head: pr.head, state: 'MERGED', draft: !!pr.draft });
        const head = listed && pr.state === 'OPEN' ? heads.get(n) ?? await github.head(n) : pr.head;
        if (!head) continue;
        const held = holdVerdict(holds[String(n)]).block;
        const { reviewFail, roundCap, opCoreRefused } = pr.state === 'OPEN' && !draft
          ? reviewNow(n, head, pr, checkRounds, reviews) : { roundCap: false };
        facts.set(n, { ...pr, head, roundCap, ...(roundCap ? { roundVerdict: roundCapVerdict(paths, n) } : {}), ...(held ? { held } : {}), ...(reviewFail ? { reviewFail } : {}), ...(opCoreRefused ? { opCoreRefused } : {}) });
      }
      keepMergedPrs(paths.stateRoot, nowLanded);
      return facts;
    },
  };
}

/** REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE C2: the review FAIL that blocks this head in the land admission (review-hold.ts · the live gate the
 *  land graph and the train verify share · no receipt read) — its why names the open must and the review that raised it · null = none.
 *  An unreadable gate fails closed (the train verify would refuse the head the same way). */
export function greenIntakeReviewFail(paths: Pick<LivePaths, 'stateRoot' | 'repo'>, pr: number, head: string, info: Partial<PrInfo>,
  gate: () => Pick<ReturnType<typeof liveReviewHoldFor>, 'admission'> = () => liveReviewHoldFor(paths.stateRoot, getElanousConfigDir(), paths.repo)): string | null {
  return intakeReview(pr, head, info, gate).reviewFail ?? null;
}

function intakeReview(pr: number, head: string, info: Partial<PrInfo>, gate: () => Pick<ReturnType<typeof liveReviewHoldFor>, 'admission'>) {
  try {
    const a = gate()
      .admission({ number: pr, head, title: info.title ?? '', labels: info.labels ?? [], files: info.files ?? [] }, null, null);
    return { reviewFail: !a.admit && a.cls === 'review-fail' ? a.why : null, opCoreWaiver: a.admit ? a.opCoreWaiver : undefined,
      opCoreRefused: a.admit ? undefined : a.opCoreRefused };
  } catch (e) { return { reviewFail: `review gate unreadable (${String(e).slice(0, 100)}) — fail closed` }; }
}

/** REVIEW-ROUND-BY-DIFF: one identity door per train repo ⊕ state root (the shared disk store the intake and verifyReceipt read). */
const roundDoors = new Map<string, ReturnType<typeof createReceiptIdentity>>();
export function resetResolveReaderCaches(): void { roundDoors.clear(); lastKeptRow.clear(); regateCache.clear(); keeps.clear(); lanePolicy = undefined; resetBigGreenCache(); }
function roundDoor(paths: LivePaths): ReturnType<typeof createReceiptIdentity> {
  const key = `${paths.repo}\0${paths.stateRoot}`;
  let door = roundDoors.get(key);
  if (!door) { door = createReceiptIdentity({ git: gitAt(paths.repo), policy: loadReceiptIdentityPolicy, store: sharedIdentityStore(paths.stateRoot) }); roundDoors.set(key, door); }
  return door;
}

/** REVIEW-INTER-ROUND-TRIAGE: what can release the round cap — DELEGATION waiver heads ⊕ git to recognise a main-merge-only head.
 *  REVIEW-ROUND-BY-DIFF: with identity.round_key own-diff the identity door counts the rounds and recognises the same change. */
function roundCapFacts(paths: LivePaths, pr: number): RoundCapReleaseFacts {
  let delegatedHeads: Set<string> | undefined;
  try {
    delegatedHeads = new Set(readReviewWaivers(paths.stateRoot, loadReviewHoldPolicy(), pr).filter(w => w.by.startsWith('DELEGATION:')).map(w => w.head));
  } catch { delegatedHeads = undefined; } // an unreadable policy releases nothing — the cap keeps binding
  const main = git(paths.repo, ['rev-parse', 'origin/main']);
  const door = reviewRoundsByOwnDiff() ? roundDoor(paths) : null;
  return { delegatedHeads, baseRefOid: main.ok ? main.out : undefined, git: (args) => gitRead(paths.repo, args),
    ...(door ? { same: (a: string, b: string) => door.same(a, b) } : {}) };
}

/** REVIEW-INTER-ROUND-TRIAGE: the verdict of the capped PR's last saved round (null = unreadable policy or fewer than from_round rounds). */
function roundCapVerdict(paths: LivePaths, pr: number): RoundTriage | null {
  try { return triageRound({ pr, ...readSavedRounds(pr, paths.stateRoot) }, loadInterRoundPolicy(), new Date()); }
  catch { return null; }
}

export function landTrainPolicyPath(graphPath: string): string {
  return graphPath.replace(/graphs[\\/]land[\\/]train\.yaml$/, 'graphs/policies/land-train.yaml');
}
export const LAND_TRAIN_POLICY = landTrainPolicyPath(LAND_TRAIN_GRAPH);

export interface LivePaths {
  /** The release now, for the must-land list of it · absent = the board says */
  release?: () => string | null;
  /** SYSTEM-LANDINGS-RUN-LOW: who is told; absent = the message store */ tell?: (key: string, to: string, body: string, meta: { actionRequired: boolean }) => unknown;
  /** the land command of the fast and individual lanes (absent = `eln land direct` of this build) */
  landDirect?: readonly string[];
  seatState: string; repo: string; tools: string; stateRoot: string; ledgerFile: string; landLock: string; predictorFile: string; knowhowFile: string; greenDir?: string }

export function livePaths(env: NodeJS.ProcessEnv = process.env): LivePaths {
  const seatState = seatStateRoot();
  const stateRoot = effectiveInstanceRoot(); // the whole set of landing tools was built for this one word: 3 s of each `land train` command
  return {
    seatState,
    // The train commit is built in this checkout (any clone of the repo with origin = GitHub): LAND_TRAIN_REPO ⊕ config
    // paths.trainRepo (either may be a token · `${hq.root}/latest`), else the cwd — resolved on THIS host (kit/host-paths).
    repo: liveTrainRepo(env),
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
// HQ-GIT-FETCH-OFFLOAD ②: merge-base · diff · rev-list --count of the same (main, head) every wake ride the shared cache.
const gitRead = memoizeGit((repo: string, args: readonly string[], timeoutMs?: number) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: gitEnv(), ...(timeoutMs ? { timeout: timeoutMs } : {}), maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
});
function git(repo: string, args: string[]): { ok: boolean; out: string; status: number | null } {
  const r = gitRead(repo, args);
  return { ok: r.status === 0, status: r.status, out: r.stdout.trim() };
}

/** Main as origin has it now. Another fetch into the same repository holds or moves the ref under ours («cannot lock ref»); the next one
 *  passes. One such refusal threw away a whole take of eight cars (12-23 17:46), and the row did not say why: now it carries git's words.
 *  An awaited child (12-29): every car asks twice, a fetch takes 2 to 6 s on the loaded computer, and the serving worker stood still for each. */
type GitAnswer = { status: number | null; stdout: string; stderr: string };
export async function fetchedMain(repo: string, run: (repo: string, args: readonly string[]) => GitAnswer | Promise<GitAnswer>): Promise<string> {
  let why = '';
  for (let i = 0; i < 3; i++) {
    const fetched = await run(repo, ['fetch', '-q', 'origin', 'main']);
    if (fetched.status !== 0) { why = fetched.stderr.trim().slice(0, 240); continue; }
    const main = await run(repo, ['rev-parse', 'origin/main']);
    if (main.status !== 0 || !/^[0-9a-f]{40}$/.test(main.stdout.trim())) throw new Error('origin/main unreadable in ' + repo);
    return main.stdout.trim();
  }
  throw new Error('could not fetch origin/main: ' + (why || 'git gave no reason'));
}

/** One read at a time. Who asks while one runs gets the next one, together with all who wait: an answer never comes from a read that began before the
 *  question, and two cars never fetch into the same ref at once. */
export function readInTurn<T>(read: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null, next: Promise<T> | null = null;
  const start = (): Promise<T> => {
    const mine = read().finally(() => { if (running === mine) running = null; });
    return running = mine;
  };
  return () => {
    if (next) return next;
    if (!running) return start();
    return next = running.then(() => {}, () => {}).then(() => { next = null; return start(); });
  };
}

/** Async child with a wall-clock cap · rc 124 on timeout.
 *  TRAIN-PRETSC-ONE-CAR-NOT-BLOCK (12-09): the cap is a real wall. Live #44306 pre-tsc ran 962 s against a 600 s cap — SIGTERM went
 *  to the zsh runner only, its ssh/tsc children kept the pipes open and 'close' waited for them. The child now leads its own process
 *  group: at the cap the whole group gets SIGTERM, after killGraceMs SIGKILL, and the answer (rc=124) does not wait for the pipes. */
export type ShDevices = { spawn: typeof spawn; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout; kill: typeof process.kill };
export function sh(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; killGraceMs?: number; signal?: AbortSignal; lockFd?: number; onStarted?: () => void }, devices: ShDevices = { spawn, setTimeout, clearTimeout, kill: process.kill }): Promise<{ rc: number; out: string; truncated?: boolean }> {
  if (opts.signal?.aborted) return Promise.resolve({ rc: 124, out: '' });
  return new Promise((done) => {
    const child = devices.spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: opts.lockFd === undefined ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', opts.lockFd], detached: true });
    let out = '';
    let truncated = false;
    let settled = false;
    let timedOut = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const signalChild = (sig: NodeJS.Signals) => { try { if (child.pid) devices.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } } };
    const killGroup = () => {
      if (settled || timedOut) return;
      timedOut = true;
      signalChild('SIGTERM');
      grace = devices.setTimeout(() => {
        signalChild('SIGKILL');
        child.stdout?.destroy(); child.stderr?.destroy();
        finish({ rc: 124, out });
      }, opts.killGraceMs ?? 10_000);
    };
    const finish = (r: { rc: number; out: string }) => {
      if (settled) return;
      settled = true;
      if (timer) devices.clearTimeout(timer);
      if (grace) devices.clearTimeout(grace);
      opts.signal?.removeEventListener('abort', killGroup);
      done(truncated ? { ...r, truncated } : r);
    };
    let started = false;
    const take = (b: Buffer) => {
      const chunk = b.toString();
      if (!started && chunk.includes('TSC_SLOT_STARTED')) { started = true; opts.onStarted?.(); }
      out += chunk;
      if (out.length > 400_000) { truncated = true; out = out.slice(-200_000); }
    };
    child.stdout?.on('data', take); child.stderr?.on('data', take);
    // A blocked loop runs this timer before it reads the exit of a child that already finished: on 12-23 a GREEN of main became rc 124.
    // Yield one turn (0 ms, never extra runtime) so the loop can read a finished child's exit; if it is still running, kill it now.
    timer = devices.setTimeout(() => { timer = devices.setTimeout(() => {
      if (child.exitCode === null) killGroup(); else timer = devices.setTimeout(killGroup, opts.killGraceMs ?? 10_000);
    }, 0); }, opts.timeoutMs);
    opts.signal?.addEventListener('abort', killGroup, { once: true });
    child.on('close', (code, sig) => finish({ rc: sig || timedOut ? 124 : code ?? 1, out }));
    child.on('error', (e) => finish({ rc: 127, out: String(e) }));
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

const CARRY_WALL_MS = 45_000, CARRY_CALL_MS = 20_000; // not-policy: how long one question may keep the merge lock
/** One question for all of them. A number GitHub does not know makes the call fail, and the others are answered all the same. */
const statesOnGitHub = (repo: string, left: () => number): StatesOf => prs => {
  const query = `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${prs.map(n => `p${n}:pullRequest(number:${n}){state}`).join(' ')}}}`;
  const r = runGhCliWithResult(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', `query=${query}`], { cwd: repo, timeoutMs: Math.min(left(), 10_000) });
  try {
    const rows = (JSON.parse(String(r.stdout)) as { data?: { repository?: Record<string, { state?: PrState } | null> } }).data?.repository;
    return rows ? new Map(Object.entries(rows).flatMap(([k, v]) => v?.state ? [[Number(k.slice(1)), v.state] as const] : [])) : null;
  } catch { return null; }
};
/** What GitHub said about the held heads, for one look at the line: 24 PRs asked it the same thing over the network. The merge asks again by itself. */
type AskedOnce = Map<string, { status: number | null; stdout: string }>;
/** CARRIED-HOLD: the held pull request whose commits this head brings along · null = none. */
export function carriedHere(paths: Pick<LivePaths, 'stateRoot' | 'repo'>, pr: number, head: string, files = ownPaths(paths.repo, head), pullsWith?: PullsWith, statesOf?: StatesOf, asked?: AskedOnce): string | null {
  const end = Date.now() + CARRY_WALL_MS, left = () => Math.min(end - Date.now(), CARRY_CALL_MS);
  const held = withoutEnded(paths.stateRoot, heldOpenPrs(paths.stateRoot, snapshotTarget(paths.repo)), statesOf ?? statesOnGitHub(paths.repo, left));
  if (!held.length) return null;
  if (!files) return 'its files cannot be read, so nobody can tell whether it carries a held pull request';
  const known = heldCommitsOnFile(paths.stateRoot, held);
  // It is asked under the merge lock: past its time nothing more is started, and a question without an answer is a hold that is read again.
  const run = (args: readonly string[]) => left() > 0 ? gitRead(paths.repo, [...args], left()) : { status: null, stdout: '' };
  const git = (args: readonly string[]): { status: number | null; stdout: string } => {
    if (!asked || args[0] !== 'ls-remote') return run(args);
    const key = args.join(' '), had = asked.get(key);
    if (had) return had;
    const now = run(args);
    if (now.status === 0) asked.set(key, now);
    return now;
  };
  const onGitHub: PullsWith = commit => {
    const r = left() > 0 ? runGhCliWithResult(['api', `repos/{owner}/{repo}/commits/${commit}/pulls`], { cwd: paths.repo, timeoutMs: left() }) : null;
    try { return r?.ok ? (JSON.parse(String(r.stdout)) as { number: number; state: string; merged_at: string | null }[]).filter(p => p.state === 'open' || p.merged_at).map(p => p.number) : null; } catch { return null; }
  };
  try { return carriedHold(git, 'origin/main', pr, head, files, held, known, pullsWith ?? onGitHub); } finally { known.save(); }
}

function boardingBlock(repo: string, d: LandDeps, pr: PrInfo, diverted: ReadonlyMap<string, number>, newerGreen: (pr: PrInfo, at: number) => boolean, asked?: AskedOnce) {
  if (pr.state !== 'OPEN') return { why: `state ${pr.state}` };
  if (pr.draft) return { why: 'draft' };
  if (pr.base !== 'main') return { why: `base ${pr.base}` };
  const heavy = liveLane(ownPaths(repo, pr.head), d.stateRoot, d.now?.() ?? new Date());
  const veto = vetoFor(heavy ? d : { ...d, judHold: undefined }, readHolds(d.stateRoot), pr);
  if (veto) return { why: `held: ${veto}`.slice(0, 200), hold: { head: pr.head } };
  const carried = carriedHere({ stateRoot: d.stateRoot, repo }, pr.number, pr.head, undefined, undefined, undefined, asked);
  if (carried) return { why: `held: ${carried}`.slice(0, 260), hold: { head: pr.head } };
  const divertedAt = diverted.get(`${pr.number}@${pr.head}`);
  if (divertedAt !== undefined && !newerGreen(pr, divertedAt)) return { why: 'freshness diverted this head to the repair lane', hold: { head: pr.head } };
  return null;
}

const liveDeskTickets = (stateRoot: string) => { const read = trainPolicyReader(stateRoot); return deskTickets(stateRoot, () => read().freshness.deskGreenLandsMs ?? 0); };

/** Both readers validate the current receipt and review lane. Only the Git-derived own diff can be reused. */
function liveTickets(env = process.env) {
  return opTickets(getElanousConfigDir(env), parseLandTrainPolicyText(loadLandTrainPolicyFile()).intake.opPostLand === true);
}

// The policy is fixed for this worker's lifetime. Re-read release facts at every admission.
export const handGreenGit = (repo: string) => (args: string[]) => gitRead(repo, args);
/** HAND-GREEN-IS-A-TICKET: what the hand line's own check program measured of this very head. */
export const liveHandGreens = (paths: Pick<LivePaths, 'stateRoot' | 'repo'> & { ledgerFile?: string }) => { const read = trainPolicyReader(paths.stateRoot); return handGreens(paths, args => gitRead(paths.repo, args), () => read().freshness.handGreenLandsMs ?? 0, (pr, head) => liveDeskTickets(paths.stateRoot).isRed(pr, head), Date.now,
  key => { const j = liveDeskStore(paths.stateRoot).read(key); return j && validCheapReceipt(j) ? (j.result?.rc === 0 ? 'green' : cheapConflict(j) ? 'conflict' : 'red') : undefined; }); };
let lanePolicy: LandTrainPolicy | undefined;
export function liveLane(files: Car['files'], root: string, now: Date, policy: LandTrainPolicy = (lanePolicy ??= parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root)))) {
  return heavyReason(files, policy, inCut(root, now, policy));
}

function ownPaths(repo: string, head: string) {
  const result = gitRead(repo, ['diff', '--name-only', '-z', '--no-renames', 'origin/main...' + head]);
  return result.status === 0 ? result.stdout.split('\0').filter(Boolean) : null;
}

export function boardingEnvelope(d: LandDeps, paths: LivePaths, pr: PrInfo, selection = selectTrainReceipt(d, pr.number, pr.head, paths), boarded?: TrainBoardingEnvelope): TrainBoardingEnvelope & { askReview?: true } {
  const { repo } = paths;
  const { receipt } = selection;
  // THE-NEWEST-RESULT-COUNTS (DIRECTOR 12-24): of the pregate and the desk, both of this very head, the later one is right. A time that cannot be read is no proof
  // that a GREEN is the newer one.
  const desk = liveDeskTickets(paths.stateRoot), atDesk = desk.last(pr.number, pr.head), receiptAt = (receipt && 'mtimeMs' in receipt && Number(receipt.mtimeMs)) || undefined;
  const wasRed = !!receipt && 'red' in receipt && !!receipt.red, later = !!atDesk && !(receiptAt !== undefined && receiptAt >= atDesk.at);
  const redNow = !!atDesk?.red && (later || !receipt);
  const green = redNow ? null : receipt ? (!wasRed ? receipt.dir : later && receiptAt !== undefined ? desk.ticket(pr.number, pr.head) ?? null : null)
    // A pregate of an older head or main asks for a new one; the desk has measured this head.
    : desk.ticket(pr.number, pr.head) ?? liveHandGreens(paths).ticket(pr.number, pr.head) ?? (selection.carry?.kind === 'regate' ? null : liveTickets().ticket(pr.number, pr.head) ?? null);
  // Focused-test evidence can carry independently of the security scan. Measure review on the current head.
  const review = reviewHoldOf(d, pr, green === null || selection.carry?.kind === 'outside' ? null : receipt);
  const base = green === null ? null : git(repo, ['merge-base', 'origin/main', pr.head]);
  const mergeBase = base?.ok ? base.out : null;
  const files = ownPaths(repo, pr.head);
  const lanePolicy = parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, paths.stateRoot));
  const heavy = liveLane(files, paths.stateRoot, d.now?.() ?? new Date(), lanePolicy);
  // The fallback security-only review must use the same policy reader as land-graph decide.
  const reviewAt = d.now?.() ?? new Date();
  const securityReview = d.securityReview?.(reviewAt) ?? liveSecurityReviewState(reviewAt);
  const fingerprint = createHash('sha256').update(JSON.stringify([pr.number, pr.head, mergeBase, green, review, heavy, securityReview])).digest('hex');
  if (boarded?.fingerprint === fingerprint && !heavy) return boarded;

  // A miss uses the legacy receipt, review and merge-base diff readers. Never treat a stale envelope as admission.
  const facts = { fingerprint, receipt: green, ownDiff: null };
  if (heavy && review && !review.admit && review.cls === 'receipt-security-repair') return { ...facts, lane: 'repair', why: review.why };
  if (selection.aside) return { ...facts, lane: 'repair', why: selection.aside };
  if (redNow) return { ...facts, lane: 'receipt', why: `the desk's newest check of this head is RED @${pr.head.slice(0, 12)}` };
  if (green === null) return { ...facts, lane: 'receipt', why: `no same-head GREEN receipt @${pr.head.slice(0, 12)}${selection.carry ? ` · ${selection.carry.why}` : ''}` };
  // TYPES-NOT-CHECKED-HERE: a hand-over without types boards on a check that answered them, not on any other admission.
  if (saysTypesNotChecked(pr.body) && !(receipt && !wasRed && 'tscExit' in receipt && receipt.tscExit === 0) && !typesAnswered(paths.seatState, pr.number, pr.head))
    return { ...facts, lane: 'receipt', why: `its own check has not answered the types @${pr.head.slice(0, 12)}` };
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
  // LAND-REVIEW-FAIL-BLOCKS-AT-MERGE: the fast lane does not wait for a review. A FAIL that is already in still stops the car.
  if (!heavy && (review.admit || (review.cls !== 'held' && review.cls !== 'review-fail')))
    return { ...measured, lane: 'board', reviewCleared: false };
  const securityOnly = heavy === 'security-4' && lanePolicy?.destructiveMigration
    && !files?.some(file => lanePolicy!.destructiveMigration!.test(file));
  if (securityOnly && securityReview.advisory && review.admit && review.via === 'not-required')
    return { ...measured, lane: 'board', reviewCleared: false };
  // REVIEW-BUDGET-STOPS-ONE-PR: the post-check is on the list; the gate already kept back every protected path.
  if (review.admit && review.via === 'post-check') return { ...measured, lane: 'board', reviewCleared: false };
  if (review.admit && review.via === 'not-required' && !liveReviewSettled(paths.stateRoot, repo)(pr.number, pr.head))
    return { ...measured, lane: 'review', reviewCleared: false, reviewWhy: heavy ?? 'review required' };
  if (review.admit) return { ...measured, lane: 'board', reviewCleared: review.via === 'clear' || review.via === 'carried' };
  if (review.cls === 'review-required') return { ...measured, lane: 'review', reviewCleared: false, reviewWhy: review.why };
  // LAND-REVIEW-FAIL-BLOCKS-AT-MERGE: a review FAIL is named as such — the land verify parks the car with its own reason.
  return { ...measured, lane: 'held', why: review.why, ...(review.cls === 'review-fail' ? { reviewFail: true as const } : {}) };
}

/** PR numbers → cars (same-head GREEN receipt = admission ticket · base main · not draft). Refusals come back with a reason. */
/** TRAIN-CLOSED-PR-NOT-UNREADABLE: one direct GitHub read of a PR the open-PR snapshot does not list → its state (MERGED · CLOSED · OPEN)
 *  or null (the read failed — a real transient). */
export function readPrStateDirect(repo: string, pr: number): string | null {
  try {
    const r = runGhCliWithResult(['api', `repos/{owner}/{repo}/pulls/${pr}`], { cwd: repo });
    if (!r.ok) return null;
    const row = JSON.parse(r.stdout.toString()) as { state?: string; merged_at?: string | null };
    return row.merged_at ? 'MERGED' : typeof row.state === 'string' ? row.state.toUpperCase() : null;
  } catch { return null; }
}

/** Reconcile ownership without collecting the desk result. The land tick still settles the result and sends notices. */
function releaseOrphanLandingClaim(stateRoot: string, prs: readonly number[], now: () => Date) {
  const requested = new Set(prs);
  const desk = liveDeskStore(stateRoot);
  let kind: JobKind | undefined;
  return (row: LedgerRow, n: number): boolean => {
    if (!requested.has(row.pr)) return false;
    try {
      kind ??= loadJobKinds().kinds.get(LAND_RUN_KIND);
      if (!kind) return false;
      const params = { pr: String(row.pr), head: row.head, n: String(n) };
      const job = desk.read(launchKey(kind, { ...params, retry: '1' })) ?? desk.read(launchKey(kind, { ...params, retry: '0' }));
      if (job && job.by !== LAND_DESK_BY) return false;
      const at = now();
      let why: string;
      if (job && TERMINAL.has(job.status)) {
        why = `land-run ${job.key} is ${job.status}`;
      } else {
        const timeoutMin = job?.timeoutMin ?? kind.timeoutMin;
        if (!(at.getTime() - Date.parse(row.at) > timeoutMin * 60_000)) return false;
        const runner = job?.runner;
        // A queued run can still launch. A remote or unreadable PID is not proof that a runner is gone.
        if (job && (job.status !== 'running' || !runner?.pid || runner.host !== hostname() || pidAlive(runner.pid))) return false;
        why = `landing claim exceeded the ${timeoutMin}m land-run timeout: ${runner ? `runner PID ${runner.pid} is gone` : 'no land-run job found'}`;
      }
      appendLedger(stateRoot, { at: at.toISOString(), mode: 'live', event: 'landing-claim-released', pr: row.pr, head: row.head, reservation: n, why });
      return true;
    } catch {
      return false;
    }
  };
}

/** One PR resolveCars did not turn into a car. `lane` = the boarding envelope's lane (absent for the pre-envelope checks). */
export type ResolveSkip = { workerBody?: string; repair?: Repair; pr: number; why: string; transient?: boolean; hold?: { head: string }; lane?: string; reviewFail?: true; wait?: string; regate?: { head: string; jobKey: string } };

/** NEW-RATCHET-ALONE: how long a car waits for the check of the one test main gained. */
/** RECEIPT-CROSSES-CHECK-KINDS: a GREEN is judged by what main changed since, not by which check gave it or by half an hour. 0 = as before. */
const greensCross = (paths: Pick<LivePaths, 'stateRoot'>): boolean => opsNumber(BIG_GREEN_KEY, paths.stateRoot) > 0;
/** A repair of a red test of main is measured by the landing check: only that one says whether the red test ran. */
const redOf = (paths: Pick<LivePaths, 'seatState'>) => (car: { pr: number; head: string }) => bigRedAt(paths.seatState, car, Date.now());
const bigOf = (paths: Pick<LivePaths, 'seatState' | 'stateRoot'>) => (car: { pr: number; head: string; files?: string[] | null }) => {
  const big = bigGreen(paths.seatState, car, Date.now());
  return big && !redTestOf(goalOfPr(paths.stateRoot, car.pr)) ? big : undefined;
};
/** LIGHT-GREEN-AT-THE-DESK: the terms `fast.unmeasured` asks with for one PR that lands alone, for the hand line's question. */
function lightAnswer(paths: Pick<LivePaths, 'stateRoot' | 'repo'> & { seatState?: string }, freshness: LandTrainPolicy['freshness'], pr: number, head: string): LightAnswer | undefined {
  if (!paths.seatState || !greensCross(paths)) return undefined;
  const at = { ...paths, seatState: paths.seatState }, changed = changedFiles(paths.repo, head), files = changed === 'unread' ? [] : changed.map(f => f.path);
  return bigOf(at)({ pr, head, files }) && { files, carry: { repo: paths.repo, stateRoot: paths.stateRoot, maxAgeMs: freshness.maxGreenAgeMs, big: bigOf(at), redAt: redOf(at), ageBounded: true, readsLater: true, gained: gainedOf({ freshness }) } };
}
/** What stands written for this head when its car is about to land. A ride the big check answered was refused here («cheap-check row is none»): on 12-25,
 *  09:23~10:15, ten of eleven such rides came back and waited for the landing check they had just been spared. A red landing check and a later red big check stand. */
export function landingVerdict(paths: LivePaths, car: { pr: number; head: string; files?: string[] | null }): 'green' | 'red' | 'none' {
  const desk = (require('../../kit/gate-desk/cheap-check.js') as typeof import('../../kit/gate-desk/cheap-check.js')).headVerdict(liveDeskStore(paths.stateRoot), car.pr, car.head);
  if (desk !== 'none') return desk;
  if (liveHandGreens(paths).ticket(car.pr, car.head)) return 'green';
  const big = greensCross(paths) ? bigOf(paths)(car) : undefined;
  return big && big.at >= redOf(paths)(car) ? 'green' : 'none';
}
const gainedOf = ({ freshness: f }: Pick<LandTrainPolicy, 'freshness'>) => f.gainedWaitMs === undefined ? undefined : { waitMs: f.gainedWaitMs, waitingMax: f.deskWaitingMax ?? Infinity };
const AHEAD_MS = 10_000;        // not-policy: a guard for the pick; the cars it did not reach are asked for by their ride, as before
/** A PR that carries commits of another open PR waits while that one is known to be held, in review or a draft. The first form asked git twice for each open PR
 *  and each car: with 1,077 open PRs that is some 40 minutes a pick. One question names every commit of every open PR that main has not, with its parents.
 *  A list or a history that cannot be read holds nobody: `train.stack-unread` says so once, and the PR goes on. `train.stack-read` keeps what the question cost. */
const STACK_READ_MS = 15_000;   // not-policy: 1,077 open PRs take under a second; a git that hangs is «unread», not a train that stands
function stackReader(paths: LivePaths, d: LandDeps, ledger: (row: Record<string, unknown>) => void) {
  let once: Promise<{ open: PrInfo[]; parents: Map<string, string[]> } | null> | undefined;
  let asked = '';
  const read = async (head: string) => {
    asked ||= head;
    const from = performance.now(); let what = 'the list of open PRs';
    try {
      const open = (await d.listPrs('land-graph', LIST_MAX_AGE_SEC)).filter(pr => pr.state === 'OPEN' && /^[0-9a-f]{40}$/.test(pr.head));
      what = 'the commits of the open PRs';
      const run = gitAt(paths.repo, { timeoutMs: STACK_READ_MS });
      // a head that is not here is passed over; without main every commit would look like nobody's own, so main has to be here
      const main = run(['rev-parse', '--verify', '-q', 'origin/main^{commit}']), r = main.status === 0 ? run(['rev-list', '--ignore-missing', '--parents', `^${main.stdout.trim()}`, head, ...open.map(pr => pr.head)]) : main;
      if (r.status !== 0) throw Error(what);
      ledger({ event: 'train.stack-read', open: open.length, ms: Math.round(performance.now() - from) });
      return { open, parents: new Map(r.stdout.split('\n').filter(Boolean).map(line => { const [commit, ...up] = line.split(' '); return [commit!, up] as const; })) };
    } catch { ledger({ event: 'train.stack-unread', ms: Math.round(performance.now() - from), why: `${what} could not be read: no PR waits for a base` }); return null; }
  };
  const own = (parents: Map<string, string[]>, head: string): Set<string> => {
    const seen = new Set<string>(), walk = [head];
    for (let at = walk.pop(); at; at = walk.pop()) if (!seen.has(at) && parents.has(at)) { seen.add(at); walk.push(...parents.get(at)!); }
    return seen;
  };
  const known = new WeakMap<Map<string, string[]>, Map<string, Set<string>>>();   // per answer: a second read may know commits the first did not
  const commitsOf = (parents: Map<string, string[]>, head: string): Set<string> => {
    const of = known.get(parents) ?? known.set(parents, new Map()).get(parents)!;
    return of.get(head) ?? of.set(head, own(parents, head)).get(head)!;
  };
  return async (pr: PrInfo): Promise<string | null> => {
    let all = await (once ??= read(pr.head));
    // pushed after the list was read: this head is in no answer yet
    if (all && pr.head !== asked && !all.open.some(o => o.head === pr.head)) all = await read(pr.head);
    if (!all) return null;
    const mine = commitsOf(all.parents, pr.head);
    for (const base of all.open) {
      if (base.number === pr.number) continue;
      const theirs = commitsOf(all.parents, base.head), shared = [...mine].filter(commit => theirs.has(commit)).length;
      // A base never waits for what stands on it: with all of mine in theirs, I am the base. With part of it shared, the older PR is (12-24: 11 PRs stood for a draft on top of them or beside them).
      if (!shared || (theirs.size !== shared && (mine.size === shared || base.number > pr.number)) || (theirs.size === shared && mine.size === shared && base.number > pr.number)) continue;
      const review = reviewHoldOf(d, base, trainReceipt(d, base.number, base.head, paths));
      if (base.draft || vetoFor(d, readHolds(d.stateRoot), base) || (review && !review.admit)) return `stacked on blocked base PR${base.number}`;
    }
    return null;
  };
}

export async function resolveCars(prs: readonly number[], paths: LivePaths = livePaths(), d = defaultLandDeps(), _refresh?: (prs: readonly number[]) => unknown,
  stateDirect: (pr: number) => string | null = (pr) => readPrStateDirect(paths.repo, pr),
  effects?: { ledger(event: Record<string, unknown>): void; rehome?: ReceiptRehome | null; reviewAskAhead?: ReturnType<typeof liveReviewAskAhead>; /** a part of a look: the clashes go back to whoever has the whole look (A-LOOK-IN-PARTS) */ clashesLater?: boolean }): Promise<{ cars: Car[]; skipped: ResolveSkip[] }> {
  void _refresh; // GIT-OCCAM-TRAIN-SERVE: a caller-supplied refresher is not run. The shared snapshot is the only head source.
  const decide = parseLandTrainPolicyText(loadLandTrainPolicyFile()).decide;
  let facts: ReturnType<typeof leverageFacts> | undefined;
  const conflicts = new Set<string>();
  const refusals = new Map<number, number>();
  // TRAIN-LANE-DOUBLE-CLAIM: a PR the single-PR land graph is landing right now (its open `landing` row) is that lane's — the train
  // parks it (stays queued · re-read after the hold backoff) instead of boarding a car the graph merges under the bundle check.
  let graphClaims = new Map<number, string>();
  try {
    const rows = readLedger(d.stateRoot);
    for (const r of rows) if (r.event === 'refused' && !r.synthetic) {
      refusals.set(r.pr, (refusals.get(r.pr) ?? 0) + 1);
      if (r.cls && CHURN_REFUSALS.includes(r.cls)) conflicts.add(`${r.pr}:${r.head}`);
    }
    graphClaims = graphLandingClaims(rows, releaseOrphanLandingClaim(d.stateRoot, prs, () => d.now()));
  } catch { /* no ledger yet */ }
  // GIT-OCCAM-TRAIN-SERVE: the serve reads PR heads from the shared local-git-latest snapshot. It never refreshes that
  // snapshot and never spawns git fetch — a stale or missing snapshot fails the head closed (transient skip).
  const diverted = repairDiversions(paths.stateRoot);
  const newerGreen = greenAfterDiversion(paths);
  const cars: Car[] = []; const skipped: ResolveSkip[] = [];
  const fetched = readSharedPrHeads(paths, prs); let list = d.openSnapshot?.(LIST_MAX_AGE_SEC), listAt = d.now().getTime(); // one read of the 4 MB file, not one for each PR
  // the open-PR list once per resolve (snapshot read · API 0) · unreadable = empty → every absent PR gets its direct read
  let openCache: Promise<Set<number>> | null = null;
  const openList = (): Promise<Set<number>> => openCache ??= d.listPrs('land-graph', LIST_MAX_AGE_SEC).then((l) => new Set(l.map((p) => p.number))).catch(() => new Set<number>());
  const stackBlockOf = stackReader(paths, d, row => effects?.ledger(row));
  const clashLimits = trainPolicyReader(paths.stateRoot)().individual?.clashRepairs, clashes: Repair[] = [];
  let redIndex: Map<number, string[]> | undefined;
  let requested = 0;
  const askedOnce: AskedOnce = new Map();
  for (const n of prs) {
    const claimHead = graphClaims.get(n);
    if (claimHead !== undefined) { skipped.push({ pr: n, why: 'claimed by the single-PR land graph (landing in flight)', wait: 'lane-claimed', hold: { head: claimHead } }); continue; }
    if (d.now().getTime() - listAt > LIST_MAX_AGE_SEC * 1000) { list = d.openSnapshot?.(LIST_MAX_AGE_SEC); listAt = d.now().getTime(); }
    let pr = await d.prNow(n, list ?? undefined).catch(() => null);
    // TRAIN-CLOSED-PR-NOT-UNREADABLE (12-10 00:1x KST: 18 of 88 queue lines were MERGED/CLOSED PRs — prNow answers null for a PR the
    // open-PR snapshot no longer lists, and each was struck «pr unreadable» every pick · 112 backoffs with GitHub healthy). A PR
    // absent from the open list gets ONE direct read: not OPEN = a definitive skip (the line leaves the queue) · read failed = transient.
    if (!pr) {
      const state = (await openList()).has(n) ? null : stateDirect(n);
      if (state && state !== 'OPEN') { dropRegateEntries(paths, n, undefined, d.now().getTime()); skipped.push({ pr: n, why: `state ${state}` }); continue; }
      skipped.push({ pr: n, why: 'pr unreadable', transient: true }); continue;
    }
    if (pr.state !== 'OPEN') { dropRegateEntries(paths, n, undefined, d.now().getTime()); skipped.push({ pr: n, why: `state ${pr.state}` }); continue; }
    if (pr.draft) { skipped.push({ pr: n, why: 'draft' }); continue; }
    if (pr.base !== 'main') { skipped.push({ pr: n, why: `base ${pr.base}` }); continue; }
    // The head is the shared snapshot's (a cached PR view may be minutes old). A miss is not fetched here.
    const head = fetched.get(n) ?? null;
    if (head === null) { skipped.push({ pr: n, why: 'PR head ref unreadable (fetch failed)', transient: true }); continue; }
    if (head !== pr.head) pr = { ...pr, head };
    dropRegateEntries(paths, n, pr.head, d.now().getTime());
    const proof = systemDoor(paths, { pr: n, head }, trainPolicyReader(paths.stateRoot)()).proof;
    if (proof) {
      skipped.push({ pr: n, why: proof.reason, wait: 'repair-handoff', repair: { pr: n, head, cls: proof.reason, core: [proof.reason] } });
      continue;
    }
    const workerBody = parseLandingBody(pr.body ?? '') ?? undefined;
    const blocked = boardingBlock(paths.repo, d, pr, diverted, newerGreen, askedOnce);
    if (blocked) { skipped.push({ pr: n, ...blocked }); continue; }
    const stackBlock = await stackBlockOf(pr);
    if (stackBlock) { skipped.push({ pr: n, why: stackBlock, wait: 'stacked-base' }); continue; }
    const selection = selectTrainReceipt(d, n, pr.head, paths);
    const verdict = boardingEnvelope(d, paths, pr, selection);
    if (effects && (verdict.lane === 'receipt' || selection.regateSince !== undefined || selection.aside)) {
      // TRAIN-REVIEW-FAIL-OUT-TO-REPAIR: the PR's own failure is judged ONCE here and the line leaves for repair. Whether a re-gate
      // runs at all is kit/receipt-carry carryAcrossMain's call (SMART-RECEIPT-COMMON) — this only reads what that re-gate measured:
      // a newer same-head RED (tsc · focused) behind a still-readable GREEN, or carryAcrossMain's aside (re-gate failed).
      let measured = selection.receipt && 'red' in selection.receipt ? selection.receipt : undefined;
      if (selection.regateSince !== undefined) {
        redIndex ??= indexPregateReceiptDirs(paths.seatState, 'PREGATE-RED');
        const red = readPregateRedReceipts(redIndex.get(n) ?? [], pr.head, n)[0];
        if (red?.mtimeMs && red.mtimeMs > selection.regateSince) measured = red;
      }
      if (selection.regateSince !== undefined) recordRegateResults(paths, n, pr.head, measured ? receiptRepair(n, pr.head, measured)?.cls ?? null : null, d.now().getTime(), effects.ledger);
      if (measured && hostEnvironment(measured, pr.head)) {
        retryHost(paths.stateRoot, n, measured, d.now().getTime(), effects.ledger);
        skipped.push({ pr: n, why: 'host-environment', wait: 'receipt-regate' });
        continue;
      }
      const repair = (measured && receiptRepair(n, pr.head, measured))
        || (selection.aside ? { pr: n, head: pr.head, cls: 'regate-failed', core: [selection.aside] } : undefined);
      if (repair) {
        if (measured && !measured.inferredHost && measured.host && selection.regateSince !== undefined) {
          repair.host = measured.host;
          repair.green = true;
        }
        skipped.push({ pr: n, why: repair.cls, wait: 'repair-handoff', repair });
        continue;
      }
    }
    // CLASH-BEFORE-BOARDING: this head merges no more, main has moved against it. It stands parked and leaves its place to the next.
    const stopsAtClash = (): boolean => {
      const clash = effects && clashLimits ? clashWithMain(paths, n, pr.head) : null; if (!clash) return false;
      const why = `merge conflict with main: ${clash.slice(0, 5).join(', ')}`.slice(0, 200);
      skipped.push({ pr: n, why, wait: CLASH, hold: { head: pr.head } });
      clashes.push({ pr: n, head: pr.head, cls: CLASH, core: [why] });
      return true;
    };
    if (selection.carry?.kind === 'regate' && 'why' in verdict && verdict.lane === 'receipt' && effects) {
      // CLASH-BEFORE-A-NEW-CHECK (12-29 10:39 KST: 32 PRs waited for a new check, 245 minutes at the median, and 17 of them no longer merged with main; of
      // the 8 that had ended in four hours 5 said just that). A new check can only find the conflict, so the head goes to repair now and not hours later.
      if (stopsAtClash()) continue;
      const atDesk = passedOverAtDesk(paths, n, pr.head, effects.rehome?.open(n, pr.head)?.status);
      const outcome: RehomeOutcome | null | undefined = atDesk ? { pr: n, head: pr.head, action: 'in-flight', why: 'the desk measures it', key: atDesk }
        : effects.rehome && await rehomeCurrent(effects.rehome, n, pr.head, requested,
          async () => (await prListed(d, n))?.head ?? null, undefined, selection.carry.why, true, selection.carry.why === RATCHET_MISSING);
      if (outcome?.action === 'requested') requested++;
      const regateRow: RegateRequest = { event: 'train.receipt-regate', at: d.now().getTime(), pr: n, head: pr.head, from: selection.from,
        main: selection.regateFacts?.main ?? null, base: selection.regateFacts?.base ?? null, shared: selection.regateFacts?.shared ?? null,
        queue: outcome?.reviewCore ? 'repair-handoff' : 'retained-for-reboard', action: outcome?.action ?? 'desk-unavailable', why: outcome?.why ?? selection.carry.why, job: outcome?.key };
      // TRAIN-REGATE-ROW-ONCE (12-22): a re-gate still in flight wrote the same row every pass (16 PRs → 59 rows in an hour, read as
      // «47 pregate-light re-checks» by the audit). The same PR@head · job · action · why is written once per serve process.
      recordRegateRequest(paths, regateRow, effects.ledger);
      if (outcome?.reviewCore) {
        skipped.push({ pr: n, why: outcome.why, wait: 'repair-handoff',
          repair: { pr: n, head: pr.head, cls: 'review-must-fix', core: outcome.reviewCore } });
        continue;
      }
      // Measured again and still without the step: this head would wait for ever. It alone goes to repair, the line moves on.
      if (outcome?.action === 'spent' && selection.carry.why === RATCHET_MISSING) {
        skipped.push({ pr: n, why: 'regate-failed', wait: 'repair-handoff', repair: { pr: n, head: pr.head, cls: 'regate-failed', core: [outcome.why] } });
        continue;
      }
      // The desk owns pending retries. Leaving the line in place avoids counting ordinary
      // pregate waits as Git/GitHub failures in the train's backoff and stale-eviction logic.
      // TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: a named wait (stays queued · no strike) — not a silent gap the intake logs as «unresolved».
      skipped.push({ pr: n, why: `re-gate in flight (${outcome?.action ?? 'desk-unavailable'}) · reboards on the new receipt`, wait: 'receipt-regate',
        ...(outcome?.key && (outcome.action === 'requested' || outcome.action === 'in-flight') ? { regate: { head: pr.head, jobKey: outcome.key } } : {}) });
      continue;
    }
    if (effects && selection.regateSince === undefined && !('why' in verdict)) recordRegateResults(paths, n, pr.head, null, d.now().getTime(), effects.ledger);
    if (selection.kept && !('why' in verdict) && effects && lastKeptRow.get(`${paths.stateRoot}#${n}`) !== pr.head) {
      lastKeptRow.set(`${paths.stateRoot}#${n}`, pr.head);
      effects.ledger({ event: 'train.receipt-kept', pr: n, head: pr.head, shared: 0, importers: selection.kept.slice(0, 3), why: '이어 씀, 겹친 파일 0' });
    }
    if (selection.carry && !('why' in verdict)) effects?.ledger({ event: 'train.receipt-carried', pr: n,
      head: pr.head, from: selection.from, via: selection.carry.kind, why: selection.carry.why });
    if (verdict.lane === 'review' && effects?.reviewAskAhead) {
        const request = { pr: n, head: pr.head };
        let dispatch;
        try {
          dispatch = await effects.reviewAskAhead(request, new Date());
        } catch {
          // Policy and dispatcher errors can contain sensitive details. Park only this head.
          const why = 'review-request-failed';
          effects.ledger({ event: 'train.review-ask-ahead', ...request, state: 'failed', why });
          skipped.push({ pr: n, why, hold: { head: pr.head } });
          continue;
        }
        effects.ledger({ event: 'train.review-ask-ahead', ...request, state: dispatch.state });
    }
    if ('why' in verdict) {
      if (workerBody && 'reviewFail' in verdict && verdict.reviewFail) effects?.ledger({
        event: 'train.body-outcome', at: d.now().getTime(), body: workerBody, pr: n, head: pr.head, outcome: 'review-failed',
      });
      // OP-EMERGENCY-ENQUEUE-GRAPH: the lane (and a review FAIL) ride along so the OP enqueue graph names the train's own refusal
      skipped.push({ pr: n, ...(workerBody ? { workerBody } : {}), why: verdict.why, lane: verdict.lane, ...('reviewFail' in verdict && verdict.reviewFail ? { reviewFail: true } : {}),
        ...(verdict.lane === 'repair' || verdict.lane === 'unreadable' ? { transient: true } : {}),
        ...(verdict.lane === 'held' ? { hold: { head: pr.head } } : {}) });
      continue;
    }
    if (stopsAtClash()) continue;
    cars.push({ pr: n, head: pr.head, ...(workerBody ? { workerBody } : {}), repo: paths.repo, files: ownPaths(paths.repo, pr.head), changedLines: verdict.ownDiff.changedLines,
      ...(decide?.leverage ? { leverage: scoreLeverage(pr, verdict.ownDiff.changedLines,
        conflicts.has(`${n}:${pr.head}`), facts ??= leverageFacts(paths.stateRoot, d.now().getTime()), decide.leverage, decide.p0Pattern) } : {}),
      priorRefusals: refusals.get(n) ?? 0, receipt: verdict.receipt, boarding: verdict,
      ...(verdict.lane === 'review' ? { reviewRequired: true } : {}),
      ...(verdict.reviewCleared ? { reviewCleared: true } : {}) });
  }
  if (clashes.length && !effects!.clashesLater) await askClashRepairs(paths.stateRoot, clashes, clashLimits!, d.now().getTime(), effects!.ledger);
  return { cars, skipped };
}

/**
 * LAND-TRAIN-DIAG-SHARED-JUDGE: the diagnosis doors (`land train plan` · `land train resolve --diagnose`) ask the intake's own verdict
 * (green-intake intakeBlockers: culprit · receipt predates departure · repeat-cap) for every car resolveCars accepts — a «car» in the
 * diagnosis is one the serve would really board. Read-only (train ledger + the car's receipt mtime). The serve's resolve child does
 * not pass --diagnose (the intake already judged its queue lines).
 */
export function diagnoseIntakeBlocks(cars: readonly Pick<Car, 'pr' | 'head' | 'receipt'>[], paths: LivePaths, cap: number | undefined): Map<number, string> {
  if (!cars.length || cap === undefined) return new Map();
  let log = '';
  try { log = readFileSync(paths.ledgerFile, 'utf8'); } catch { return new Map(); }
  const greenDir = liveGreenDir(paths.seatState);
  return intakeBlockers(log, cap, cars.map(c => {
    const dir = isAbsolute(c.receipt) ? c.receipt : join(greenDir, c.receipt);
    const at = greenReceiptIn(dir, c.pr)?.at;
    return { pr: c.pr, head: c.head, ...(at === undefined ? {} : { receiptAt: at }) };
  }));
}

type ResolveOut = { cars: Car[]; skipped: ResolveSkip[] };
/**
 * TRAIN-SERVE-LOOP-STARVE (0.4.12 P0 · 12-12 03:2x KST): resolveCars is ~all spawnSync git (merge-tree · diff · merge-base · rev-parse
 * · show) ⊕ a full parse of the 16 MB land ledger — run inline in the serve it held the main thread for minutes per pick (`sample`
 * of the serve worker: 68 % in spawnSync waits · 28 % sync file reads · finished shard children <defunct> 2–6 min · ledger silent
 * 105–332 s between picks · #45405 merged 17:55:47Z, its `train.landed` row 18:06:32Z). The same resolve in a child process
 * (`eln land train resolve --json`) is an await: shards, lands and their children are served while it runs. A child that fails
 * or overruns = every PR a transient skip (it stays queued · ≥ verify.outage_min_prs of them = one outage, no strikes).
 */
export function childResolve(o: { timeoutMs: number; /** how many children read one window at once */ parts?: () => number; /** asks repair for the clashes of the whole window, in the order of the queue */ clashes?: (found: Repair[]) => Promise<void>; bin?: string; run?: typeof sh; env?: NodeJS.ProcessEnv; observe?: (event: { event: 'started' | 'ready' | 'question' | 'answer' | 'replaced'; pid?: number; ms?: number; questions?: number }) => void }): ((prs: readonly number[]) => Promise<ResolveOut>) & { close(): void; stats(): { started: number; replaced: number; pids: number[] } | undefined } {
  const bin = o.bin ?? resolve(import.meta.dir, '../../../bin/elanous.mjs');
  const run = o.run ?? sh;
  const pool = !o.bin && !o.run ? resolveReaderPool({ timeoutMs: o.timeoutMs, env: o.env, size: Math.max(1, Math.floor(o.parts?.() ?? 1)) }) : undefined;
  const one = async (prs: readonly number[], share: number): Promise<ResolveOut> => {
    if (pool) {
      const before = pool.stats();
      const reading = pool.read(prs, share);
      const active = pool.stats();
      if (active.started > before.started) o.observe?.({ event: 'started', pid: active.pids.at(-1) });
      o.observe?.({ event: 'question', pid: active.pids.at(-1) });
      const answer = await reading;
      const after = pool.stats();
      if (after.started > active.started) o.observe?.({ event: 'started', pid: after.pids.at(-1) });
      if (after.replaced > before.replaced) o.observe?.({ event: 'replaced' });
      if (answer) return answer as ResolveOut;
    }
    const r = await run(process.execPath, [bin, 'land', 'train', 'resolve', '--json', ...(share > 1 ? ['--share', String(share)] : []), ...prs.map(String)], { timeoutMs: o.timeoutMs, ...(o.env ? { env: o.env } : {}) });
    const line = r.out.split('\n').reverse().find((l) => l.startsWith('{"cars"')) ?? '';
    if (r.rc === 0 && line) {
      try {
        const j = JSON.parse(line) as ResolveOut;
        // A syntactically valid but partial (or duplicated) reply is not a verdict on the window.
        // Never let an unread PR disappear from the queue or authorize a car from another request.
        if (Array.isArray(j.cars) && Array.isArray(j.skipped)) {
          const answers = [...j.cars, ...j.skipped];
          const requested = new Set(prs);
          if (requested.size === prs.length && answers.length === prs.length
            && answers.every(a => a && Number.isInteger(a.pr) && requested.has(a.pr))
            && new Set(answers.map(a => a.pr)).size === prs.length
            && j.skipped.every(s => typeof s.why === 'string' && s.why.length > 0)) return j;
        }
      } catch { /* the transient answer below */ }
    }
    const tail = r.out.split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 160) ?? '';
    const why = `resolve child ${r.rc === 124 ? 'timed out' : `rc=${r.rc}`}${tail ? `: ${tail}` : ''}`;
    return { cars: [], skipped: prs.map((pr) => ({ pr, why, transient: true })) };
  };
  // A-LOOK-IN-PARTS (12-24 22:14 to 23:14: 9 looks in an hour, 4 to 8 minutes each, and 23 landings of the system from 135 GREENs). S: a look asks git some
  // 25 questions per PR, one after the other, and on the busy HQ each waits its turn: 45 to 87 s for 24 PRs. A: a few children read a part of the window
  // each. The answer is the same and in the same order; one that fails leaves only its own PRs for the next look. What a look may order stays one budget.
  const look = async (prs: readonly number[]): Promise<ResolveOut> => {
    const count = Math.max(1, Math.min(o.parts?.() ?? 1, Math.ceil(prs.length / PART_MIN))), size = Math.ceil(prs.length / count);
    const parts = await Promise.all(Array.from({ length: count }, (_, i) => prs.slice(i * size, (i + 1) * size)).filter(p => p.length).map(p => one(p, count)));
    const skipped = parts.flatMap(p => p.skipped), found = skipped.flatMap(s => s.wait === CLASH && s.hold ? [{ pr: s.pr, head: s.hold.head, cls: CLASH, core: [s.why] }] : []);
    if (count > 1 && found.length) await o.clashes?.(found);   // a single child has asked by itself
    return { cars: parts.flatMap(p => p.cars), skipped };
  };
  // Batch only questions from the same turn. A later question always gets a fresh read.
  let pending: { prs: readonly number[]; resolve: (result: ResolveOut) => void; reject: (error: unknown) => void }[] = [];
  const read = (prs: readonly number[]) => {
    if (!prs.length) return Promise.resolve({ cars: [], skipped: [] });
    return new Promise<ResolveOut>((resolve, reject) => {
      pending.push({ prs, resolve, reject });
      if (pending.length !== 1) return;
      queueMicrotask(() => {
        const batch = pending; pending = [];
        const all = [...new Set(batch.flatMap(question => [...question.prs]))];
        const startedAt = performance.now();
        void look(all).then(result => {
          o.observe?.({ event: 'answer', questions: batch.length, ms: performance.now() - startedAt });
          for (const question of batch) {
            const cars = new Map(result.cars.map(car => [car.pr, car]));
            const skipped = new Map(result.skipped.map(skip => [skip.pr, skip]));
            question.resolve({ cars: question.prs.flatMap(pr => cars.has(pr) ? [cars.get(pr)!] : []), skipped: question.prs.flatMap(pr => skipped.has(pr) ? [skipped.get(pr)!] : []) });
          }
        }, error => { for (const question of batch) question.reject(error); });
      });
    });
  };
  return Object.assign(read, { close: () => pool?.close(), stats: () => pool?.stats() });
}
/** The clashes of a look that several children read: asked for once, in the order of the queue. */
export async function askLookClashes(paths: Pick<LivePaths, 'stateRoot'>, found: readonly Repair[], ledger: (row: Record<string, unknown>) => void): Promise<void> {
  const limits = trainPolicyReader(paths.stateRoot)().individual?.clashRepairs;
  if (limits) await askClashRepairs(paths.stateRoot, found, limits, Date.now(), ledger);
}
const PART_MIN = 4;   // not-policy: a child takes three seconds to start, so it reads no fewer than this

type GreenFacts = ReadonlyMap<number, GreenPr>;
/** GREEN-INTAKE-ONE-READ: the sweep's fact read (one fetch · the 4 MB list and its refresh lock · about ten git reads per PR) in `eln land
 *  train intake-facts`. In the serve it stopped every train for up to 280 s (12-22). A failed child throws: the sweep judges nothing. */
export function childGreenFacts(o: { timeoutMs: number; bin?: string; run?: typeof sh; env?: NodeJS.ProcessEnv }): (prs: readonly number[], checkRounds?: boolean) => Promise<GreenFacts> {
  const bin = o.bin ?? resolve(import.meta.dir, '../../../bin/elanous.mjs');
  return async (prs, checkRounds = true) => {
    if (!prs.length) return new Map();
    const r = await (o.run ?? sh)(process.execPath, [bin, 'land', 'train', 'intake-facts', ...(checkRounds ? [] : ['--no-rounds']), ...prs.map(String)], { timeoutMs: o.timeoutMs, ...(o.env ? { env: o.env } : {}) });
    const line = r.out.split('\n').reverse().find(l => l.startsWith('{"facts"'));
    if (r.rc === 0 && line) return new Map((JSON.parse(line) as { facts: [number, GreenPr][] }).facts);
    throw new Error(`intake-facts child ${r.rc === 124 ? 'timed out' : `rc=${r.rc}`}: ${r.out.trim().split('\n').at(-1)?.slice(0, 160) ?? ''}`);
  };
}

/** What the sweep and its locked review re-read use. PR bodies would overrun the child's output buffer. */
export function greenFactsLine(facts: GreenFacts): string {
  return JSON.stringify({ facts: [...facts].map(([n, f]) => {
    const { head, state, draft, roundCap, roundVerdict, held, reviewFail, opCoreRefused, title, labels, files } = f as GreenPr & Partial<PrInfo>;
    return [n, { head, state, draft, roundCap, roundVerdict, held, reviewFail, opCoreRefused, title, labels, files }];
  }) });
}

/** TRAIN-REBOARD-RECEIPT-MISS: the ONE receipt lookup of the train — the intake (resolveCars) and the pre-land check (verifyReceipt)
 *  ask the same question the same way: a same-head GREEN receipt, else the one a smart-merge child carries. The land deps' lane
 *  index re-reads a changed lane (kit/receipt freshPregateReceiptIndex), so the long-lived serve sees a receipt written after it started. */
export function trainReceipt<R extends { dir: string }>(d: { stateRoot: string; receipt(pr: number, head: string): R | null }, pr: number, head: string, paths?: LivePaths): R | { dir: string } | null {
  return selectTrainReceipt(d, pr, head, paths).receipt;
}

function mainRegateState(stateRoot: string, pr: number, head: string) {
  try { return rehomeState(liveDeskStore(stateRoot), loadJobKinds(), pr, head); } catch { return 'none' as const; }
}

const RATCHET_MISSING = 'light GREEN missing ratchet step';
function selectTrainReceipt<R extends { dir: string }>(
  d: { stateRoot: string; receipt(pr: number, head: string): R | null }, pr: number, head: string, paths?: LivePaths,
): { receipt: R | { dir: string } | null; regateSince?: number; carry?: ReturnType<typeof classifyTrainPregateCarry>; from?: string; aside?: string; /** GREEN-KEEPS: the files that import both */ kept?: string[]; regateFacts?: RegateFacts } {
  const selection = selectTrainReceiptRaw(d, pr, head, paths);
  if (!paths || !selection.receipt || ('red' in selection.receipt && selection.receipt.red)) return selection;
  const receipt = readPregateReceipt(selection.receipt.dir, { expectedPr: pr });
  if (receipt?.status === 'LIGHT_PASS_NOT_FULL_GATE' && loadPregateRatchet() && !receipt.passedSteps?.some(s => PREGATE_RATCHET_STEPS.has(s))) {
    return { receipt: null, from: receipt.head, carry: { kind: 'regate', why: RATCHET_MISSING } };
  }
  return selection;
}

/** GREEN-KEEPS-WHEN-NO-FILE-IS-SHARED (DIRECTOR 12-24). S: a GREEN, and main moved on. C: of 21 GREENs measured again in an hour 10 shared no file with main,
 *  only a third file that imports from both, and each waited over an hour for a server. Q: does the GREEN keep? A: yes, for `receipt_keep_h` hours, because the
 *  car is checked on today's main before it lands all the same. Not when that third file, or what it imports from main, is one a person lands (handPath).
 *  Observation: `train.receipt-kept`. Decision: the files that import both. Recovery: landed-red-live.ts puts the old rule back after its new reds. */
function greenKeeps(paths: LivePaths, head: string, impact: AcrossMain, at: number): string[] | null {
  const hours = opsNumber(KEEP_KEY, paths.stateRoot);
  if (!(hours > 0) || !(Date.now() - at < hours * 3_600_000) || impact.shared.length || !impact.importers?.length) return null;
  const git = gitAt(paths.repo), main = git(['rev-parse', '--verify', loadReceiptIdentityPolicy().mainRef + '^{commit}']).stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(main)) return null;
  const key = `${head} ${main} ${impact.mainFiles.length}`, known = keeps.get(key);
  if (known !== undefined) return known;
  const theirs = impact.mainFiles.filter(file => handPath([file])), own = { head, files: impact.ownFiles };
  const near = !theirs.length || (answer => answer.types !== null && !answer.types.length)(landOverlap(own, { head: main, files: theirs }, git));
  const kept = near && !handPath(impact.ownFiles) && !handPath(impact.importers) ? [...impact.importers] : null;
  if (keeps.size > 2000) keeps.clear(); // not-policy: a memory bound, a forgotten pair is asked again
  keeps.set(key, kept);
  return kept;
}
const keeps = new Map<string, string[] | null>();

function selectTrainReceiptRaw<R extends { dir: string }>(
  d: { stateRoot: string; receipt(pr: number, head: string): R | null }, pr: number, head: string, paths?: LivePaths,
): { receipt: R | { dir: string } | null; regateSince?: number; carry?: ReturnType<typeof classifyTrainPregateCarry>; from?: string; aside?: string; /** GREEN-KEEPS: the files that import both */ kept?: string[]; regateFacts?: RegateFacts } {
  const existing = d.receipt(pr, head);
  if (paths && existing && 'base' in existing && typeof existing.base === 'string' && !('red' in existing && existing.red)) {
    const run = gitAt(paths.repo); let judgedMain: string | null = null;
    const impact = standsAcrossMain((args, opts) => {
      const out = run(args, opts);
      if (args[0] === 'rev-parse' && out.status === 0 && /^[a-f0-9]{40}$/.test(out.stdout.trim())) judgedMain = out.stdout.trim();
      return out;
    }, 'train-green', head, loadReceiptIdentityPolicy().mainRef, existing.base);
    const regateFacts: RegateFacts = { main: judgedMain ?? (/^[a-f0-9]{40}$/.test(impact.main) ? impact.main : null), base: impact.since ?? null,
      shared: impact.measured === 'unmeasured' ? null : { files: impact.shared.slice(0, 20), count: impact.shared.length } };
    // SMART-RECEIPT-COMMON: carry · rerun (one cheap re-gate) · aside — kit/receipt-carry decides; the train only follows.
    const across = carryAcrossMain(impact, () => mainRegateState(paths.stateRoot, pr, head));
    // TRAIN-REVIEW-FAIL-OUT-TO-REPAIR: an overlapping main may have re-gated this head — resolveCars reads a newer same-head RED once.
    const regateSince = !impact.stands && 'mtimeMs' in existing && typeof existing.mtimeMs === 'number' ? existing.mtimeMs : undefined;
    const since = regateSince === undefined ? {} : { regateSince };
    const kept = across.verdict === 'rerun' ? greenKeeps(paths, head, impact, 'mtimeMs' in existing ? Number(existing.mtimeMs) : NaN) : null;
    if (kept) return { receipt: existing, ...since, kept };
    if (across.verdict === 'rerun') return { receipt: null, ...since, regateFacts, carry: { kind: 'regate', why: across.why } };
    if (across.verdict === 'aside') return { receipt: null, ...since, aside: across.why };
    if (regateSince !== undefined) return { receipt: existing, regateSince };
  }
  if (existing || !paths) return { receipt: existing ?? smartMergeCarried(d, pr, head) };
  const trustedMerge = smartMergeCarried(d, pr, head, paths.repo);
  if (trustedMerge) return { receipt: trustedMerge };
  const dir = paths.greenDir ?? liveGreenDir(paths.seatState);
  const newest = (indexPregateReceiptDirs(paths.seatState, 'PREGATE-GREEN', dir).get(pr) ?? [])
    .map(path => ({ path, green: greenReceiptIn(path, pr) }))
    .filter(row => row.green && row.green.head !== head)
    .sort((a, b) => b.green!.at - a.green!.at)[0];
  if (!newest?.green) return { receipt: null };
  const old = readPregateReceipt(newest.path, { expectedPr: pr });
  if (!old || old.head !== newest.green.head) return { receipt: null };
  const { classifyTrainPregateCarry } = require('../../../scripts/release-loop/gate-train-receipts.js') as typeof import('../../../scripts/release-loop/gate-train-receipts.js');
  let carry = classifyTrainPregateCarry({ repo: paths.repo, main: loadReceiptIdentityPolicy().mainRef,
    receiptHead: old.head, head, focused: old.focusedExit === 0 ? old.focused : [] });
  if (carry.kind === 'outside') {
    const source = verifyReceiptSecurity(old.dir, pr);
    if (source.kind === 'repair' || source.head !== old.head) {
      carry = { kind: 'regate', why: 'focused receipt source could not be verified' };
    }
  }
  return { receipt: carry.kind === 'regate' ? null : old, carry, from: old.head };
}

/** A smart-merge head (merge commit of main into the PR, verify green: markers · revert guard · stale base · changed-file tsc ⊕
 *  focused on remote hosts) carries the same-head GREEN receipt of the head it merged into — the PR's own diff was proven there
 *  and the merge was verified on top (receipt survives a main merge · 대표 11-28). The train's combined check still runs on it. */
export function smartMergeCarried(d: { stateRoot: string; receipt(pr: number, head: string): { dir: string } | null }, pr: number, head: string, repo?: string): { dir: string } | null {
  const eligible = (old: string) => !repo || standsAcrossMain(gitAt(repo), 'merged-parent', old, loadReceiptIdentityPolicy().mainRef).stands;
  const root = join(d.stateRoot, 'land-graph');
  const parent = readGreenSmartMergeParent(root, pr, head);
  if (!parent || !eligible(parent)) return null;
  const receipt = d.receipt(pr, parent);
  if (receipt) return receipt;
  // One more hop when a car merged twice while parked.
  const grandparent = readGreenSmartMergeParent(root, pr, parent);
  return grandparent && eligible(grandparent) ? d.receipt(pr, grandparent) : null;
}

/** Live edges of the stack-release node: base landed = a squash commit `(#N)` on origin/main · retarget = gh pr edit · green = a
 *  same-head GREEN receipt for the freshly fetched child head. needsMerge goes to the ledger (smart-merge picks it up when wired). */
export function liveStackEdges(paths: LivePaths = livePaths()): Required<Pick<StackDeps, 'baseLanded' | 'retarget' | 'green' | 'closeSuperseded'>> & { fetchMain(): boolean } {
  const d = defaultLandDeps();
  return {
    // GIT-OCCAM-TRAIN-SERVE: origin/main is the shared snapshot's main, already in the checkout. No git fetch.
    fetchMain: () => sharedMainFresh(paths) && git(paths.repo, ['rev-parse', '--verify', 'origin/main']).ok,
    baseLanded(pr) {
      const r = git(paths.repo, ['log', 'origin/main', '-n', '1', '--format=%H', '--fixed-strings', `--grep=(#${pr})`, '--since=30.days']);
      return r.ok ? r.out.length > 0 : null;
    },
    closeSuperseded(child, note) {
      const head = readSharedPrHeads(paths, [child]).get(child);
      const run = (args: string[]) => git(paths.repo, args);
      const main = run(['rev-parse', 'origin/main']);
      if (!head || !main.ok || !main.out || !stackHeadInMain(run, main.out, head)) return 'unchanged';
      try {
        const result = runGhCliWithResult(['pr', 'view', String(child), '--json', 'headRefOid,state'], { cwd: paths.repo });
        if (result.exitCode !== 0) return 'retry';
        const current = JSON.parse(result.stdout.toString()) as { headRefOid?: string; state?: string };
        if (current.state !== 'OPEN' || current.headRefOid !== head || !sharedMainFresh(paths) ||
            run(['rev-parse', 'origin/main']).out !== main.out) return 'retry';
        const closed = runGhCliWithResult(['pr', 'close', String(child), '--comment', note], { cwd: paths.repo });
        return closed.exitCode === 0 ? 'closed' : 'retry';
      } catch { return 'retry'; }
    },
    retarget(child) {
      // Through the governed gh door (quota ledger · cooldown), never a direct gh child.
      try { return runGhCliWithResult(['pr', 'edit', String(child), '--base', 'main'], { cwd: paths.repo, timeoutMs: 60_000 }).exitCode === 0; } catch { return false; }
    },
    green(child) {
      const head = readSharedPrHeads(paths, [child]).get(child) ?? null;
      return head === null ? null : d.receipt(child, head) !== null;
    },
  };
}

/** The needs-merge repair edge: one `eln land smart-merge-graph <pr> --json` child (graphs/land/smart-merge.yaml · its verify runs
 *  changed-file tsc via land-checks-remote and focused tests on the test-run hosts — remote, capacity ranked, never HQ).
 *  Reads the nexus cell-writer lease ledger first: an active `LAND-REPAIR-<PR>` fleet claim skips smart-merge with
 *  `outcome: 'skipped'` and `detail: 'fleet-claimed <seat>'`. Unreadable/missing ledger fails open. */
export function liveRepair(
  timeoutMs: number,
  opts?: {
    readonly stateRoot?: string;
    readonly cwd?: string;
    readonly leasePath?: string;
    readonly leaseSilenceMin?: number;
    readonly nowMs?: () => number;
    readonly batch?: FleetBatchLiveness;
    readonly warn?: (line: string) => void;
    readonly spawnRepair?: (pr: number) => Promise<{ rc: number | null; out: string }>;
  },
): (car: { pr: number; head: string }) => Promise<{ outcome: string; head?: string; detail?: string }> {
  const bin = resolve(import.meta.dir, '../../../bin/elanous.mjs');
  return async ({ pr }) => {
    const root = opts?.stateRoot ?? (opts?.leasePath ? dirname(dirname(opts.leasePath)) : effectiveInstanceRoot());
    using reservation = reserveRepair(root, pr, opts?.leasePath);
    if (!reservation) return { outcome: 'skipped', detail: 'repair reserved' };
    const claimRead = readRepairCellClaims({
      ...(opts?.stateRoot !== undefined ? { stateRoot: opts.stateRoot } : {}),
      ...(opts?.leasePath !== undefined ? { leasePath: opts.leasePath } : {}),
      ...(opts?.leaseSilenceMin !== undefined ? { silenceMin: opts.leaseSilenceMin } : {}),
      nowMs: opts?.nowMs ? opts.nowMs() : Date.now(),
      ...(opts?.batch ? { batch: opts.batch } : {}),
      ...(opts?.warn ? { warn: opts.warn } : {}),
    });
    const held = claimRead.claims.get(pr);
    if (held) {
      // LAND-REPAIR-HAND-POOL — a hand's lease on LAND-REPAIR-<pr> = `hand-lease <seat>` (one writer per PR) · the fleet's own = fleet-claimed.
      return { outcome: 'skipped', detail: repairLeaseWhy(held.seat, loadRepairYieldPolicy()) };
    }
    const r = opts?.spawnRepair
      ? await opts.spawnRepair(pr)
      : await sh(process.execPath, [bin, 'land', 'smart-merge-graph', String(pr), '--json'], { timeoutMs, cwd: opts?.cwd });
    const line = r.out.split('\n').reverse().find((l) => l.trim().startsWith('{')) ?? '';
    try {
      const j = JSON.parse(line) as { outcome?: string; headAfter?: string; cls?: string; detail?: string };
      return { outcome: j.outcome ?? `rc=${r.rc}`, ...(j.headAfter ? { head: j.headAfter } : {}), ...(j.cls || j.detail ? { detail: `${j.cls ?? ''} ${j.detail ?? ''}`.trim() } : {}) };
    } catch { return { outcome: r.rc === 124 ? 'timeout' : `rc=${r.rc}`, detail: r.out.split('\n').filter(Boolean).slice(-2).join(' | ') }; }
  };
}

/** Shared local-git-latest snapshot target for this checkout (slug from origin, else cwd). Read-only. */
function snapshotTarget(repo: string): SnapshotTarget {
  const url = git(repo, ['remote', 'get-url', 'origin']).out;
  const m = url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
  return m ? { slug: m[1]!, cwd: repo } : { slug: null, cwd: repo };
}

/** The shared list of open pull requests, as its last reader left it. Costs GitHub nothing. */
export const sharedOpenList = (paths: Pick<LivePaths, 'stateRoot' | 'repo'>) => readOpenPrSnapshotFile(paths.stateRoot, snapshotTarget(paths.repo));

/** ONLY-WHAT-CAN-BOARD: held, a draft, or gone from the last list of open PRs, which is complete or not written. A PR newer than that list is in doubt, and
 *  one in doubt is read. Nothing leaves the queue here: a hold that ends gives the line back where it stood. */
export function cannotBoard(paths: Pick<LivePaths, 'stateRoot' | 'repo'>, prs: readonly number[], list = lastOpenPrSnapshotFile(paths.stateRoot, snapshotTarget(paths.repo), 30 * 60_000)): ReadonlySet<number> { // not-policy: a merged PR stays merged, however old the list
  const out = new Set<number>(), held = heldPrs(paths.stateRoot), open = new Map(list?.prs.map(p => [p.number, p.isDraft === true])), unread = new Set(list?.skipped?.map(p => p.number)), newest = Math.max(0, ...open.keys());
  for (const pr of prs) if (held.has(pr) || open.get(pr) || (pr < newest && !open.has(pr) && !unread.has(pr))) out.add(pr);
  return out;
}

/** TRAIN-ENDED-PRS-LEAVE. It writes its rows itself: the train's own ledger port swallows a failed write, and this one has to know. */
export const liveEndedPrs = (paths: Pick<LivePaths, 'stateRoot' | 'repo' | 'ledgerFile'>, queue: Pick<QueueStore, 'rawLines' | 'takeSame'>, note: (row: Record<string, unknown>) => void, list = () => lastOpenPrSnapshotFile(paths.stateRoot, snapshotTarget(paths.repo), 30 * 60_000) as OpenList | null) =>
  endedPrs({ list, waits: ledgerWaits(paths.ledgerFile), queue, ledger: row => appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`),
    failed: (pr, error) => note({ event: 'train.ended-prs-error', error: `#${pr}: ${error}` }) }); // no `pr`: the landing audit reads one as somebody acting on it

/** Fresh shared snapshot → PR number to head. Absent, failed, or stale → empty (callers fail closed, no fetch). */
export function readSharedPrHeads(
  paths: Pick<LivePaths, 'stateRoot' | 'repo'>,
  prs: readonly number[],
  nowMs: number = Date.now(),
  policy: GhGovernorPolicy | null = liveGhGovernorPolicy(),
): Map<number, string> {
  const out = new Map<number, string>();
  if (!policy) return out;
  const fresh = assessLocalGitLatest(paths.stateRoot, snapshotTarget(paths.repo), policy, nowMs);
  if (!fresh.ok) return out;
  for (const n of prs) {
    const head = fresh.state.prHeads[String(n)];
    if (typeof head === 'string' && /^[0-9a-f]{40}$/i.test(head)) out.set(n, head);
  }
  return out;
}

export function sharedMainFresh(
  paths: LivePaths,
  nowMs: number = Date.now(),
  policy: GhGovernorPolicy | null = liveGhGovernorPolicy(),
): boolean {
  if (!policy) return false;
  return assessLocalGitLatest(paths.stateRoot, snapshotTarget(paths.repo), policy, nowMs).ok;
}

const FETCH_MS = 600_000; // not-policy: a guard; the callers that have a wall of their own pass it
/** Fetch every refs/pull/<n>/head in one round trip (private refs) · the heads read back (a PR missing here = fetch it alone).
 *  Not used by `eln land train serve` (GIT-OCCAM-TRAIN-SERVE reads the shared snapshot). */
export function fetchPrHeads(repo: string, prs: readonly number[]): Map<number, string> {
  const out = new Map<number, string>();
  const got = bring(repo, 'origin', prs.map(n => `+refs/pull/${n}/head:refs/land-train/pr-${n}`), FETCH_MS, gitEnv());
  for (const n of prs) { const head = got?.get(`refs/pull/${n}/head`); if (head) out.set(n, head); }
  return out;
}

/** Fetch refs/pull/<n>/head into a private ref and read it (null = unreadable). */
export function fetchPrHead(repo: string, n: number): string | null {
  return fetchPrHeads(repo, [n]).get(n) ?? null;
}

/** TRAIN-SERVE-LOOP-STARVE: git as an awaited child (network fetches and their read-backs never hold the serve's event loop). */
/** `timeoutMs` = the caller's policy wall (land-train.yaml check.timeout_sec) — the old spawnSync had none; a hung fetch = unreadable. */
async function gitAsync(repo: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  const r = await sh('git', ['-C', repo, ...args], { env: gitEnv(), timeoutMs });
  return { ok: r.rc === 0, out: r.out.trim() };
}

/** fetchPrHeads, awaited. */
export async function fetchPrHeadsAsync(repo: string, prs: readonly number[], timeoutMs: number): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const got = await bringAsync(repo, 'origin', prs.map(n => `+refs/pull/${n}/head:refs/land-train/pr-${n}`), timeoutMs, gitEnv());
  for (const n of prs) { const head = got?.get(`refs/pull/${n}/head`); if (head) out.set(n, head); }
  return out;
}

/** fetchPrHead, awaited. */
export async function fetchPrHeadAsync(repo: string, n: number, timeoutMs: number): Promise<string | null> {
  return (await fetchPrHeadsAsync(repo, [n], timeoutMs)).get(n) ?? null;
}

/**
 * Commit times (epoch ms) for green-intake's stale-overwrite check. Each asked name — a full sha, or the 12-char `head=` token a
 * queue row carries — is resolved against the local objects (r1 core: a PR ref that moved H2 → H3 before the process started no
 * longer names H2, but the fetched refs/pull · refs/land-train · origin/pr heads stay in the object store). cat-file answers one
 * line per name: `<sha> commit`, or `<name> missing|ambiguous`. A name that resolves nowhere, or a failed read, stays out of the
 * map — the intake keeps the row (unmeasured) and retries. No fetch.
 */
export async function greenIntakeCommitTimes(repo: string, shas: readonly string[], timeoutMs: number): Promise<Map<string, number>> {
  const { commitTimesBatch, spawnGit } = await import('../../kit/feature-overlap/git.js');
  const out = new Map<string, number>();
  const names = [...new Set(shas.map(s => s.toLowerCase()).filter(s => /^[0-9a-f]{12,40}$/.test(s)))];
  if (!names.length) return out;
  // commitTimesBatch drops a whole chunk when cat-file sees a non-object — keep only names that resolve to a commit.
  const objects = spawnGit(repo, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], timeoutMs, { input: `${names.join('\n')}\n`, noLazyFetch: true });
  if (objects.status !== 0) return out;
  const present = objects.out.split('\n').map(l => l.trim().toLowerCase().split(' '))
    .filter(p => p[1] === 'commit' && /^[0-9a-f]{40}$/.test(p[0] ?? '')).map(p => p[0]!);
  for (const [sha, at] of commitTimesBatch(spawnGit, repo, present, timeoutMs)) if (at !== null && at > 0) out.set(sha, at);
  return out;
}

/** livePrHeadAgeAsync for many PRs with one fetch. A PR without an answer is left out. */
export async function livePrHeadAgesAsync(repo: string, prs: readonly number[], timeoutMs: number): Promise<Map<number, { head: string; committedMs: number }>> {
  const heads = await fetchPrHeadsAsync(repo, prs, timeoutMs), out = new Map<number, { head: string; committedMs: number }>();
  if (!heads.size) return out;
  const r = await gitAsync(repo, ['show', '-s', '--format=%H %ct', ...new Set(heads.values())], timeoutMs);
  const at = new Map(r.out.split('\n').map(l => l.split(' ')).filter(p => /^\d+$/.test(p[1] ?? '')).map(p => [p[0]!, Number(p[1]) * 1000]));
  for (const [pr, head] of heads) { const committedMs = at.get(head); if (committedMs !== undefined) out.set(pr, { head, committedMs }); }
  return out;
}

/** livePrHeadAge, awaited (TRAIN-STALE-PR-EVICT's head age read). */
export async function livePrHeadAgeAsync(repo: string, n: number, timeoutMs: number): Promise<{ head: string; committedMs: number } | null> {
  const head = await fetchPrHeadAsync(repo, n, timeoutMs);
  if (!head) return null;
  const r = await gitAsync(repo, ['show', '-s', '--format=%ct', head], timeoutMs);
  return r.ok && /^\d+$/.test(r.out) ? { head, committedMs: Number(r.out) * 1000 } : null;
}

/** TRAIN-STALE-PR-EVICT: the PR's head ⊕ its commit date (epoch ms) · null = unreadable (the PR is never evicted). */
export function livePrHeadAge(repo: string, n: number): { head: string; committedMs: number } | null {
  const head = fetchPrHead(repo, n);
  if (!head) return null;
  const r = git(repo, ['show', '-s', '--format=%ct', head]);
  return r.ok && /^\d+$/.test(r.out) ? { head, committedMs: Number(r.out) * 1000 } : null;
}

/** The verdict of one combined check from the three preflights' exit codes and outputs (pure · sims feed real output text). */
export function classifyCheck(r: { ratchet: { rc: number; out: string }; tsc: { rc: number; out: string }; isolation: { rc: number; out: string } }):
  { verdict: 'green' | 'red' | 'unmeasured'; detail: string; signature: string; failingFiles?: string[]; failingTests?: string[] } {
  const { ratchet, tsc, isolation: iso } = r;
  const tail = (o: string) => o.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300);
  const detail = `ratchet=${ratchet.rc} tsc=${tsc.rc} iso=${iso.rc} · ${tail(tsc.out)} · ${tail(ratchet.out)} · ${tail(iso.out)}`;
  const all = [ratchet.rc, tsc.rc, iso.rc];
  // Failure signature: which checks failed ⊕ their first failure lines with commit ids removed — equal across probes when the
  // same failure repeats (main itself red · a shared collision), different when the culprit left.
  const signature = JSON.stringify(Object.entries({ ratchet, tsc, isolation: iso }).filter(([, x]) => x.rc !== 0).map(([k, x]) => [k, x.rc, failLines(x.out)]));
  if (all.every((rc) => rc === 0)) return { verdict: 'green', detail, signature };
  // rc 2 = unmeasured (no slot · host · bundle) · 124 = our timeout · 127 = could not start · 255 = ssh dropped — never a verdict.
  const unmeasured = (rc: number) => rc === 2 || rc === 124 || rc === 127 || rc === 255;
  if (all.every((rc) => rc === 0 || unmeasured(rc))) return { verdict: 'unmeasured', detail, signature };
  // Repo paths the failing outputs name (TSC_ERR file · ratchet / isolation offenders) — the cars that changed them leave first.
  const failingFiles = [...new Set([ratchet, tsc, iso].filter((x) => x.rc !== 0 && !unmeasured(x.rc))
    .flatMap((x) => x.out.match(/(?:src|scripts|test|docs|graphs|apps|catalog)\/[A-Za-z0-9_.\/-]+\.(?:tsx?|ya?ml|json|md|mjs)/g) ?? []))];
  const failingTests = ratchet.rc !== 0 && !unmeasured(ratchet.rc) ? ratchetNames(ratchet.out) : [];
  return { verdict: 'red', detail, signature, failingFiles, ...(failingTests.length ? { failingTests } : {}) };
}

/**
 * A land that failed for a transport reason — never a verdict on the car (HOLD · requeue): the merge API failed, our timeout, the
 * command could not start, or the base lookup came back EMPTY (12-04 06:49 #42540 «REFUSE base=»: the open-PR snapshot was missing
 * and the gh fallback returned nothing — a PR whose base really is not main says its base name).
 */
export function isOriginMainRefLock(out: string): boolean {
  return /cannot lock ref ['"]refs\/remotes\/origin\/main['"]:\s*is at [0-9a-f]+ but expected [0-9a-f]+/i.test(out);
}

export function landHeld(out: string, rc: number): boolean {
  return guardCrashed(out)
    || /STOP merge rc/.test(out) // merge API (GitHub down · quota · head moved after the check → the next intake re-resolves it)
    || /^REFUSE base=\s*$/m.test(out) || /^HOLD /m.test(out) || rc === 75 // base lookup unavailable (empty · governor cooldown)
    // op-waiver.sh form of the same empty base lookup: «REFUSE PR base= (main 아님 · …) 3» then «STOP waiver rc=3»
    || /^REFUSE PR base=\s*(\(|$)/m.test(out)
    // A per-PR preflight that ran because the batch receipt was refused (missing · expired · main not an ancestor) and came back
    // unmeasured (no slot · host down · ssh drop) — not a verdict on the car.
    || /^STOP (preflight|tsc-preflight|isolation-gate) rc=(2|124|127|255)\b/m.test(out)
    || rc === 124 || rc === 127 || rc > 128;
}

type PreparedChild = { ready: { pr: string; head: string; main: string }; finish(answer: string): Promise<{ rc: number; out: string }> };

/** Start guards outside the lock. The deadline also bounds an abandoned prepared child. */
async function startPreparedChild(argv: string[], env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal): Promise<PreparedChild | { result: { rc: number; out: string } }> {
  const dir = mkdtempSync(join(tmpdir(), 'land-go-'));
  let ended: { rc: number; out: string } | undefined;
  const child = sh(argv[0]!, argv.slice(1), { env: { ...env, LAND_GO_DIR: dir, LAND_GO_PARENT: String(process.pid), LAND_GO_UNTIL: String(Date.now() + timeoutMs) }, timeoutMs, signal });
  void child.then(r => { ended = r; });
  // The child says it is ready through a file; its end or the run's own limit stops this look.
  while (!ended && !existsSync(join(dir, 'ready'))) await new Promise(resolve => setTimeout(resolve, 25));
  if (ended) { rmSync(dir, { recursive: true, force: true }); return { result: ended }; }
  let ready: PreparedChild['ready'] | undefined;
  while (!ready && !ended) {
    // The file may be half written: read it once more a moment later.
    try { ready = JSON.parse(readFileSync(join(dir, 'ready'), 'utf8')); } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
  }
  if (!ready) { const result = await child; rmSync(dir, { recursive: true, force: true }); return { result }; }
  void child.then(() => rmSync(dir, { recursive: true, force: true }));
  let finishPromise: Promise<{ rc: number; out: string }> | undefined;
  return { ready, finish(answer) {
    if (!finishPromise) {
      if (!ended) writeFileSync(join(dir, 'go'), answer);
      finishPromise = child.finally(() => rmSync(dir, { recursive: true, force: true }));
    }
    return finishPromise;
  } };
}

/** RAIL-WAIT-TRAIN-MERGE-IDLE: the ONE locked merge step (the land port and the sims call this). Single writer across workers = the
 *  kernel flock. The merge inherits its locked descriptor so it stays held if the worker dies.
 *  The lock wait and the merge share the same bound; a bound cut / lock
 *  failure is a transport HOLD (requeue, same head) — never a refusal. A merge that ran and exited non-zero is classified by
 *  `landHeld` (rc=1 = a verdict → refused). */
export async function landMergeLocked(o: {
  lockFile: string; argv: string[]; env: NodeJS.ProcessEnv; timeoutMs: number; retryMs: number; signal?: AbortSignal;
  beforeLand?: LandDoor; killGraceMs?: number; governed?: boolean; pacing?: MergePacing; spacingMs?: () => number;
  prepared?: PreparedChild; mergeEvent?: (event: 'train.merge-start' | 'train.merge-end') => void;
}): Promise<{ landed: boolean; held?: boolean; guardInfra?: boolean; refLock?: boolean; detail: string }> {
  let locked: Awaited<ReturnType<typeof withTrainMergeLock<{ rc: number; out: string }>>>;
  const now = o.pacing?.now ?? Date.now;
  const deadline = now() + o.timeoutMs;
  try {
    const basePacing = o.pacing ?? (o.governed ? liveMergePacing() : undefined);
    const pacing = basePacing && o.spacingMs ? { ...basePacing, spacingMs: o.spacingMs() } : basePacing;
    const slot = o.lockFile + '.pace.json';
    locked = await withTrainMergeLock(o.lockFile, async (lockFd) => {
      if (pacing) await waitForMergeSlot(slot, pacing, deadline, o.signal);
      const shut = refusals(o.beforeLand, 'the admission of this landing ended');
      if (shut.length) {
        if (o.prepared) return await o.prepared.finish('no: ' + shut.join(' · '));
        throw new Error(`refused at the merge: ${shut.join(' · ')}`);
      }
      const remaining = deadline - now();
      if (remaining <= 0) throw new Error('merge deadline expired before spawn');
      if (pacing) reserveMergeSlot(slot, pacing); // a crashed child still leaves a paced retry
      o.mergeEvent?.('train.merge-start');
      try {
        return o.prepared ? await o.prepared.finish(JSON.stringify(o.prepared.ready)) : await sh(o.argv[0]!, o.argv.slice(1), { env: o.env, timeoutMs: remaining, signal: o.signal, lockFd, ...(o.killGraceMs !== undefined ? { killGraceMs: o.killGraceMs } : {}) });
      } finally { o.mergeEvent?.('train.merge-end'); if (pacing) reserveMergeSlot(slot, pacing); }
    }, { retryMs: o.retryMs, timeoutMs: o.timeoutMs, signal: o.signal, now });
  } catch (error) {
    if (o.prepared) await o.prepared.finish('no: merge lock failed');
    return { landed: false, held: true, detail: `merge lock: ${String(error)}` };
  }
  if (!locked.ok) {
    if (o.prepared) await o.prepared.finish('no: merge lock unavailable');
    return { landed: false, held: true, detail: `merge lock: ${locked.reason}` };
  }
  return classifyLand(locked.value);
}

function classifyLand(r: { rc: number; out: string }): { landed: boolean; held?: boolean; guardInfra?: boolean; refLock?: boolean; detail: string } {
  const last = r.out.split('\n').filter((l) => /STOP|REFUSE|OK batch-preflight/.test(l)).slice(-1)[0] ?? r.out.split('\n').filter(Boolean).slice(-1)[0] ?? '';
  // The merge API failing (GitHub transport · rate limit) or our timeout is not a verdict on the car → HOLD and requeue.
  if (r.rc !== 0) {
    const mergeStage = /STOP merge rc|graph stopped at merge: failed: gh failed \(rc=/i.test(r.out);
    const guardHold = guardCrashed(r.out)
      || ((r.rc === 124 || r.rc > 128) && !/^REFUSE stale-base-revert:/m.test(r.out) && !mergeStage);
    const held = guardHold || landHeld(r.out, r.rc);
    const verdict = r.out.match(/^REFUSE stale-base-revert:.*$/m)?.[0];
    const tail = r.out.trim().slice(-2000);
    const detail = verdict && !tail.includes(verdict) ? `${verdict}\n${tail}` : held || verdict ? tail : last;
    return { landed: false, held,
      guardInfra: guardHold,
      refLock: isOriginMainRefLock(r.out), detail: `rc=${r.rc}${verdict ? '\n' : ' '}${detail}` };
  }
  return { landed: true, detail: last };
}

/** Only a failed gh call in the merge node permits the train to leave that car behind. */
export function isGhMergeFailure(result: { landed: boolean; detail: string; guardInfra?: boolean; refLock?: boolean }): boolean {
  return !result.landed && !result.guardInfra && !result.refLock && /graph stopped at merge: failed: gh failed \(rc=/i.test(result.detail);
}

/** A merge that failed on a GitHub quota or rate-limit response waits and retries rather than halting or sending back the car. */
export function isGhQuotaMergeFailure(result: { landed: boolean; detail: string; guardInfra?: boolean; refLock?: boolean }): boolean {
  if (result.landed || result.guardInfra || result.refLock) return false;
  if (/\brequeue:\s*HOLD\b/i.test(result.detail)) return false;
  return /gh-quota-wait|gh 한도|gh-governor.*(?:REFUSED|SKIPPED|rc=75)|(?:rate limit|RESOURCE_LIMITS_EXCEEDED|HTTP\s*429\b|was submitted too quickly|abuse detection)/i.test(result.detail)
    || !!detectRateLimit(result.detail);
}

/** Lines the PR adds (a `git diff -U0 base head` text) that are merge conflict markers — such a head never boards. */
export function hasConflictMarkers(addedDiff: string): boolean {
  return addedDiff.split('\n').some((l) => /^\+(<{7}|>{7})( |$)/.test(l));
}

// Failure signature lines omit commit IDs and Bun test durations so the same failure matches across hosts.
const failLines = (o: string) => o.split('\n').filter((l) => /TSC_ERR|result=failed|✗|\bFAIL\b|\(fail\)|timed out/.test(l)).slice(0, 3)
  .map((l) => {
    const line = l.replace(/\b[0-9a-f]{7,40}\b/g, '<sha>').trim();
    return line.includes('(fail)') ? line.replace(/ \[\d+(?:\.\d+)?m?s\]$/, '') : line;
  });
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
export function trainWorkers(workers: number, stateRoot: string): number {
  const doc = { intake: { workers } };
  return (withOpsValues('land-train.yaml', doc, { stateRoot }) as typeof doc).intake.workers;
}

function capacityHosts(): string[] { try { return liveCapacityRanking().ordered; } catch { return []; } }
/** GATE-HOST-ALLOWLIST-FROM-FACTS (Terra must) — the hosts a shard may fall back to after its placed host: the pre-tsc
 *  order when there is one, else the capacity ranking through the same eligibility (ledger rule-out · repeated unmeasured ·
 *  cold bench). An empty list here made a placed non-gate host rc=2 with a ready gate host ranked next. */
export function shardRanked(pretscOrder: readonly string[] | undefined, ranked: () => string[], eligible: (h: string) => boolean): string[] {
  if (pretscOrder) return [...pretscOrder];
  try { return ranked().filter(eligible); } catch { return []; }
}

function liveGateFacts(): readonly HostFact[] {
  const registry = readRatchetRegistry();
  return registry.facts?.hosts ?? [];
}

function gateHosts(facts: readonly HostFact[]): string[] {
  return ratchetGateHosts(facts, loadHostTagSchema()).filter(h => !ledgerRulesOutIn(h, facts));
}

/** One gate snapshot for placement, confirmation and remote fallback. Capacity is a ranking, not membership. */
export function ratchetPool(paths: LivePaths, policy: LandTrainPolicy, cars: readonly Car[], facts = liveGateFacts(), ranked = capacityHosts(), lane: 'train' | 'main' = 'train', nowMs = Date.now()) {
  let lines = '';
  try { lines = readFileSync(paths.ledgerFile, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const repeated = repeatedUnmeasuredHosts(lines, 'ratchet', cars, false, nowMs, policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60);
  const cold = benchedColdHosts(lines, 'ratchet', policy.check.hostUnmeasuredBench, nowMs);
  const suspect = disagreementHosts(lines, 'ratchet', policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60, nowMs);
  const lanes = gateLanes(paths.stateRoot, facts, new Set([...cold, ...suspect]));
  const rank = (hosts: readonly string[]) => [...new Set([...ranked, ...hosts])].filter(h => hosts.includes(h));
  // MAIN-ASKS-THE-FREEST (12-29): the lane of main holds every gate, in the order of the ranking: the most free CPU first, a busy one last. The
  // reserved gate went first before. It is the first name of the alphabet, not a free server: with another one out it was msb1 at load 31, and
  // main was cut there after 706 s while spots took 255 to 321 s. The train lane still never takes the reserved gate,
  // so it often is the free one. Every gate, cold ones too: a reserved host short on memory left main with no host for 1h45m (12-21).
  const { admits } = shardAdmission(paths, 'ratchet', lines, policy, { facts, slots: loadSlots(), ranked: [] });
  const order = (lane === 'main'
    ? rank(gateHosts(facts))
    : rank(lanes.train)).filter(admits);
  const warm = order.filter(h => !repeated.has(h) && !cold.has(h));
  const record = (row: Record<string, unknown>) => {
    try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n'); } catch { /* observation only */ }
  };
  const benched = order.filter(h => cold.has(h));
  if (benched.length) record({ event: 'train.shard-cold-bench', shard: 'ratchet', hosts: benched, applied: !!warm.length });
  if (!warm.length && order.length) record({ event: 'train.ratchet-gate-exclusion-waived', hosts: order, cars: cars.map(c => c.pr) });
  // Main verification has no car to protect: benched hosts ride last instead of leaving, so admission (memory, placement)
  // can still reach them when every warm gate is refused.
  const available = !warm.length ? order : lane === 'main' ? [...warm, ...order.filter(h => !warm.includes(h))] : warm;
  const preferred = available.filter(h => !policy.check.avoidHosts.includes(h));
  return (preferred.length ? preferred : available).map(host => ({ host, spot: policy.check.spotHosts.includes(host) }));
}

export function shardCommand(paths: LivePaths, kind: ShardKind, pr: string, commit: string, main: string, placed: string, ranked: () => string[] = capacityHosts, excluded: ReadonlySet<string> = new Set(), gates?: readonly string[]): [string, string[], Record<string, string>] {
  const allowed = kind === 'ratchet' ? gates ?? gateHosts(liveGateFacts()) : undefined;
  const candidates = [...new Set([placed, ...ranked(), ...(allowed ?? [])])].filter(h => h && (!allowed || allowed.includes(h)));
  const remaining = candidates.filter(h => !excluded.has(h));
  const order = allowed && !remaining.length ? candidates : remaining;
  if (kind === 'tsc') return ['zsh', [join(paths.tools, 'enqueue-tsc-preflight.sh'), pr, commit, main, paths.repo], { LAND_TSC_HOSTS: order.join(' ') }];
  const pinOrder = order.length > 0 || kind === 'ratchet';
  const worker = kind === 'ratchet' ? ['--worker', join(paths.tools, 'enqueue-ratchet-remote.sh')] : [];
  return [process.execPath, [REMOTE_RUNNER, kind, pr, commit, main, '--repo', paths.repo, ...worker, ...(pinOrder ? ['--hosts', order.join(' ')] : [])], {}];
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
  slots: NonNullable<LandChecksPolicy['slots']> | null = loadSlots(), kindOf?: (host: string) => ReserveKind,
  knobs?: (host: string) => KnobCarrier | undefined): Promise<PretscPool> {
  if (!slots || !pool.length) return { hosts: [...pool], row: null };
  const m = await orderByTscMemory(pool, probe, slots, kindOf, knobs);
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
/** The slot gate's probe over ssh · stdout only, async so every pool host is read at once · one answer per host per
 *  slots.probe_cache_sec (process-wide). It names the reservations whose tsc is INSIDE the count it carries: the marker's own process
 *  tree held the same compiler pid both before and after the count. A marker without a running compiler, or one that started or ended
 *  around the count, is not named, so the reservation is still added on top of the outside work. `ls | while read` (not a glob): zsh, the
 *  login shell of the Mac hosts, ends the whole command on an empty glob. */
export const LIVE_SLOT_PROBE_CMD = [
  'PATH="$PATH:/usr/sbin:/sbin:/usr/bin:/bin"; d="$HOME/.cache/op-enqueue-tsc/slots";',
  `tscof() { pgrep -P "$1" -f '[t]sc --noEmit' 2>/dev/null; pgrep -P "$1" 2>/dev/null | while read -r c; do tscof "$c"; done; };`,
  'started() { ls "$d" 2>/dev/null | while read -r f; do p=$(cat "$d/$f" 2>/dev/null); [ -n "$p" ] || continue; for t in "$(tscof "$p" | head -n 1)"; do [ -n "$t" ] && echo "$f $t"; done; done; };',
  `b=$(started); n=$(${SLOT_PROBE}); a=$(started);`,
  `printf '%s\\n' "$b" | while read -r l; do [ -n "$l" ] && printf '%s\\n' "$a" | grep -qxF -- "$l" && echo "\${l%% *}"; done;`,
  `printf '%s\\n' '---PROBE---' "$n"`,
].join(' ');

export function parseLiveSlotProbeOutput(raw: string): { stdout: string; countedIds: string[]; markerAware: boolean } {
  const probeMarker = '---PROBE---';
  const probeIdx = raw.indexOf(probeMarker);
  if (probeIdx >= 0) {
    const countedIds = raw.slice(0, probeIdx).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const stdout = raw.slice(probeIdx + probeMarker.length).trim() + '\n';
    return { stdout, countedIds, markerAware: true };
  }
  const marker = '---SLOTS---';
  const idx = raw.indexOf(marker);
  if (idx < 0) return { stdout: raw, countedIds: [], markerAware: false };
  const stdout = raw.slice(0, idx).trimEnd() + '\n';
  const countedIds = raw.slice(idx + marker.length).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { stdout, countedIds, markerAware: true };
}

let sharedProbe: ((host: string) => Promise<SlotProbeResult>) | null = null;
export function liveSlotProbe(
  execProbe?: (host: string, cmd: string, connectSec: number) => Promise<{ status: number | null; stdout: string }>,
  now: () => number = Date.now,
): (host: string) => Promise<SlotProbeResult> {
  if (!execProbe && sharedProbe) return sharedProbe;
  let connect = 10; let ttl = 0;
  try { const p = loadLandChecksPolicy(); connect = p.sshConnectTimeoutSec; ttl = p.slots?.probeCacheSec ?? 0; } catch { /* default */ }
  const raw = async (host: string): Promise<SlotProbeResult> => {
    const res = execProbe
      ? await execProbe(host, LIVE_SLOT_PROBE_CMD, connect)
      : await sshRead(host, LIVE_SLOT_PROBE_CMD, connect);
    const parsed = parseLiveSlotProbeOutput(res.stdout);
    return {
      status: res.status,
      stdout: parsed.stdout,
      ...(parsed.countedIds.length ? { countedIds: parsed.countedIds } : {}),
      ...(parsed.markerAware ? { markerAware: true } : {}),
    };
  };
  const probe = ttl > 0 ? cachedSlotProbe(raw, ttl, now) : raw;
  if (!execProbe) sharedProbe = probe;
  return probe;
}
let sharedTscReserve: TscSlotReserve | null = null;
function liveTscSlotReserve(slots: NonNullable<LandChecksPolicy['slots']>): TscSlotReserve {
  return (sharedTscReserve ??= createTscSlotReserve({
    probe: liveSlotProbe(),
    slots,
    hostKind: liveReserveKind(),
    knobs: liveKnobLookup(),
  }));
}
function sshRead(host: string, command: string, connect: number, limit: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<{ status: number | null; stdout: string }> {
  return new Promise((done) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connect}`, host, command], { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
    const stop = () => { child.kill('SIGTERM'); };
    const timer = setTimeout(stop, Math.min(connect * 3000, limit.timeoutMs ?? Infinity));
    if (limit.signal?.aborted) stop(); else limit.signal?.addEventListener('abort', stop, { once: true });
    const end = (answer: { status: number | null; stdout: string }) => { clearTimeout(timer); limit.signal?.removeEventListener('abort', stop); done(answer); };
    child.on('close', (code, signal) => end({ status: signal ? 124 : code, stdout }));
    child.on('error', () => end({ status: null, stdout: '' }));
  });
}
/** TRAIN-TSC-ONE-HEAVY-SLOT: does the host run someone else's full type check now? Every road (the shared heavy slot too) ends in a
 *  tsc / tsgo process over a repo. Prints 1 or 0. */
export const TSC_OCCUPIED_PROBE = `if pgrep -f '[t]s(c|go) --noEmit' >/dev/null; then echo 1; else echo 0; fi`;
/** One per process: every car of every train shares the count of checks we run on a host. One process is enough: `land train serve` holds
 *  the queue serve lock (upgrade-handoff.ts refuses a second one); a check any other process runs is seen by the probe above. */
let sharedPretscHosts: PretscHosts | null = null;
function livePretscHosts(): PretscHosts {
  if (sharedPretscHosts) return sharedPretscHosts;
  let connect = 10;
  try { connect = loadLandChecksPolicy().sshConnectTimeoutSec; } catch { /* default */ }
  sharedPretscHosts = new PretscHosts(async (host, limit) => (await sshRead(host, TSC_OCCUPIED_PROBE, connect, limit)).stdout.trim() === '1');
  return sharedPretscHosts;
}

/** Bench only the red host of an independently measured disagreement, and only within the bounded window. */
export function disagreementHosts(lines: string, kind: ShardKind, windowMin: number, nowMs: number): Set<string> {
  const rows: { host: string; verdict: string; key: string; at: number }[] = [];
  for (const line of lines.split('\n')) {
    try {
      const r = JSON.parse(line) as { event?: string; shard?: string; host?: string; verdict?: string; carsKey?: string; main?: string; at?: string; rc?: number };
      const at = Date.parse(r.at ?? '');
      if (r.event !== 'train.shard-attempt' || r.shard !== kind || !r.host || !r.main || !r.carsKey ||
          !Number.isFinite(at) || at > nowMs || (r.verdict !== 'green' && r.verdict !== 'red') ||
          (r.verdict === 'green' ? r.rc !== 0 : r.rc !== 1)) continue;
      rows.push({ host: r.host, verdict: r.verdict, key: JSON.stringify([r.main, r.carsKey]), at });
    } catch { /* an incomplete ledger line is not evidence */ }
  }
  const result = new Set<string>();
  for (const red of rows) {
    if (red.verdict !== 'red' || red.at <= nowMs - windowMin * 60_000) continue;
    if (rows.some(green => green.verdict === 'green' && green.key === red.key && green.host !== red.host)) result.add(red.host);
  }
  return result;
}

/** Repeated unmeasured attempts are scoped to the exact cars and shard; a green attempt resets the count.
 *  A host/native-module failure excludes the host within hostEnvWindowMin so a recovered host automatically re-tests. */
export function repeatedUnmeasuredHosts(lines: string, kind: ShardKind, cars: readonly Car[], hostEnvOnly = false, nowMs = Date.now(), hostEnvWindowMin = 0): Set<string> {
  const key = JSON.stringify(cars.map(c => [c.pr, c.head]).sort((a, b) => Number(a[0]) - Number(b[0])));
  const since = nowMs - hostEnvWindowMin * 60_000;
  const counts = new Map<string, number>();
  for (const line of lines.split('\n')) {
    try {
      const row = JSON.parse(line) as { at?: string; event?: string; shard?: string; carsKey?: string; host?: string; verdict?: string; reason?: string; slotsFull?: boolean };
      if (row.event !== 'train.shard-attempt' || row.shard !== kind || row.carsKey !== key || !row.host || row.slotsFull) continue;
      if (row.verdict !== 'unmeasured') counts.delete(row.host);
      else if (row.reason === 'host/native-module') {
        const at = Date.parse(row.at ?? '');
        if (hostEnvWindowMin > 0 && Number.isFinite(at) && at > since) counts.set(row.host, 2);
      } else if (!hostEnvOnly) counts.set(row.host, (counts.get(row.host) ?? 0) + 1);
    } catch { /* ignore incomplete ledger lines */ }
  }
  return new Set([...counts].filter(([, n]) => n >= 2).map(([host]) => host));
}

/** SHARD-HOST-COLD-BENCH (12-10 18:2x KST: 9 of 22 shard verdicts in 30 min «unmeasured» — every one on the 17:38 spot batch
 *  spot-aws-12101738-* (c8g-2xl · 16 GB · slot cap «0 GB of -1 GB» under the 16 GB reserve) · each new car tried them again, since
 *  repeatedUnmeasuredHosts is scoped to the same cars · a one-car train sat 10–16 min and one ended empty). Host-scoped: the last
 *  `after` attempts of this shard kind on a host — any cars — inside `windowMin` all unmeasured → the host takes no shard of that
 *  kind until the window passes (then one attempt re-probes it · a green clears it). Pure over the train ledger text. */
export function benchedColdHosts(lines: string, kind: ShardKind, bench: { after: number; windowMin: number } | undefined, nowMs: number): Set<string> {
  if (!bench) return new Set();
  const since = nowMs - bench.windowMin * 60_000;
  const trail = new Map<string, string[]>();
  for (const line of lines.split('\n')) {
    if (!line.includes('"train.shard-attempt"')) continue;
    try {
      const row = JSON.parse(line) as { at?: string; event?: string; shard?: string; host?: string; verdict?: string; rc?: number; slotsFull?: boolean };
      if (row.event !== 'train.shard-attempt' || row.shard !== kind || !row.host || row.slotsFull) continue;   // full = not started there, but not cold
      const t = Date.parse(row.at ?? '');
      if (!Number.isFinite(t) || t < since) continue;
      // cold = the runner could not start the check there (rc 2 · no slot / not measured) — a timeout (rc 124) is load, which the
      // pre-tsc host fit benches on its own (freshness.pretsc_host_fit)
      const v = trail.get(row.host) ?? []; v.push(row.verdict === 'unmeasured' && row.rc === 2 ? 'cold' : 'warm'); trail.set(row.host, v);
    } catch { /* ignore incomplete ledger lines */ }
  }
  return new Set([...trail].filter(([, v]) => v.length >= bench.after && v.slice(-bench.after).every(x => x === 'cold')).map(([h]) => h));
}

export function ratchetRuns(output: string, rc?: number) {
  const runs = Array.from(output.matchAll(/^RATCHET_HOST host=(\S+) sec=(\d+) result=(passed|failed|unmeasured) rc=(\d+)$/gm),
    ([, host, sec, result, rc]) => ({ host: host!, sec: Number(sec), rc: Number(rc),
      verdict: result === 'passed' ? 'green' : result === 'failed' ? 'red' : 'unmeasured' }));
  // A train timeout interrupts synchronous SSH before the dispatcher can report its result.
  if (rc === 124) {
    const last = Array.from(output.matchAll(/^RATCHET_(START|HOST|BUSY) host=(\S+)(?: at=(\d+))?/gm)).at(-1);
    if (last?.[1] === 'START' && last[3]) runs.push({ host: last[2]!, rc, verdict: 'unmeasured',
      sec: Math.max(0, Math.round((Date.now() - Number(last[3])) / 1000)) });
  }
  return runs;
}

type ShardResources = {
  facts: readonly HostFact[];
  ranked: readonly string[];
  slots: ReturnType<typeof loadSlots>;
  evidence?: readonly HostFact[];
};

/** The word a shard's preflight lines start with: the gates run in the script of the types. */
const says = (kind: ShardKind): string => kind === 'gates' ? 'TSC' : kind.toUpperCase();

function shardResources(kind: ShardKind): ShardResources {
  if (kind === 'ratchet') return { facts: liveGateFacts(), ranked: [], slots: loadSlots() };
  let facts: readonly HostFact[] = [];
  try {
    const rf = require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js');
    facts = rf.resourceFacts({ fresh: true }).hosts;
  } catch { /* unknown hosts stay ruled out */ }
  return { facts, ranked: capacityHosts(), slots: loadSlots() };
}

function resourceRow(paths: LivePaths, shard: ShardKind, event: string, fields: Record<string, unknown> = {}) {
  try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event, shard, ...fields }) + '\n'); }
  catch { /* observation only */ }
}

// One resource refusal applies across cars, even when the ordinary cold bench would waive the last exclusion.
function shardAdmission(paths: LivePaths, kind: ShardKind, lines: string, policy: LandTrainPolicy, { facts, slots }: ShardResources) {
  const bench = policy.check.hostUnmeasuredBench && benchLimits(paths.stateRoot, policy.check.hostUnmeasuredBench);
  const windowMin = bench?.windowMin;
  const now = Date.now();
  const skipWindow = windowMin ? windowMin * 60_000 : policy.check.timeoutSec * 1000;
  const reported = new Set<string>();
  const until = new Map<string, number>();
  const scan = (lines: string, asOf: number) => {
    for (const line of lines.split('\n')) {
      if (!line.includes('"train.shard-resource-')) continue;
      try {
        const row = JSON.parse(line);
        const at = Date.parse(row.at);
        if (!(at <= asOf && at + skipWindow > asOf)) continue;
        if (row.event === 'train.shard-resource-skip') reported.add(row.host.toLowerCase());
        if (windowMin && row.event === 'train.shard-resource-refusal' && row.shard === kind)
          until.set(row.host, Math.max(until.get(row.host) ?? 0, at + (row.slotsFull === true ? bench!.slotFullMin * 60_000 : skipWindow)));
      } catch { /* partial ledger row */ }
    }
  };
  scan(lines, now);
  if (!slots) resourceRow(paths, kind, 'train.shard-floor-unreadable');
  const skipped = new Set<string>();
  const admits = (host: string) => {
    if (skipped.has(host)) return false;
    const fact = facts.find(f => f.host.toLowerCase() === host.toLowerCase());
    const total = (fact?.guardian?.capacity as { memGb?: number } | undefined)?.memGb;
    // Installed RAM is an upper bound, never a substitute for a lower free-memory reading.
    const capacity = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : undefined;
    const free = fact?.memAvailGb;
    const ramGb = free != null && Number.isFinite(free) ? Math.min(free, capacity ?? free) : capacity;
    const floorGb = slots && memFloorGb(kind, hostSlots(slots, fact), reserveKindOf(fact));
    const untilMs = (until.get(host) ?? 0) > now ? until.get(host) : undefined;
    if (!untilMs && !(floorGb && ramGb != null && ramGb < floorGb)) return true;
    skipped.add(host);
    const key = host.toLowerCase();
    // Independent train and main verifiers can hold the same old snapshot. Recheck under
    // the lock only on a new report. A previous report never affects eligibility.
    if (!reported.has(key)) try {
      withFileLockSync(paths.ledgerFile + '.resource-skip.lock', () => {
        if (existsSync(paths.ledgerFile)) scan(readFileSync(paths.ledgerFile, 'utf8'), Date.now());
        if (reported.has(key)) return;
        resourceRow(paths, kind, 'train.shard-resource-skip', { host, ramGb, floorGb, untilMs });
        reported.add(key);
      }, { maxTries: 1 });
    } catch { /* observation only */ }
    return false;
  };
  return { admits, skipped };
}

// Prefer per-host probe evidence. A summary with host= empty can cover both a full host and an unreachable one.
function refusedHosts(out: string, chosen: string): string[] {
  const tried = /^LAND_CHECK_TRIED (.+)$/m.exec(out)?.[1];
  const hosts = new Set<string>();
  for (const item of tried?.split(',') ?? []) {
    const match = /^([^:]+):skipped:(?:slots_full|mem_available)/.exec(item);
    if (match) hosts.add(match[1]!);
  }
  for (const m of out.matchAll(/^RATCHET_(?:BUSY host=(\S+)|SKIP host=(\S+) reason=(?:slots full|mem available))/gm))
    hosts.add((m[1] ?? m[2])!);
  const result = /^\w+_PREFLIGHT result=unmeasured\b.*$/m.exec(out)?.[0];
  if (result && /\breason=(?:no-free-slot|ratchet-slot-busy|insufficient-memory|out-of-memory|oom|(?:head|base)-tsc-rc-137)(?:\s|$)/.test(result)) {
    const host = /\bhost=(\S+)/.exec(result)?.[1];
    if (host || !tried) hosts.add(host ?? chosen);
  }
  return [...hosts];
}

/** The runner says of this host that its slots were all taken, and says nothing else of it. Work in a slot ends in minutes, so the host is
 *  back soon. Low memory, a fault, or a reason that cannot be read is not that. */
function slotsOnly(out: string, host: string): boolean {
  const said = [...out.matchAll(/^LAND_CHECK_TRIED (.+)$/gm)].flatMap(m => m[1]!.split(',')).filter(item => item.startsWith(`${host}:`)).map(item => item.slice(host.length + 1));
  for (const m of out.matchAll(/^RATCHET_SKIP host=(\S+) reason=(.+)$/gm)) if (m[1] === host) said.push(`skipped:${m[2]!.replace(/\s/g, '_')}`);
  return said.length > 0 && said.every(why => /^skipped:slots_full(?:_|:|$)/.test(why)) && !/\breason=(?:insufficient-memory|out-of-memory|oom)\b/.test(out);
}

/** Fallbacks for a ratchet suite timeout must have a fresh, strictly lower per-core load than the first host. */
export function ratchetLowerLoadHosts(first: string, eligible: readonly string[], facts: readonly HostFact[], policy: CapacityPolicy, now: number): string[] {
  const byHost = new Map(facts.map(f => [f.host, f]));
  const load = (host: string): number | null => {
    const f = byHost.get(host);
    const at = f?.loadAt ? Date.parse(f.loadAt) : NaN;
    if (!f || typeof f.ncpu !== 'number' || !Number.isFinite(f.ncpu) || f.ncpu <= 0 || typeof f.load1 !== 'number' || !Number.isFinite(f.load1) || f.load1 < 0 || !Number.isFinite(at) || at > now || now - at > policy.maxFactAgeMin * 60_000) return null;
    return f.load1 / f.ncpu;
  };
  const baseline = load(first);
  if (baseline === null) return [];
  const lower = [...new Set(eligible)].filter(host => host !== first && load(host) !== null && load(host)! < baseline);
  return capacityRouteOrder(lower.map(host => byHost.get(host)!), policy, now);
}

/** One check shard (the v1 preflight scripts, one per shard) on one pool host · a spot host that dies under it = preempted. */
export async function runShard(paths: LivePaths, policy: LandTrainPolicy, kind: ShardKind, host: { host: string; spot: boolean }, commit: string, main: string, cars: readonly Car[], pretscHosts?: readonly string[], pretscPrePool?: readonly string[], runtime?: { fast?: boolean; /** kind tsc of the fast lane: the types alone */ typesOnly?: boolean; baseline?: ReturnType<typeof mainRatchetGate>; signal?: AbortSignal; timeoutMs?: number; gates?: readonly string[]; excluded?: ReadonlySet<string>; resources?: ShardResources; execute?: typeof sh; first?: boolean; slotReserve?: TscSlotReserve; now?: () => number }): Promise<ShardResult> {
  if (runtime?.signal?.aborted) return { verdict: 'unmeasured', detail: `${pretscHosts ? 'pre-' : ''}${kind}@- rc=124 · aborted`, signature: `${kind}:124` };
  let lines = '';
  try { lines = readFileSync(paths.ledgerFile, 'utf8'); } catch { /* first attempt */ }
  const resources = runtime?.resources ?? shardResources(kind);
  const { admits, skipped } = shardAdmission(paths, kind, lines, policy, resources);
  const empty = (): ShardResult => {
    if (skipped.size) {
      resourceRow(paths, kind, 'train.shard-no-capable-host', { hosts: [...skipped] });
      return { verdict: 'unmeasured', detail: `${kind}: no capable host`, signature: `${kind}:no-capable-host` };
    }
    return kind === 'ratchet'
      ? { verdict: 'unmeasured', detail: 'ratchet: no gate host', signature: 'ratchet:no-gate-host' }
      : { verdict: 'unmeasured', detail: `${kind}: no eligible shard host`, signature: `${kind}:no-eligible-host` };
  };
  const now = runtime?.now ?? Date.now;
  let chosen: string | undefined;
  let pretscOrder: string[] | undefined;
  let ranked: () => string[];
  let gates: readonly string[] | undefined;
  if (kind === 'ratchet') {
    // The gate snapshot predates this check's first attempt. Never waive its host fault on fallback.
    const excluded = repeatedUnmeasuredHosts(lines, kind, cars, true, now(), policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60);
    const pool = runtime?.gates ?? ratchetPool(paths, policy, cars, resources.facts, undefined, 'train', now()).map(h => h.host);
    const capable = pool.filter(h => !excluded.has(h) && !runtime?.excluded?.has(h) && admits(h));
    gates = capable;
    chosen = capable.includes(host.host) ? host.host : capable[0];
    if (!chosen) return empty();
    ranked = () => capable;
  } else {
    const excluded = repeatedUnmeasuredHosts(lines, kind, cars, false, now(), policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60);
    const lanes = gateLanes(paths.stateRoot, resources.facts, benchedColdHosts(lines, 'ratchet', policy.check.hostUnmeasuredBench, now()));
    for (const h of lanes.main) if (!lanes.train.includes(h)) excluded.add(h);
    // SHARD-HOST-COLD-BENCH: a cold host is skipped while any other host is eligible — never the reason a shard has no host at all
    const cold = benchedColdHosts(lines, kind, policy.check.hostUnmeasuredBench, now());
    const base = (h: string) => Boolean(h) && !runtime?.excluded?.has(h) && !excluded.has(h) && !ledgerRulesOutIn(h, resources.facts) && admits(h);
    const warmLeft = [host.host, ...(pretscHosts ?? []), ...resources.ranked].some(h => base(h) && !cold.has(h));
    if (cold.size) try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-cold-bench', shard: kind, hosts: [...cold], applied: warmLeft }) + '\n'); } catch { /* observation only */ }
    const eligible = (h: string) => base(h) && !(warmLeft && cold.has(h));
    pretscOrder = pretscHosts?.filter(eligible);
    if (pretscHosts && pretscPrePool) {
      const e = eligiblePretscOrder(pretscHosts, pretscPrePool, (h) => Boolean(eligible(h)));
      pretscOrder = e.hosts;
      if (e.fellBack) try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.pretsc-host-mem', pr: cars[0]?.pr, head: cars[0]?.head, reason: NO_TSC_MEMORY_ELIGIBLE, memPool: pretscHosts, hosts: e.hosts }) + '\n'); } catch { /* observation only */ }
    }
    chosen = pretscOrder ? pretscOrder[0] : [host.host, ...resources.ranked].find(eligible);
    if (!chosen) return empty();
    ranked = () => shardRanked(pretscOrder, () => [...resources.ranked], eligible);
  }
  const reserve = kind === 'tsc' && resources.slots
    ? runtime?.slotReserve ?? (!runtime?.execute ? liveTscSlotReserve(resources.slots) : undefined) : undefined;
  const candidates = [...new Set([chosen, ...ranked()])];
  let order = gatePlacement(now(), undefined, paths.stateRoot, runtime?.resources)({
    kind, purpose: 'tsc', action: 'test-shard', first: runtime?.first, deferSelectionRecord: !!reserve,
    candidates: candidates.filter(h => !spotDrain(paths.stateRoot, h)).map(host => ({ host })) });
  if (runtime?.first) {
    // MAIN-CHECK-SEAT: 12-23 one host used up the whole deadline 5 times in 5 and placement, which looks at load alone, kept choosing it.
    const failing = repeatedUnmeasuredHosts(lines, kind, cars);
    order = [...order.filter(h => !failing.has(h)), ...order.filter(h => failing.has(h))];
  }
  if (!order.length) return { verdict: 'unmeasured', measuredHost: chosen, detail: kind + ': queued for guardian capacity', signature: kind + ':no-free-slot' };
  chosen = order[0]!;
  // Gate placement is not load ordered. Pass only measured, lighter fallback hosts to the ratchet dispatcher.
  const ratchetOrder = kind === 'ratchet' ? (() => {
    try { return [chosen!, ...ratchetLowerLoadHosts(chosen!, order, resources.facts, loadCapacityPolicy(), Date.now())]; }
    catch { return [chosen!]; }
  })() : order;
  ranked = () => ratchetOrder;
  if (gates) gates = ratchetOrder;
  // The main check goes host by host itself, so that the seat below is always on the host that measures.
  if (runtime?.first) { ranked = () => [chosen!]; if (gates) gates = [chosen]; }
  const defaultTimeoutMs = (pretscOrder ? policy.freshness.pretscTimeoutSec : policy.check.timeoutSec) * 1000;
  const timeoutMs = Math.max(1, Math.min(defaultTimeoutMs, runtime?.timeoutMs ?? defaultTimeoutMs));
  const deadlineAt = now() + timeoutMs;
  let releaseSlot: (() => void) | undefined;
  let confirmSlotStarted: (() => void) | undefined;
  let slotReservationId: string | undefined;
  const takeSlot = async (hosts: readonly string[]): Promise<ShardResult | null> => {
    const acquired = await reserve!.acquire(hosts, { signal: runtime?.signal, timeoutMs: Math.max(1, deadlineAt - now()) });
    if (!acquired.ok) {
      if (acquired.reason === 'aborted' || acquired.reason === 'timeout')
        return { verdict: 'unmeasured', detail: `${pretscOrder ? 'pre-' : ''}${kind}@- rc=124 · ${acquired.reason}`, signature: `${kind}:124` };
      return acquired.reason === 'no-free-slot'
        ? { verdict: 'unmeasured', measuredHost: '', detail: `${kind}: no free slot`, signature: `${kind}:no-free-slot` }
        : { verdict: 'unmeasured', measuredHost: '', detail: `${kind}: slots unmeasured`, signature: `${kind}:unmeasured` };
    }
    if (!recordHostDispatch(acquired.host, 'test-shard', { stateRoot: paths.stateRoot, nowMs: now() })) {
      acquired.release();
      return { verdict: 'unmeasured', detail: `${kind}: selected host could not be recorded`, signature: `${kind}:selection-unmeasured` };
    }
    releaseSlot = acquired.release;
    confirmSlotStarted = acquired.confirmStarted;
    slotReservationId = acquired.id;
    chosen = acquired.host;
    ranked = () => [acquired.host];
    if (gates) gates = [acquired.host];
    return null;
  };
  if (reserve) { const refused = await takeSlot(order); if (refused) return refused; }
  if (deadlineAt - now() <= 0) {
    releaseSlot?.();
    return { verdict: 'unmeasured', detail: `${pretscOrder ? 'pre-' : ''}${kind}@- rc=124 · timeout`, signature: `${kind}:124` };
  }
  const pr = String(cars[0]?.pr ?? 1);
  const command = (): [string, string[], Record<string, string>] => runtime?.fast
    ? [process.execPath, [REMOTE_RUNNER, 'tsc', pr, commit, main, '--repo', paths.repo, '--hosts', (reserve ? [chosen!] : order).join(' ')], runtime.typesOnly ? {} : { LAND_TRAIN_FAST: '1', ...(kind === 'gates' ? { LAND_TRAIN_TYPES: '0' } : {}) }]
    : shardCommand(paths, kind, pr, commit, main, chosen!, ranked, undefined, gates);
  let [cmd, args, extra] = command();
  const spent = new Set([chosen!]);
  const rest = () => order.filter(h => !spent.has(h));
  const startedAt = now();
  const killGraceCapMs = (policy.check.killGraceSec ?? 10) * 1000;
  const execute = async (argv: string[]) => {
    const leftMs = deadlineAt - now();
    const graceMs = leftMs > killGraceCapMs ? killGraceCapMs : Math.floor(leftMs / 2);
    const runTimeoutMs = leftMs - graceMs;
    if (leftMs <= 0 || runTimeoutMs <= 0) return { rc: 124, out: `${says(kind)}_PREFLIGHT result=unmeasured host=${chosen} · deadline exhausted` };
    const stop = new AbortController();
    const signal = runtime?.signal ? AbortSignal.any([runtime.signal, stop.signal]) : stop.signal;
    const done = trackSpotBody(paths.stateRoot, chosen!, { kind: 'test-shard', shard: kind, commit, main });
    const unwatch = watchSpotDrain(paths.stateRoot, chosen!, () => stop.abort());
    try {
      const result = await (runtime?.execute ?? sh)(cmd, argv, { env: { ...process.env, LAND_TSC_NO_CACHE: '1', LAND_RATCHET_FALLBACK: '', ...(slotReservationId ? { LAND_TSC_SLOT_ID: slotReservationId, ...(rest().length ? { [SLOT_WAIT_ENV]: String(Math.ceil(resources.slots?.pollSec ?? 15)) } : {}) } : {}), ...extra }, timeoutMs: runTimeoutMs, killGraceMs: graceMs, signal, onStarted: confirmSlotStarted });
      // An interrupted process can exit with any code; it did not complete a measurement.
      return stop.signal.aborted ? { ...result, rc: 124 } : result;
    } finally { unwatch(); done(); }
  };
  const normalize = (run: RatchetRun) => ({ ...run, out: run.out.replace(/^TSC_ERR RATCHET_TEST /gm, 'RATCHET_TEST ') });
  const sit = () => runtime?.first ? takeHostSeat(paths.stateRoot, 'main-check', chosen!, Date.now() + Math.max(0, deadlineAt - now())) : undefined;
  let leaveSeat = sit();
  let r: RatchetRun;
  try {
    let raw = await execute(args);
    // The check is bound to the reserved host and waits for its slot only briefly while another host is left. A host that measured nothing (filled up or went away after the reservation) gives its
    // slot back and the next host is tried, each once, inside the same deadline.
    while (reserve && raw.rc !== 0 && raw.rc !== 124 && !runtime?.signal?.aborted && /^TSC_PREFLIGHT result=unmeasured\b/m.test(raw.out)) {
      const next = rest();
      if (!next.length || deadlineAt - now() <= 0) break;
      resourceRow(paths, kind, 'train.shard-resource-refusal', { host: chosen, rc: raw.rc, next, ...(slotsOnly(raw.out, chosen!) ? { slotsFull: true } : {}) });
      releaseSlot?.();
      releaseSlot = undefined;
      if (await takeSlot(next)) break;
      spent.add(chosen!);
      [cmd, args, extra] = command();
      raw = await execute(args);
    }
    while (runtime?.first && ![0, 1, 124].includes(raw.rc) && !runtime.signal?.aborted && rest().length && deadlineAt - now() > 0) {
      const tried = raw.out.split('\n').filter(line => line.startsWith('RATCHET_HOST '));
      leaveSeat?.();
      chosen = rest()[0]!;
      spent.add(chosen);
      if (gates) gates = [chosen];
      leaveSeat = sit();
      [cmd, args, extra] = command();
      raw = await execute(args);
      raw = { ...raw, out: [...tried, raw.out].join('\n') };
    }
    if (runtime?.signal?.aborted && !cars.length) return { verdict: 'unmeasured', detail: 'Main check superseded' };
    if (runtime?.fast && runtime.baseline && cars.length && raw.out.includes('TSC_ERR fast check failed: fast-ratchets')) {
      raw = await runtime.baseline.compare(main, normalize(raw), async () =>
        normalize(await execute([REMOTE_RUNNER, 'tsc', '1', main, main, ...args.slice(5)])), { cars, commit, gate: 'fast-ratchets' });
    }
    r = kind === 'ratchet' && cars.length && runtime?.baseline
      ? await runtime.baseline.compare(main, raw, () => execute(shardCommand(paths, kind, '1', main, main, chosen!, ranked, undefined, gates)[1]), { cars, commit, gate: 'ratchet' })
      : raw;
  } finally {
    leaveSeat?.();
    releaseSlot?.();
  }
  // PRETSC-TIMEOUT-MEASURED (12-08): the attempt row carries its wall time, so a host's p50 and its tail are read from the ledger.
  const sec = Math.round((now() - startedAt) / 1000);
  const placed = chosen === host.host ? host : { host: chosen!, spot: policy.check.spotHosts.includes(chosen!) };
  const result = finishShard(paths, kind, placed, chosen!, cars, !!pretscOrder, timeoutMs, sec, r, { main, fast: !!runtime?.fast, policy, commit, now });
  // The crash may be outside the two-line tail and signature.
  if (result.verdict !== 'green' && infraRedOf(r.out, policy)) result.infra = true;
  for (const refused of refusedHosts(r.out, chosen!))
    resourceRow(paths, kind, 'train.shard-resource-refusal', { host: refused, rc: r.rc, ...(slotsOnly(r.out, refused) ? { slotsFull: true } : {}) });
  if (kind === 'ratchet') {
    const prior = ratchetRuns(r.out, r.rc).slice(0, -1).filter(run => run.verdict === 'unmeasured');
    if (prior.length) result.priorUnmeasured = prior;
    // A suite timeout must not fall back again through the outer train pool without load evidence.
    if (result.verdict !== 'green' && /reason=wall-timeout-\d+s\b/u.test(r.out)) result.signature = 'ratchet:no-independent-host';
  }
  return result;
}

export function unmeasuredReasonLine(out: string): string | undefined {
  const lines = out.split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  const preflight = lines.filter(l => /^\w+_PREFLIGHT result=unmeasured\b/u.test(l));
  if (preflight.length) return preflight.filter(l => !/\breason=all-gate-hosts-unmeasured\b/u.test(l)).at(-1) ?? preflight.at(-1);
  return lines.find(l => /\bRATCHET_INCOMPLETE\b/u.test(l))
    ?? lines.filter(l => /^RATCHET_HOST\b.*\bresult=unmeasured\b/u.test(l)).at(-1)
    ?? lines.at(-1)?.slice(0, 300);
}

export function finishShard(paths: LivePaths, kind: ShardKind, host: { host: string; spot: boolean }, chosen: string,
  cars: readonly Car[], pretscOrder: boolean, timeoutMs: number, sec: number, r: { rc: number; out: string; truncated?: boolean },
  metaOrCommit?: string | { main?: string; fast?: boolean; policy?: LandTrainPolicy; commit?: string; now?: () => number }): ShardResult {
  const meta = typeof metaOrCommit === 'string' ? { commit: metaOrCommit } : metaOrCommit;
  const runs = kind === 'ratchet' ? ratchetRuns(r.out, r.rc) : [];
  const last = runs.at(-1);
  const preflight = kind === 'ratchet' ? undefined : r.out.split('\n').filter(line => line.startsWith(`${says(kind)}_PREFLIGHT `)).at(-1);
  const remote = preflight && /\shost=(\S+)/.exec(preflight)?.[1];
  const identified = Boolean(kind === 'ratchet' ? last?.host && last.host !== '-' && last.verdict === 'red' && last.rc === r.rc : remote && remote !== '-');
  const nonMeasuredTsc = (kind === 'tsc' || kind === 'gates') && r.rc !== 0 && (r.rc !== 1 || !/^TSC_PREFLIGHT result=failed\b/m.test(r.out));
  let verdict: ShardResult['verdict'] = r.rc === 0 ? 'green' : unmeasuredRc(r.rc) || (pretscOrder && nonMeasuredTsc) ? 'unmeasured' : 'red';
  // A measured failure can follow an internal fallback. Never attribute it to the placement by default.
  const actual = verdict === 'red' && kind !== 'isolation' && !identified ? null
    : last?.host ?? (remote && remote !== '-' ? remote : chosen);
  const scope = { ...(meta?.main ? { main: meta.main } : {}), ...(meta?.fast ? { fast: true } : {}), ...(pretscOrder ? { pretsc: true } : {}) };
  if (actual && r.rc !== 0 && spotDrain(paths.stateRoot, actual)?.signal === 'interrupt') {
    appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt',
      shard: kind, host: actual, sec, rc: r.rc, partial: true, verdict: 'unmeasured', outcome: 'infra-retry',
      carsKey: JSON.stringify(cars.map(c => [c.pr, c.head])), ...scope }) + '\n');
    return { verdict: 'preempted', measuredHost: actual, detail: kind + ' interrupted', infra: true };
  }
  const raw = r;
  // Only explicitly named, independently proven flaky tests are excluded; incomplete or unnamed reds stay red.
  if (kind === 'ratchet' && cars.length && r.rc === 1 && !ratchetMeasurementIssue(r.out) && !/terminated by signal|\brc=124\b|timed out after/i.test(r.out) && !(meta?.policy && infraRedOf(r.out, meta.policy))) {
    r = baselineRatchet(r, unsteadyTestNames(paths.stateRoot));
    if (r.rc === 0) verdict = 'green';
  }
  const errors = failLines(r.out);
  const detail = `${pretscOrder ? 'pre-' : ''}${kind}@${actual ?? 'unknown'} rc=${r.rc}${r.rc === 0 && r.out.includes('ratchet preexisting-only') ? ' preexisting-only' : ''} · ${r.out.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300)}`;
  const missing = verdict === 'red' && r.rc === 1 && meta?.commit && identified && !r.truncated
    ? missingDependencies(kind, r.out, cars, () => git(paths.repo, ['show', meta.commit + ':package.json']).out) : [];
  let infra = false;
  if (verdict !== 'green') {
    let policy = meta?.policy;
    if (!policy) { try { policy = parseLandTrainPolicyText(loadLandTrainPolicyFile()); } catch { /* policy optional */ } }
    if (policy && infraRedOf(r.out, policy)) infra = true;
  }
  if (kind === 'ratchet' && meta?.commit && !infra && (raw.rc === 0 || raw.rc === 1) && !ratchetMeasurementIssue(raw.out)) {
    try { observeTestOutcomes(paths.stateRoot, meta.commit, raw.out, new Date()); }
    catch (error) { console.error('LAND unsteady test observation unavailable', error); }
  }
  const slotsFull = verdict === 'unmeasured' && !infra && actual && slotsOnly(r.out, actual) ? { slotsFull: true } : {};
  const unmeasuredReason = verdict === 'unmeasured' || infra ? unmeasuredReasonLine(r.out) : undefined;
  const attemptVerdict = verdict === 'green' ? 'green' : (infra || nonMeasuredTsc) ? 'unmeasured' : verdict;
  const carsKey = JSON.stringify(cars.map(c => [c.pr, c.head]).sort((a, b) => Number(a[0]) - Number(b[0])));
  const attemptRuns = runs.length
    ? runs.map((run, idx) => idx === runs.length - 1 && run.verdict === 'red' && infra ? { ...run, verdict: 'unmeasured' } : run)
    : [{ host: actual, verdict: attemptVerdict, sec, rc: r.rc }];
  const attemptMs = (meta?.now ?? Date.now)();
  const attemptAt = new Date(attemptMs).toISOString();
  for (const run of attemptRuns)
    try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: attemptAt, event: 'train.shard-attempt', shard: kind, ...run, ...(missing.length && run.host === actual ? { verdict: 'unmeasured', reason: 'host/native-module' } : {}), carsKey, timeoutSec: timeoutMs / 1000, ...scope, ...(infra ? { infra: true } : {}), ...slotsFull, ...(run.verdict === 'unmeasured' && unmeasuredReason && !missing.length ? { reason: unmeasuredReason } : {}) }) + '\n'); } catch { /* next attempt starts without this history */ }
  if (missing.length && actual) {
    const reason = `${kind}@${actual} rc=${r.rc} · host/native-module · ${missing.join(', ')}`;
    try { observeMissingDependency(paths.stateRoot, actual, reason, attemptMs); } catch (e) {
      console.error('train host observation failed', actual, String(e));
    }
    return { verdict: 'unmeasured', detail: reason, signature: `${kind}:host-env:native-module`, measuredHost: actual };
  }
  if (verdict === 'green') return { verdict, detail, measuredHost: actual };
  if (verdict === 'unmeasured') return { verdict: host.spot && actual === host.host && r.rc !== 2 ? 'preempted' : verdict, detail, measuredHost: actual, signature: `${kind}:${r.rc}`, ...(infra ? { infra: true } : {}), ...slotsFull };
  return { verdict, detail: pretscOrder ? `${detail} · ${errors.join(' | ').slice(0, 600)}` : detail, signature: JSON.stringify([kind, r.rc, errors]), failingTests: ratchetNames(r.out), measuredHost: actual, failingFiles: [...new Set(namedFiles(r.out))], ...(infra ? { infra: true } : {}) };
}

/** LAND-TRAIN-BATCH-RESTORE: the code revision this process LOADED (a file swapped under it later does not change it). */
const LOADED_REVISION: string | null = (() => { try { return (require('../../version/code-revision.js') as typeof import('../../version/code-revision.js')).codeRevision() ?? null; } catch { return null; } })();


/** LAND-REFUSAL-PATTERN: the guardian ledger's verdict on one host (receipt-rehome hostUnavailable · unreadable ledger = not ruled out). */
function ledgerRulesOut(host: string): boolean {
  try {
    const rf = require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js');
    return ledgerRulesOutIn(host, rf.resourceFacts({ fresh: true }).hosts);
  } catch { return true; }
}
/** The ledger verdict over given facts: unavailable · registry health not ready · GUARDIAN's `eligible.tsc=0` knob
 *  (GUARDIAN-CAPACITY-KNOBS-IN-LEDGER · terra #46009 r1: the pinned policy pool and the shard re-pick must honour it too). */
export function ledgerRulesOutIn(host: string, hosts: readonly import('../../kit/resource-facts/types.js').HostFact[]): boolean {
  const { hostUnavailable } = require('../receipt-rehome.js') as typeof import('../receipt-rehome.js');
  const fact = hosts.find((h) => h.host.toLowerCase() === host.toLowerCase());
  return hostUnavailable(host, hosts, { unknown: 'rule-out' }) !== null
    || (fact?.registryHealth != null && fact.registryHealth !== 'ready')
    || eligibleOverride(fact, 'tsc') === false;
}

/** LAND-REFUSAL-PATTERN — the supervisor's live doors (body.ts TrainPorts.supervise): the land body's ledger tail · one signal-board
 *  line per act (owner = the act's address · receptor vocabulary health.stall — the land lane stalls on one cause · subscribers =
 *  the accountable ⊕ cross-check) · liaison-map up · the KPI file graphs/loop-agents/train-manager/agent.yaml reads. */
/** KNOB-LEDGER (ELAN-V2 · kit/elan-ledger path policy): the train manager's knob ledger <stateRoot>/elan/<address>/knobs.jsonl ·
 *  a freeze's Rx goes to the parent (liaison-map up of the supervisor · else OP) in <stateRoot>/elan/<address>/rx.jsonl. */
function liveKnobs(stateRoot: string): NonNullable<TrainPorts['knobs']> {
  const el = require('../../kit/elan-ledger/index.js') as typeof import('../../kit/elan-ledger/index.js');
  const elan = supervisorAddress();
  const policy = () => el.loadElanLedgerPolicy();
  return {
    elan, policy,
    parent: () => liveSupervise(stateRoot).upOf(elan) ?? policy().rx.successionTail[0]!,
    read: () => el.readKnobs(el.knobPath(stateRoot, elan, policy())),
    append: rows => el.appendKnob(el.knobPath(stateRoot, elan, policy()), rows),
    escalate: rows => { el.appendRxOnce(el.rxPath(stateRoot, 'default', { elan }, policy()), rows); },
  };
}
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
    async act(s, now) { await (await import('./manager-act.js')).managerAct(stateRoot, s.remedies, s.now.top, now); },
    remedy: { stateRoot, levers: liveSelfLevers(accountable, stateRoot) },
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

function matchingTrainContracts(
  rows: readonly Record<string, unknown>[], pr: number, head: string, patchId: string,
  same: (oldHead: string, newHead: string) => boolean,
): Record<string, unknown>[] {
  if (!/^[a-f0-9]{40}$/u.test(patchId)) return [];
  return rows.filter(row => row !== null && typeof row === 'object' && row.kind === 'contract' && row.pr === pr &&
    typeof row.goal === 'string' && row.goal.trim() && typeof row.odi === 'string' && /^[a-f0-9]{40}$/u.test(row.odi) &&
    (row.odi === patchId || (typeof row.head === 'string' && same(row.head, head))));
}

export function trainLifeIdentity(
  rows: readonly Record<string, unknown>[], pr: number, head: string, patchId: string,
  same: (oldHead: string, newHead: string) => boolean,
): { goal: string; pr: number; odi: string } | null {
  const matches = matchingTrainContracts(rows, pr, head, patchId, same);
  const keys = new Set(matches.map(row => JSON.stringify([row.goal, row.odi])));
  if (keys.size !== 1) return null;
  return { goal: matches[0]!.goal as string, pr, odi: matches[0]!.odi as string };
}

/** TRAIN-CLASSIFY-MEMORY: the re-check / flaky-hold memory file next to the queue (`classify-memory.json`) — read-merge-write on
 *  every mark (two trains run side by side), newest `keep` cars kept. A serve restart reads it back. */
export function trainClassifyMemory(file: string, keep = 400): NonNullable<TrainPorts['classifyMemory']> {
  const read = (): TrainClassifyMemory => {
    try { const m = JSON.parse(readFileSync(file, 'utf8')) as Partial<TrainClassifyMemory>; return { rechecked: m.rechecked ?? {}, flaky: m.flaky ?? {} }; }
    catch { return { rechecked: {}, flaky: {} }; }
  };
  const trim = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).slice(-keep));
  return {
    load: read,
    mark(kind, pr, head, n = 1, key) {
      const m = read();
      if (kind === 'rechecked') { delete m.rechecked[String(pr)]; m.rechecked[String(pr)] = head; }
      else { delete m.flaky[String(pr)]; m.flaky[String(pr)] = { head, n, ...(key?.length ? { key: [...key] } : {}) }; }
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify({ rechecked: trim(m.rechecked), flaky: trim(m.flaky) }) + '\n');
        renameSync(tmp, file);
      } catch { /* the next mark writes again · this run still has it in memory */ }
    },
  };
}

// The incident survives ordinary landings. Only an exact bare-main measurement can exempt a name.
// Observation: main-status + conductor ledger. A busy conductor retries at the next pick, never fences intake.
export function mainRatchetGate(root: string, tip: () => string,
  open: () => Promise<readonly Pick<PrInfo, 'number' | 'state' | 'title' | 'body'>[]>,
  log: (message: string) => void = () => {}, repo?: string,
  rail?: (pr: number, sha: string) => Promise<void>, clock = () => new Date()) {
  let pending: Promise<number | undefined> | undefined;
  const read = () => ratchetIncident(root);
  const write = (row: Incident) => saveIncident(root, row);
  const names = (row: Incident) => row.ratchetNames ?? row.failingChecks!.flatMap(check => {
    try {
      const parsed = JSON.parse(check);
      return Array.isArray(parsed) ? parsed.flat(3).flatMap(line => typeof line === 'string' ? ratchetNames(line) : []) : [];
    } catch { return ratchetNames(check); }
  });
  const resolve = async (retry: boolean) => {
    const red = read();
    if (!red) return;
    const head = red.incidentHead ?? red.head;
    if (!/^[a-f0-9]{7,40}$/i.test(head)) return;
    const main = tip();
    // MAIN-RED-REPEAT-REPAIR: with a landing every 20 s the RED commit is never the tip when its check ends, so no repair ever started.
    // The same test name RED on two measured commits in a row is evidence enough. One launch: a retry still needs a RED tip.
    const { stale, age, limit } = mainStatus(root, clock(), main);
    if (main !== red.head || stale) {
      if (!red.repeated || age < 0 || age > limit) return;
      retry = false;
    }
    const { loadFleetConductorPolicy, readLedger } = await import('../../kit/fleet-conductor/graph-nodes.js');
    const { loadPipelineCheckPolicy } = await import('../../kit/pipeline-check/index.js');
    const { submitFailure } = await import('../../kit/failure-inbox/index.js');
    const policy = loadFleetConductorPolicy();
    const repair = mainRepairPolicy();
    const rule = policy.board.kinds.find(k => k.kind === repair.kind);
    if (!rule) throw new Error('missing main ratchet repair goal kind');
    const id = rule.prefix + head.slice(0, 12).toUpperCase();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const prior = readLedger({ dir }).goals[id];
    const observed = read();
    if (!observed || observed.head !== red.head || observed.redSince !== red.redSince) return;
    if (observed.goalId !== id) write({ ...observed, goalId: id });
    if (observed.fixPr) return observed.fixPr;
    if (prior?.pr) {
      write({ ...observed, goalId: id, fixPr: prior.pr, repairAt: clock().toISOString() });
      return prior.pr;
    }
    const prs = await open().catch(error => { log(`LAND_TRAIN repair lookup: ${String(error)}`); return []; });
    const latest = read();
    if (!latest || latest.head !== red.head) return;
    const candidates = prs.filter(p => p.state === 'OPEN');
    const fix = candidates.find(p => p.number === latest.fixPr) ?? candidates.find(p => p.title.toUpperCase().split(/[^A-Z0-9-]+/).includes(id)
        || p.body?.split('\n').some(line => line.trim().toUpperCase() === '칸: ' + id));
    if (fix) {
      if (latest.fixPr !== fix.number) write({ ...latest, fixPr: fix.number, waiver: /^op-waiver:main-red\s*$/m.test(fix.body ?? ''), repairAt: clock().toISOString() });
      return fix.number;
    }
    if (latest.fixPr || (prior && !(retry && retryableRepair(prior.status)))) return;
    const files = [...new Set(namedFiles(JSON.stringify([red.files, red.failingChecks])))];
    if (repo && !files.length) {
      // A title such as llm-curve-door can identify its test even without a stack frame.
      const tests = git(repo, ['ls-tree', '-r', '--name-only', head, '--', 'scripts/ratchets']);
      if (tests.ok) for (const path of tests.out.split('\n')) {
        const stem = path.split('/').at(-1)?.split('.test.')[0];
        if (stem && path.includes('.test.') && names(red).some(name => name.includes(stem))) files.push(path);
      }
    }
    const suspects = repo ? (files.length ? files : ['']).map(path => {
      const result = git(repo, ['log', '-1', '--first-parent', '--format=%H %s', head, '--', ...(path ? [path] : [])]);
      return [path, result.ok ? result.out : 'unknown'];
    }) : [];
    const suspect = suspects.map(pair => pair[1]?.split(' ')[0]).find(sha => sha && /^[a-f0-9]{40}$/i.test(sha));
    const current = read();
    if (!current || current.redSince !== red.redSince || current.fixPr) return;
    if (suspect) write({ ...current, suspect });
    const now = clock();
    const done = `Restore the failing main ratchet on ${head} without weakening it. Include ${id} in the PR title and a standalone body line op-waiver:main-red for OP force landing with post-land review. Do not merge.`;
    const ticket = await submitFailure(names(red)[0] ?? red.failingChecks?.[0] ?? 'Main verification failed',
      { kind: 'main-red', ref: head, repairKey: repairKey(qualifiedName(names(red)[0] ?? red.failingChecks!.join(), files)), goalId: id, by: 'LAND', done,
        evidence: JSON.stringify({ names: names(red), checks: red.failingChecks, suspects }) }, root, +now, retry);
    log(`LAND_TRAIN main-red ${id} ${ticket.status}`);
  };
  const pin = (retry = false) => pending ??= (async () => {
    if (rail) {
      const { deliverRailRequests } = await import('../../cli/rail-landing-pending.js');
      await deliverRailRequests(root, rail);
    }
    return resolve(retry);
  })().catch(error => {
    log(`LAND_TRAIN main-red recovery: ${String(error)}`);
    return undefined;
  }).finally(() => { pending = undefined; });
  const observe = (event: Record<string, unknown>) => {
    if (event.event === 'train.adapt' && typeof event.from === 'number' && typeof event.to === 'number' &&
        String(event.knob).endsWith('max_cars') && event.to < event.from) {
      try {
        const red = read();
        if (red && !mainStatus(root, clock(), tip()).stale) write({ ...red, slowdown: (red.slowdown ?? 0) + 1 });
      } catch (error) { log('LAND_TRAIN slowdown unreadable: ' + String(error)); }
    }
    if (event.event !== 'train.main-red' || typeof event.main !== 'string' ||
        typeof event.signature !== 'string' || (tip() !== event.main && !event.ancestor)) return;
    if (!event.signature.includes('["ratchet",')) {
      const files = Array.isArray(event.files) ? event.files.filter(f => typeof f === 'string') : [];
      const tests = Array.isArray(event.names) ? event.names.filter(n => typeof n === 'string').map(n => qualifiedName(n, files)) : [];
      reportTests(root, 'train:' + event.main, clock(), tests, undefined, undefined, undefined, event.main);
      return;
    }
    let old: Incident | undefined;
    try { old = read(); } catch (error) { log(`LAND_TRAIN unreadable main status: ${String(error)}`); return; }
    const measured = Array.isArray(event.names) ? event.names as string[] : [];
    const continuing = old && (old.head === event.main || measured.some(n => names(old).includes(n))) ? old : undefined;
    const observed = clock();
    write({ ...continuing, status: 'red', head: event.main, checkedAt: observed.toISOString(),
      incidentHead: continuing?.incidentHead ?? continuing?.head ?? event.main,
      redSince: continuing?.redSince ?? observed.toISOString(), failingChecks: [event.signature],
      ratchetComplete: typeof event.output === 'string' && !ratchetMeasurementIssue(event.output),
      ratchetScope: typeof event.scope === 'string' ? event.scope : 'ratchet',
      repeated: !!continuing && (continuing.repeated || (continuing.head !== event.main && measured.some(n => names(continuing).includes(n)))),
      ratchetNames: measured, files: namedFiles(String(event.output)) });
    return pin().finally(() => {
      const red = read();
      if (red && red.head === event.main) reportTests(root, 'train:' + event.main, observed, names(red).map(n => qualifiedName(n, red.files ?? [])), red.goalId);
    });
  };
  let probe: { main: string; scope: string; run: Promise<RatchetRun> } | undefined;
  return {
    pin, observe, tip,
    /** `ancestor`: main moved while this commit was measured. Only its RED is taken here, under the commit's own name. */
    async measured(main: string, run: RatchetRun, ancestor = false) {
      if ((ancestor ? run.rc !== 1 : tip() !== main) || ratchetMeasurementIssue(run.out)) return;
      if (run.rc === 0) {
        const red = pendingRatchetIncident(root);
        recordGreen(root, main, clock(), red);
        if (red?.goalId) {
          const { failures, closeMainRatchetFixed } = await import('../../kit/failure-inbox/index.js');
          const row = failures(root).find(r => r.goalId === red.goalId && !r.closed);
          if (row) await closeMainRatchetFixed(row.id, main, root, +clock());
        }
      }
      if (run.rc === 1) await observe({ event: 'train.main-red', main, ancestor, names: ratchetNames(run.out),
        output: run.out, signature: JSON.stringify(['ratchet', 1, failLines(run.out)]) });
    },
    async compare(main: string, car: RatchetRun, run: () => Promise<RatchetRun>, evidence?: PrelandEvidence): Promise<RatchetRun> {
      const scope = evidence?.gate ?? 'ratchet';
      const finish = (result: RatchetRun, baseline: readonly string[], reason: string) => {
        if (evidence) recordPrelandVerdict(root, evidence, main, car, result, baseline, reason, clock());
        return result;
      };
      try {
        const issue = ratchetMeasurementIssue(car.out);
        if (issue) return finish({ ...car, rc: car.rc || 1 }, [], issue);
        if (tip() !== main) return finish({ ...car, rc: car.rc || 2 }, [], 'pinned main changed');
        if (car.rc !== 1 || !ratchetNames(car.out).length) return finish(car, [], 'direct measurement');
        const red = read();
        if (red?.head === main && red.ratchetComplete === true && red.ratchetScope === scope &&
            !mainStatus(root, clock(), main).stale && names(red).length)
          return finish(baselineRatchet(car, names(red)), names(red), 'complete pinned baseline');
        if (probe?.main !== main || probe.scope !== scope) {
          const current = { main, scope, run: run() };
          probe = current;
          void current.run.finally(() => { if (probe === current) probe = undefined; }).catch(() => {});
        }
        const base = await probe.run;
        if (tip() !== main) return finish(car, [], 'pinned main changed');
        const incomplete = ratchetMeasurementIssue(base.out);
        if (incomplete) return finish(car, [], 'baseline ' + incomplete);
        if (base.rc !== 1) return finish(car, [], 'baseline has no comparable failures');
        const measured = ratchetNames(base.out);
        await observe({ event: 'train.main-red', main, names: measured, output: base.out, scope,
          signature: JSON.stringify(['ratchet', 1, failLines(base.out)]) });
        if (tip() !== main) return finish(car, [], 'pinned main changed');
        return finish(baselineRatchet(car, measured), measured, 'complete pinned baseline');
      } catch (error) { log(`LAND_TRAIN baseline unavailable: ${String(error)}`); return { ...car, rc: car.rc || 2 }; }
    },
    async landed(pr: number, sha: string) {
      if (/^[a-f0-9]{40}$/i.test(sha)) {
        const red = read();
        reportTests(root, 'land', clock(), [], red?.fixPr === pr ? red.goalId : undefined, pr);
      }
      if (rail && /^[a-f0-9]{40}$/i.test(sha) && read()?.fixPr === pr) {
        const { rememberRailRequest, deliverRailRequests } = await import('../../cli/rail-landing-pending.js');
        rememberRailRequest(root, pr, sha);
        await deliverRailRequests(root, rail);
      } else if (!rail) closeRatchetIncident(root, pr, sha, clock());
    },
  };
}

// Stable membership across workers. Share the last gate rather than starving ordinary cars.
export function splitGates(root: string, gates: string[]) {
  const count = Math.min(opsNumber('main-red.yaml#reserved_gates', root), Math.max(1, gates.length - 1));
  const main = [...gates].sort().slice(0, count);
  return { main, train: gates.length > 1 ? gates.filter(h => !main.includes(h)) : gates };
}

function gateLanes(root: string, facts: readonly HostFact[], cold: Set<string>) {
  const all = gateHosts(facts);
  const healthy = all.filter(h => !cold.has(h));
  return splitGates(root, healthy.length ? healthy : all);
}

/** Where the next start check begins: after the servers that gave no answer. */
let startTurn = 0;

export async function startOnServers(hosts: readonly string[], run: (host: string) => Promise<{ out: string }>, note: (host: string, line: string) => void, most = opsNumber('main-red.yaml#start_servers_max')) {
  // One check holds back every later one, so it ends after a few silent servers.
  const asked = [...new Set(hosts)].slice(0, most);
  let first: { host: string; error: string; command?: string } | undefined;
  for (const host of asked) {
    try {
      const result = await run(host);
      const lines = result.out.split('\n');
      for (const line of lines.filter(line => line.startsWith('START_NOTE '))) note(host, line);
      const verdict = webBuildVerdict(result.out);
      if (!verdict || verdict.rc >= 128) { note(host, `No start verdict: ${[...lines].reverse().find(line => line.trim()) ?? 'no output'}`); continue; }
      if (verdict.rc === 0) return first ? { ...verdict, startFailures: [first] } : verdict;
      const error = lines.find(line => line && !line.startsWith('START_')) ?? 'No error line';
      const command = lines.find(line => line.startsWith('START_FAILED '))?.slice('START_FAILED '.length);
      const failure = { host, error, ...(command ? { command } : {}) };
      note(host, `Start red: ${error}${command ? ` (${command})` : ''}`);
      if (first) return { ...verdict, out: `${first.error}\n${first.command ?? ''}\n${first.host}, ${host}\n${verdict.out}`, startFailures: [first, failure] };
      first = failure;
    } catch (error) { note(host, `Start failed: ${String(error)}`); }
  }
  if (asked.length) note(asked.at(-1)!, `Unmeasured: ${asked.length} of ${new Set(hosts).size} servers were asked`);
  if (first) note(first.host, `Unmeasured after red: ${first.error}${first.command ? ` (${first.command})` : ''}`);
  return undefined;
}

export function openPrRefreshClock(run: () => Promise<unknown>, intervalMs: number, now: () => number = Date.now): () => void {
  let next = 0;
  let pending = false;
  return () => {
    const time = now();
    if (pending || time < next) return;
    pending = true;
    next = time + intervalMs;
    void Promise.resolve().then(run).catch(error => {
      console.error(`land train open PR refresh: ${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => { pending = false; });
  };
}

export { buildOnPool };
const SCREEN_SERVERS = 3; // not-policy: two that agree, and a third when one had no time

export async function afterMainWideCheck(root: string, repo: string, head: string, run: RatchetRun, signal?: AbortSignal) {
  const { existsSync } = await import('node:fs');
  const { wideCheckPath } = await import('../../kit/gate-desk/cheap-check.js');
  if (!existsSync(wideCheckPath(root))) return;
  const { runWideCheckWorker } = await import('../../kit/gate-desk/wide-check-worker.js');
  await runWideCheckWorker({ stateRoot: root, repo, checkedMain: head, run, now: Date.now() }, signal);
}

export function mainVerifier(root: string, prs: readonly PrInfo[], repo = liveTrainRepo(process.env)) {
  const paths = { ...livePaths(), repo, stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
  const gate = managerRatchetGate(root, prs, repo);
  const refresh = openPrRefreshClock(async () => {
    const command = elanousCliArgv();
    const result = await sh(command[0]!, [...command.slice(1), 'land', 'graph', 'status', '--json'], { timeoutMs: 120_000 });
    if (result.rc !== 0) throw new Error('land graph status failed');
  }, (liveGhGovernorPolicy()?.snapshot.ttlSec ?? 60) * 1000);
  const types: MainTypesIo = {
    clock: () => new Date(),
    lands: (from: string, to: string) => {
      const r = git(repo, ['log', '--first-parent', '-m', '--no-renames', '--name-only', '-z', '--format=%x01%H%x02%s%x02', `${from}..${to}`]);
      return r.ok ? r.out.split('\x01').slice(1).map((block) => {
        const [sha, subject, files] = block.split('\x02') as [string, string, string];
        return { sha, pr: Number(/\(#([1-9]\d*)\)\s*$/u.exec(subject)?.[1]) || null, files: files.split('\0').map((f) => f.trim()).filter(Boolean) };
      }) : null;
    },
    source: (head, file) => { const r = git(repo, ['show', `${head}:${file}`]); return r.ok ? r.out : undefined; },
    async check(head: string) {
      const policy = parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root));
      const need = `NEED=${opsNumber('main-red.yaml#types_free_gb', root)}\n`;
      // the main check takes the first gate; a server short of memory says so in a second and the next one is asked
      for (const { host } of ratchetPool(paths, policy, [], liveGateFacts(), capacityHosts(), 'main').reverse()) {
        const run = await sh('bash', ['-c', RUN_ON_MAIN_COPY, 'main-types', repo, head, host, need + mainTypesBun() + MAIN_TYPES_SCRIPT], { timeoutMs: 20 * 60_000 });
        const verdict = mainTypesVerdict(run.out);
        if (verdict !== 'next') return verdict && { ...verdict, host };
      }
      return undefined;
    },
  };
  let reached: { key: string; value: boolean | null } | undefined;
  const builds = (name: string, script: string): WebBuildIo => ({
    clock: () => new Date(),
    changed: (from: string, to: string) => { const r = git(repo, ['diff', '--no-renames', '--name-only', from, to]); return r.ok ? r.out.split('\n').filter(Boolean) : null; },
    reaches: (from, to) => {
      if (reached?.key !== `${from} ${to}`) reached = { key: `${from} ${to}`, value: screenChanged(repo, from, to) };
      return reached.value;
    },
    commits: (from, to) => {
      if (!git(repo, ['merge-base', '--is-ancestor', from, to]).ok) return null;
      const r = git(repo, ['log', '--first-parent', '--reverse', '--format=%H%x09%s', `${from}..${to}`]);
      return r.ok ? r.out.split('\n').filter(Boolean).map(line => { const [commit = '', ...title] = line.split('\t'); return { commit, title: title.join('\t') }; }) : null;
    },
    async build(head: string, ask: BuildAsk = {}) {
      const policy = parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root));
      if (name === 'start-build') {
        const [busy, ...others] = ratchetPool(paths, policy, [], liveGateFacts(), capacityHosts(), 'main').map(row => row.host), pool = [...others, ...(busy ? [busy] : [])];
        const from = pool.length ? startTurn % pool.length : 0, most = opsNumber('main-red.yaml#start_servers_max', root);
        const verdict = await startOnServers([...pool.slice(from), ...pool.slice(0, from)], host => sh('bash', ['-c', RUN_ON_MAIN_COPY, name, repo, head, host, script], { timeoutMs: 15 * 60_000 }), (host, line) => {
          try { mkdirSync(dirname(paths.ledgerFile), { recursive: true }); appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.start-build-note', head, host, line }) + '\n'); } catch { /* Logging must not stop the check. */ }
        }, most);
        startTurn = verdict ? 0 : from + most;
        return verdict;
      }
      // The freest server is first, and the main check itself takes it. From the end came the busiest one: on 1 January its time-out was a red of main.
      const [first, ...rest] = ratchetPool(paths, policy, [], liveGateFacts(), capacityHosts(), 'main').map(row => row.host);
      return buildOnPool([...rest, ...(first ? [first] : [])], host => sh('bash', ['-c', RUN_ON_MAIN_COPY, name, repo, head, host, script], { timeoutMs: 15 * 60_000 }), { ...ask, red: red => {
        ask.red?.(red);
        try { mkdirSync(dirname(paths.ledgerFile), { recursive: true }); appendFileSync(paths.ledgerFile, JSON.stringify({ ...red, event: `train.${name}-red`, head }) + '\n'); } catch { /* Logging must not stop the check. */ }
      } });
    },
  });
  return {
    gate,
    landed: async () => {
      await (await import('./landed-red-live.js')).landedRedPass(paths);
      // LANDED-SISTERS: only a list. What it cannot read stops nothing.
      await (await import('./landed-sisters.js')).landedSistersPass(paths, sharedOpenList(paths)?.prs ?? null).catch(e => { console.error(`landed sisters: ${String(e)}`); });
    },
    fixed: (key: string, pr: number) => closeFixed(repairIo(repo), key, pr),
    clock: () => new Date(),
    ready: () => sharedMainFresh(paths),
    // Refresh the PR snapshot independently without delaying the main poll.
    poll: async (ms: number) => {
      refresh();
      return { ok: (await bringAsync(repo, 'origin', ['refs/heads/main:refs/remotes/origin/main'], ms, gitEnv()))?.size === 1, out: '' };
    },
    async check(head: string, timeoutMs: number, signal?: AbortSignal) {
      const policy = parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root));
      const gates = ratchetPool(paths, policy, [], liveGateFacts(), capacityHosts(), 'main').map(h => h.host);
      const wanted = serverBunPolicy(undefined, root).version;
      return mainWithServerBun(gates, async host => {
        let measured: RatchetRun | undefined;
        const result = await runShard(paths, policy, 'ratchet', { host, spot: policy.check.spotHosts.includes(host) }, head, head, [], undefined, undefined, {
          first: true, gates: [host], signal, timeoutMs, execute: async (...args) => measured = await sh(...args),
        });
        return { result, run: measured };
      }, async host => {
        const probe = await liveSsh(host, '"$HOME/.bun/bin/bun" --version', Math.min(timeoutMs, 40_000));
        return probe.status === 0 ? probe.stdout.trim() : null;
      }, wanted);
    },
    /** MAIN-ASKS-FOR-A-GATE: every server with the gate role and why it does not run the check of main, asked at the placement itself. */
    refusals(): Record<string, string> {
      const policy = parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root));
      const asked = new Set(ratchetPool(paths, policy, [], liveGateFacts(), capacityHosts(), 'main').map(h => h.host));
      const { resourceFacts } = require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js');
      const gates = resourceFacts({ fresh: true }).hosts.filter(f => !f.hq && f.roles.includes('gate')).map(f => f.host), rooms: Record<string, PlacementRoom> = {};
      gatePlacement(Date.now(), { event() {} }, root)({ kind: 'ratchet', purpose: 'tsc', action: 'test-shard', rooms, explain: true, candidates: gates.map(host => ({ host })) });
      return Object.fromEntries(gates.map(h => [h, rooms[h]?.why ? [rooms[h]!.why, rooms[h]!.detail].filter(Boolean).join(': ') : asked.has(h) ? 'free now' : FREE_UNASKED]));
    },
    web: builds('web-build', WEB_BUILD_SCRIPT),
    desktop: builds('desktop-build', DESKTOP_BUILD_SCRIPT),
    start: builds('start-build', `START_STEP_SEC=${opsNumber('main-red.yaml#start_step_sec', root)}\nSTART_INSTALL_SEC=${opsNumber('main-red.yaml#start_install_sec', root)}\n` + START_BUILD_SCRIPT),
    types,
    onMainChecked: (head: string, run: RatchetRun, signal?: AbortSignal) => afterMainWideCheck(root, repo, head, run, signal),
  };
}

export function managerRatchetGate(root: string, prs: readonly PrInfo[], repo = liveTrainRepo(process.env)) {
  return mainRatchetGate(root, () => git(repo, ['rev-parse', '--verify', 'origin/main']).out, async () => prs, console.error, repo);
}

type Rendezvous = { publish(): void; wait: Promise<void> };

export function livePorts(policy: LandTrainPolicy, paths: LivePaths = livePaths(), log: (line: string) => void = (l) => console.error(l), d = defaultLandDeps(), pacing?: MergePacing, ledgerNow: () => number = Date.now): TrainPorts & { mainRatchet: ReturnType<typeof mainRatchetGate>; asides(state: TrainAsides): void; parkedKpi(state: TrainParkedKpi): void } {
  const mainRatchet = mainRatchetGate(paths.stateRoot, () => {
    const result = git(paths.repo, ['rev-parse', '--verify', 'origin/main']);
    return result.ok ? result.out : '';
  }, () => d.listPrs('land-graph', LIST_MAX_AGE_SEC), log, paths.repo, async (pr, sha) => {
    const { requestLandingRail } = await import('../../cli/rail-ledger-cli.js');
    await requestLandingRail(pr, sha, paths.repo, `main ratchet repair #${pr}`, { stateRoot: paths.stateRoot });
  });
  const identity = createReceiptIdentity({ git: gitAt(paths.repo), policy: loadReceiptIdentityPolicy, store: sharedIdentityStore(paths.stateRoot) });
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
  const landDir = join(paths.stateRoot, 'land-graph');
  const repairResolution = liveRepair(policy.check.timeoutSec * 1000, { stateRoot: paths.stateRoot, cwd: paths.repo });
  const patchFor = (car: Pick<Car, 'pr' | 'head'>, main: string) => {
    const r = readSmartMergeReceipt(landDir, car.pr, car.head);
    if (r?.schema !== 'smart-merge-receipt/1' || r.pr !== car.pr ||
        r.main !== main || r.headBefore !== car.head || r.headAfter !== car.head ||
        r.verify?.checks !== 'green' || r.verify.revertGuard !== 'ok' ||
        typeof r.patch !== 'string' || typeof r.patchSha256 !== 'string' ||
        typeof r.ownDiffId !== 'string' || r.reviewRequired !== false) return null;
    return materializeResolution(gitAt(paths.repo), landDir, main, car.head, {
      ownDiffId: r.ownDiffId, patch: r.patch, patchSha256: r.patchSha256, reviewRequired: r.reviewRequired,
    });
  };
  let unreadReleases = '';
  const sharePolicy = trainPolicyReader(paths.stateRoot);
  const mainNow = readInTurn(() => fetchedMain(paths.repo, async (repo, args) => {
    const { ok, out } = await gitAsync(repo, [...args], policy.check.timeoutSec * 1000);
    return { status: ok ? 0 : 1, stdout: out, stderr: out };
  }));
  const covers = (car: Car, from: string, to: string, alone = false): boolean => {
    if (from === to) return true;
    if (!/^[0-9a-f]{40}$/.test(to)) return false;
    if (!bringCommit(paths.repo, 'origin', to, policy.check.timeoutSec * 1000, gitEnv())) return false;
    return carryReceipt({ repo: paths.repo, stateRoot: paths.stateRoot, pr: car.pr, kind: 'cheap-check',
      oldHead: car.head, newHead: car.head, readsLater: alone, mainRange: { from, to } }).verdict === 'carry';
  };
  /** RED-NEEDS-TWO-SERVERS, as for main: one slow server refused a pull request here. The freest servers first. */
  const screenOf = (car: Pick<Car, 'pr' | 'head' | 'files'>, main: string) => screenBeforeLand(paths.stateRoot, paths.repo, main, car, commit => buildOnPool(
    ratchetPool(paths, policy, [car as Car], liveGateFacts(), capacityHosts(), 'main').slice(0, SCREEN_SERVERS).map(row => row.host),
    host => sh('bash', ['-c', RUN_ON_MAIN_COPY, 'screen-before-land', paths.repo, commit, host, WEB_BUILD_SCRIPT], { timeoutMs: 15 * 60_000 }),
    { red: red => { try { appendFileSync(paths.ledgerFile, JSON.stringify({ ...red, event: 'train.screen-before-land-red', pr: car.pr, head: car.head }) + '\n'); } catch { /* Logging must not stop the build. */ } } }));
  async function performLand(this: TrainPorts, car: Parameters<TrainPorts['land']>[0], receipt: Parameters<TrainPorts['land']>[1], signal?: AbortSignal, beforeLand?: LandDoor, drillAdmission?: Parameters<TrainPorts['land']>[4], rendezvous?: Rendezvous) {
      const resolved = patchFor(car, receipt.main);
      if (resolved) {
        const plain = git(paths.repo, ['merge-tree', '--write-tree', receipt.main, car.head]);
        const tree = git(paths.repo, ['rev-parse', `${resolved}^{tree}`]);
        if (!plain.ok || !tree.ok || plain.out.split('\n')[0] !== tree.out) {
          return { landed: false, held: true, detail: 'The squash landing endpoint cannot apply the verified resolution patch' };
        }
      }
      const screen = screenOf(car, receipt.main);
      if (!screen.go) {
        const detail = 'red' in screen ? screen.red : screen.wait;
        // A running screen build is a transport hold; a completed failure is a terminal refusal, not a retry loop.
        if ('red' in screen) return { landed: false, detail };
        return { landed: false, held: true, detail };
      }
      if (screen.note) this.ledger({ event: 'train.screen-unmeasured', pr: car.pr, head: car.head, why: screen.note });
      const changesScreen = car.files?.some(f => f.startsWith('apps/pwa/')) ?? false;
      const lifeLedger = join(paths.stateRoot, 'land-graph', 'receipts.jsonl');
      let life: ReturnType<typeof trainLifeIdentity> = null;
      if (existsSync(lifeLedger)) {
        try {
          const measured = identity.of(car.head);
          if (measured.ok) life = trainLifeIdentity(readReceiptRows(lifeLedger), car.pr, car.head, measured.patchId, (from, to) => identity.same(from, to).same);
          if (life) appendReceiptRow(lifeLedger, { ...life, kind: 'train', head: car.head, at: new Date().toISOString(), state: 'boarded' });
        } catch (error) { log(`LAND_TRAIN #${car.pr} life ledger train write failed: ${String(error)}`); }
      }
      const receiptPayload = { status: 'passed', main: receipt.main, commit: receipt.commit, epoch: Date.now() / 1000, prs: receipt.prs, checks: receipt.checks, ...(receipt.unmeasured ? { unmeasured: receipt.unmeasured } : {}), by: 'land-train' };
      const file = join(paths.stateRoot, 'land-graph', 'train-receipts', `${receipt.commit.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify(receiptPayload) + '\n');
      const extra = join(paths.stateRoot, 'land-graph', 'train-receipts', 'extra-empty.json');
      writeFileSync(extra, '{}\n');
      const why = `land-train (12-04 05:57 bundled landing) — combined ${receipt.checks} ${receipt.unmeasured ? `NOT MEASURED (${receipt.unmeasured})` : 'passed'} on main ${receipt.main.slice(0, 12)} ⊕ train ${receipt.commit.slice(0, 12)} · ${car.receipt.startsWith('opwaiver-') ? 'pregate:post-land' : 'GREEN'} ${car.receipt}`;
      // Single writer: every lane that lands (this graph · other trains · the land graph) takes the same lock around the land command.
      const skipLine = skippedReviews.get(car.pr);
      const skipWhy = skipLine ? `${skipLine} · land-train` : null;
      if (skipWhy) appendLedger(paths.stateRoot, {
        at: new Date().toISOString(), pr: car.pr, head: car.head, mode: 'live', event: 'post-land-review-intent', why: skipWhy,
      });
      const landArgv = receipt.checks === FAST_CHECKS
        ? [...(paths.landDirect ?? [process.execPath, resolve(import.meta.dir, '../../../bin/elanous.mjs'), 'land', 'direct']), '--pr', String(car.pr),
          '--head', car.head, '--reason', why, '--extra', extra, '--batch-receipt', file]
        : ['zsh', join(paths.tools, 'op-direct-land-v2.sh'), String(car.pr), car.head, skipLine ? `${why} · ${skipLine}` : why, extra];
      const early = refusals(beforeLand, LEASE_OVER);
      if (early.length) { this.ledger({ event: 'train.refused-at-merge', pr: car.pr, head: car.head, main: receipt.main, why: early }); return { landed: false, held: true, detail: `refused before the merge: ${early.join(' · ')}` }; }
      let guarded = drillAdmission
        ? ['sh', '-c', 'bun "$1" guard >/dev/null || exit 75; shift; exec "$@"', 'train-land',
          fileURLToPath(new URL('./serve-fence.ts', import.meta.url)), ...landArgv]
        : landArgv;
      if (drillAdmission?.drillLockPath) {
        const watchdog = fileURLToPath(new URL('../../../scripts/train/train-serve-watchdog.py', import.meta.url));
        guarded = ['python3', watchdog, 'assigned-child', drillAdmission.drillLockPath.replace(/\.worker\.lock$/, ''), ...guarded];
      }
      // MERGED-FILES-PARSE: this check may be older than what main took since. No answer lands nothing.
      const unparsed = (tip: string) => {
        const at = gitAt(paths.repo);
        if (!bringCommit(paths.repo, 'origin', tip, policy.check.timeoutSec * 1000, gitEnv())) return [`main ${tip.slice(0, 12)} cannot be fetched`];
        try { return [...runFilesBrought(at, tip, car.head), ...brokenByMerge(at, tip, car.head).map(b => `the merged file does not parse, ${b}`)]; } catch (error) { return [`the merged files cannot be read: ${String(error).slice(0, 160)}`]; }
      };
      const current = () => {
        const ref = gitAt(paths.repo, { timeoutMs: policy.check.timeoutSec * 1000 })(['ls-remote', 'origin', 'refs/heads/main']);
        const tip = ref.status === 0 ? ref.stdout.split(/\s/)[0]! : '';
        return [...(!tip ? ['main cannot be read'] : covers(car, receipt.main, tip, Object.keys(receipt.prs).length === 1) ? [] : [`main moved to ${tip.slice(0, 12)} over what this check read`]),
          ...(tip && !resolved ? unparsed(tip) : []),
          // A screen build certifies the exact merged tree, not a later base even when that landing touched no screen file.
          ...(tip && tip !== receipt.main && screenChanged(paths.repo, receipt.main, car.head) !== false ? [`main moved to ${tip.slice(0, 12)} after the merged screen build`] : [])];
      };
      // Read once more under the merge lock: the tip re-check and the wait for this lock take minutes, and a review can end in them.
      let reviewFail: string | null = null, heldNow: string | null = null;
      const failedReview = () => {
        const info = { number: car.pr, head: car.head, title: '', files: car.files ?? [] };
        // a person can hold the PR in the same minutes (CANARY-DOORS)
        heldNow = vetoFor(d, readHolds(paths.stateRoot), info as unknown as PrInfo) ?? carriedHere(paths, car.pr, car.head);
        const review = reviewHoldOf(d, info as unknown as PrInfo, null);
        reviewFail = review && !review.admit && review.cls === 'review-fail' ? review.why : null;
        return !!heldNow || reviewFail !== null;
      };
      let shut: string[] = [], refused = '', fleet = null as ReturnType<typeof systemLandings> | null, read: string[] | undefined;
      const takeLanding = () => {
        // An operator who writes 0 must stop a car that already waits here, so the share and the kinds are read under this lock too.
        const door = systemDoor(paths, car, sharePolicy());
        refused = door.proof?.reason ?? '';
        if (refused) return false;
        if (drillAdmission) return true;
        fleet = door.fleet ? door.count : null; read = door.read;
        refused = notOurs(car, door.sharePct, door.unnamed, () => door.count.take(car.pr) || door.left());
        if (!refused) sayLandingsLow(door.count, sharePolicy().systemLands?.warnLeftPct ?? 0, row => this.ledger(row), paths.tell);
        return !refused;
      };
      const headMoved = () => {
        const ref = gitAt(paths.repo, { timeoutMs: policy.check.timeoutSec * 1000 })(['ls-remote', 'origin', `refs/pull/${car.pr}/head`]);
        return ref.status !== 0 ? ['the head cannot be read'] : ref.stdout.split(/\s/)[0] === car.head ? [] : ['the head moved'];
      };
      // SYSTEM-LANDS-THROUGH-THE-CUT: every condition is asked and each that refuses is named (one sentence stood for five of them, and for a night nobody
      // knew which). The share is asked last and only when nothing else refuses: its answer takes one landing off the count.
      const atMerge: LandDoor = Object.assign(() => {
        const why = [...refusals(beforeLand, LEASE_OVER), ...(!changesScreen && receipt.checks !== FAST_CHECKS && !car.boarding && !prepared ? [] : current()),
          ...(heavyReason(car.files, policy, inCut(paths.stateRoot, new Date(), policy)) === 'release-cut' ? [CUT_WAIT] : []),
          ...(failedReview() ? [...(heldNow ? [`held: ${String(heldNow)}`] : []), ...(reviewFail ? [`${REVIEW_FAIL_AFTER_BOARDING}: ${String(reviewFail)}`] : [])] : []), ...(prepared ? headMoved() : [])];
        if (!why.length && !takeLanding()) why.push(refused);
        shut = why;
        return !why.length;
      }, { why: () => (atMerge() ? [] : shut) });
      const env = { ...process.env, LAND_BATCH_RECEIPT: file, ELANOUS_ACTOR: process.env.ELANOUS_ACTOR ?? 'land-train',
        ...(drillAdmission ? { ELANOUS_TRAIN_DR_ADMISSION: JSON.stringify(drillAdmission) } : {}) };
      let prepared: PreparedChild | undefined;
      if (rendezvous) {
        const started = await startPreparedChild(guarded, env, policy.check.timeoutSec * 1000, signal);
        if ('result' in started) return classifyLand(started.result);
        prepared = started;
        if (String(prepared.ready.pr) !== String(car.pr) || prepared.ready.head !== car.head) {
          return classifyLand(await prepared.finish('no: guard identity mismatch'));
        }
        rendezvous.publish();
        await rendezvous.wait;
      }
      const mergeSpacingMs = () => (sharePolicy().mergeSpacingSec ?? 15) * 1000;
      const runMergeAttempt = (attemptPrepared: PreparedChild | undefined, attemptArgv: string[], attemptEnv: NodeJS.ProcessEnv) => landMergeLocked({
        prepared: attemptPrepared, governed: true, pacing, ...(!pacing && { spacingMs: mergeSpacingMs }),
        lockFile: paths.landLock, argv: attemptArgv, timeoutMs: policy.check.timeoutSec * 1000, retryMs: policy.intake.idleSec * 1000, signal,
        beforeLand: atMerge,
        mergeEvent: event => { try { this.ledger({ event, pr: car.pr, head: car.head }); } catch { /* a line that cannot be written changes no merge: the lock keeps the other line out */ } },
        env: attemptEnv,
      });
      let merged = await runMergeAttempt(prepared, guarded, env);
      const waitLimitMs = (policy.verify?.readPauseMaxMin ?? 20) * 60_000;
      const clock = pacing?.now ?? Date.now;
      const waitForQuota = async (ms: number): Promise<void> => {
        if (pacing) { await pacing.wait(ms, signal); return; }
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) { reject(new Error('aborted')); return; }
          // Wait for the GitHub quota cooldown / retry-after window before retrying the merge.
          const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
          const onAbort = () => { clearTimeout(timer); reject(new Error('aborted')); };
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      };
      let waitedMs = 0, quotaAttempt = 0;
      while (!merged.landed && !shut.length && !refused && !heldNow && !reviewFail && isGhQuotaMergeFailure(merged)) {
        const remainingMs = waitLimitMs - waitedMs;
        const cooldownUntil = pacing?.cooldownUntil() ?? (activeCooldown({ stateRoot: paths.stateRoot, now: clock }, 'graphql')?.until ?? 0);
        const cooldownMs = Math.max(0, cooldownUntil - clock());
        const retryAfterMs = (detectRateLimit(merged.detail)?.retryAfterSec ?? 0) * 1000;
        const defaultStepMs = Math.min(Math.max(1000, (policy.verify?.readRetrySec ?? 45) * 1000), 60_000);
        const stepMs = Math.max(cooldownMs, retryAfterMs) || defaultStepMs;
        if (waitLimitMs <= 0 || remainingMs <= 0 || cooldownMs > remainingMs || retryAfterMs > remainingMs) {
          this.ledger({ event: 'train.merge-quota-timeout', pr: car.pr, head: car.head, waitedMs, limitMs: waitLimitMs, detail: merged.detail.slice(0, 240) });
          return {
            ...merged,
            held: true,
            stopTrain: true,
            detail: `GitHub quota wait limit exceeded (${Math.round(waitedMs / 1000)}s/${Math.round(waitLimitMs / 1000)}s): ${merged.detail}`,
          };
        }
        const sleepMs = Math.min(stepMs, remainingMs);
        quotaAttempt++;
        this.ledger({ event: 'train.merge-quota-wait', pr: car.pr, head: car.head, attempt: quotaAttempt, waitMs: sleepMs, waitedMs, limitMs: waitLimitMs, detail: merged.detail.slice(0, 240) });
        try { await waitForQuota(sleepMs); }
        catch {
          return { landed: false, held: true, stopTrain: true, detail: 'aborted while waiting for GitHub quota' };
        }
        waitedMs += sleepMs;
        const preRetryRefusals = refusals(beforeLand, LEASE_OVER);
        if (signal?.aborted || preRetryRefusals.length) {
          return { landed: false, held: true, stopTrain: true, detail: signal?.aborted ? 'aborted while waiting for GitHub quota' : `refused while waiting for GitHub quota: ${preRetryRefusals.join(' · ')}` };
        }
        let retryFile = file;
        if (receipt.checks === FAST_CHECKS) {
          retryFile = join(paths.stateRoot, 'land-graph', 'train-receipts', `${receipt.commit.slice(0, 12)}-${car.pr}-q${quotaAttempt}.json`);
          writeFileSync(retryFile, JSON.stringify(receiptPayload) + '\n');
        }
        const retryLandArgv = receipt.checks === FAST_CHECKS
          ? [...(paths.landDirect ?? [process.execPath, resolve(import.meta.dir, '../../../bin/elanous.mjs'), 'land', 'direct']), '--pr', String(car.pr),
            '--head', car.head, '--reason', why, '--extra', extra, '--batch-receipt', retryFile]
          : landArgv;
        const retryGuarded = drillAdmission
          ? ['sh', '-c', 'bun "$1" guard >/dev/null || exit 75; shift; exec "$@"', 'train-land',
            fileURLToPath(new URL('./serve-fence.ts', import.meta.url)), ...retryLandArgv]
          : retryLandArgv;
        const retryGuardedWithWatchdog = drillAdmission?.drillLockPath
          ? ['python3', fileURLToPath(new URL('../../../scripts/train/train-serve-watchdog.py', import.meta.url)), 'assigned-child', drillAdmission.drillLockPath.replace(/\.worker\.lock$/, ''), ...retryGuarded]
          : retryGuarded;
        merged = await runMergeAttempt(undefined, retryGuardedWithWatchdog, { ...env, LAND_BATCH_RECEIPT: retryFile });
      }
      if (shut.length) this.ledger({ event: 'train.refused-at-merge', pr: car.pr, head: car.head, main: receipt.main, why: shut.map(w => w.slice(0, 240)) });
      if (refused) return { landed: false, held: true, detail: refused };
      if (heldNow) {
        this.ledger({ event: 'train.held-at-merge', pr: car.pr, head: car.head, why: String(heldNow).slice(0, 240) });
        return { landed: false, held: true, stopTrain: true, detail: `held: ${String(heldNow)}` };
      }
      if (reviewFail) {
        this.ledger({ event: 'train.review-fail-at-merge', pr: car.pr, head: car.head, why: String(reviewFail).slice(0, 240) });
        return { landed: false, held: true, stopTrain: true, detail: `${REVIEW_FAIL_AFTER_BOARDING}: ${String(reviewFail)}` };
      }
      if (shut.length) return { landed: false, held: true, ...(receipt.checks === FAST_CHECKS ? { stopTrain: true } : {}), detail: `refused at the merge: ${shut.join(' · ')}` };
      if (!merged.landed) {
        if (isGhMergeFailure(merged)) return { ...merged, held: true, stopTrain: true, mergeFailed: true };
        return receipt.checks === FAST_CHECKS && !/^REFUSE stale-base-revert:/m.test(merged.detail) ? { ...merged, held: true, stopTrain: true } : merged;
      }
      const last = merged.detail;
      try {
        const files = expectChanges(gitAt(paths.repo, { timeoutMs: 30_000 }), car.head, receipt.main);
        if (files.length) this.ledger({ event: 'train.expect-changed', pr: car.pr, head: car.head, files });
      } catch (error) { log(`LAND_TRAIN #${car.pr} expected results not read: ${String(error)}`); }
      if (read) this.ledger({ event: 'train.read-head-landed', pr: car.pr, head: car.head, kinds: read });
      if (fleet) {
        this.ledger({ event: 'train.fleet-landed', pr: car.pr, head: car.head, left: fleet.left() });
        if (!fleet.left()) this.ledger({ event: 'train.fleet-stopped', prs: fleet.took(), next: `read the next nightly run of main (gate-desk/main-suite.jsonl), then eln ops-value set ${FLEET_LEFT_KEY}` });
      }
      // Recording is observational: a ledger failure must not turn a completed merge into a failure.
      try { recordBatchLandOrder(taskAgentStatePath(paths.stateRoot), { pr: car.pr, head: car.head, base: receipt.main, at: new Date().toISOString() }); }
      catch (error) { log(`LAND_TRAIN #${car.pr} land-order ledger write failed: ${String(error)}`); }
      // The graph observes this receipt for every merge, including cars without a security review.
      const doneAt = new Date().toISOString();
      try {
        appendLedger(paths.stateRoot, { at: doneAt, doneAt, pr: car.pr, head: car.head, mode: 'live', event: 'landed', landedFiles: car.files ?? [], ...(receipt.lane ? { lane: receipt.lane } : {}), ...(car.receipt.startsWith('opwaiver-') ? { pregate: 'post-land' } : {}), why: skipWhy ?? why });
      } catch (error) {
        log(`LAND_TRAIN #${car.pr} merged; failed to record the landing: ${String(error)}`);
      }
      skippedReviews.delete(car.pr);
      // A prepared car already checked the remote tip under the lock. Read the new tip by identity and fetch only a missing object;
      // never move the shared remote-tracking ref backwards if another fetch has passed us.
      let landedRef = 'origin/main';
      if (prepared) {
        const remote = await gitAsync(paths.repo, ['ls-remote', 'origin', 'refs/heads/main'], policy.check.timeoutSec * 1000);
        const tip = remote.ok ? remote.out.split(/\s/)[0] ?? '' : '';
        if (/^[0-9a-f]{40}$/.test(tip)) {
          const fetched = commitHere(paths.repo, tip, policy.check.timeoutSec * 1000, gitEnv()) || (await gitAsync(paths.repo, ['fetch', '-q', '--no-tags', 'origin', tip], policy.check.timeoutSec * 1000)).ok;
          if (fetched) {
            landedRef = tip;
            const old = git(paths.repo, ['rev-parse', '--verify', 'refs/remotes/origin/main']);
            if (old.ok && git(paths.repo, ['merge-base', '--is-ancestor', old.out, tip]).ok)
              git(paths.repo, ['update-ref', 'refs/remotes/origin/main', tip, old.out]);
          }
        }
      } else await bringAsync(paths.repo, 'origin', ['+refs/heads/main:refs/remotes/origin/main'], policy.check.timeoutSec * 1000, gitEnv());
      const sha = await gitAsync(paths.repo, ['log', landedRef, '-n', '1', '--format=%H', `--grep=(#${car.pr})`], policy.check.timeoutSec * 1000);
      if (sha.ok && sha.out) {
        try {
          if (receipt.checks === FAST_CHECKS) {
            const parent = git(paths.repo, ['show', '-s', '--format=%P', sha.out]);
            if (parent.ok && parent.out === receipt.main) recordFastMain(paths.stateRoot, sha.out, parent.out);
          }
          await mainRatchet.landed(car.pr, sha.out);
        }
        catch (error) { log(`LAND_TRAIN #${car.pr} recovery failed: ${String(error)}`); }
      }
      if (life) {
        try {
          appendReceiptRow(lifeLedger, { ...life, kind: 'land', head: car.head, at: new Date().toISOString(), ...(sha.ok && sha.out ? { merged: sha.out } : {}) });
        } catch (error) { log(`LAND_TRAIN #${car.pr} life ledger land write failed: ${String(error)}`); }
      }
      return { landed: true, detail: last, ...(sha.ok && sha.out ? { mergeSha: sha.out } : {}) };
  }
  return {
    mainRatchet,
    proofOnly: car => systemDoor(paths, car, sharePolicy()).proof,
    systemSharePct: car => car ? systemDoor(paths, car, sharePolicy()).sharePct : sharePolicy().systemSharePct,
    unnamedKinds: car => systemDoor(paths, car, sharePolicy()).unnamed(),
    landsLeft: (pr, car) => car ? systemDoor(paths, car, sharePolicy()).left() : systemLandings(paths.stateRoot).leftFor(pr),
    covers,
    deskTicket: (pr, head) => liveDeskTickets(paths.stateRoot).ticket(pr, head) ?? liveHandGreens(paths).ticket(pr, head),
    headVerdict: car => landingVerdict(paths, car),
    fast: {
      cut() {
        const { cutting, unread } = releaseCuts(paths.stateRoot, new Date(), policy.cutHoldMaxMs ?? 0), said = unread.join(' ');
        if (said !== unreadReleases) { unreadReleases = said; if (said) appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.release-unread', releases: unread, landing: 'goes on' }) + '\n'); }
        return cutting.length > 0;
      },
      async check(commit, main, cars, signal, excluded) {
        // Asked here first, so that the build runs while the car is measured. A red one is the car's own: it leaves the line and its owner reads the error.
        for (const car of cars) {
          const screen = screenOf(car, main);
          if ('red' in screen) return { verdict: 'red', detail: `#${car.pr} ${screen.red}` };
        }
        let carriedFrom: Record<number, string> | undefined, deskGreen: CheckResult['deskGreen'], ratchetsAtDesk: (() => CheckResult) | undefined;
        if (cars.length) {
          const one = cars.length === 1 ? cars[0]! : undefined, measured = one && liveHandGreens(paths).get(one.pr, one.head, main);
          if (measured) {
            appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.hand-green-used', pr: measured.pr, head: measured.head, main, measuredMain: measured.main, host: measured.host, ageMin: Math.round((Date.now() - measured.at) / 60_000) }) + '\n');
            return { verdict: 'green', detail: `the hand line measured it on ${measured.host}`, unmeasured: 'types and build: left to the checks after landing' };
          }
          const { cheapChecks } = await import('../../kit/gate-desk/cheap-check.js');
          const young = cars.length === 1 ? sharePolicy().freshness.deskGreenLandsMs ?? 0 : 0, crosses = greensCross(paths), age = crosses && young ? sharePolicy().freshness.maxGreenAgeMs : young;
          const ask = (newRatchetMs?: number) => cheapChecks(liveDeskStore(paths.stateRoot), loadJobKinds(), main, cars, Date.now(), {
            repo: paths.repo, stateRoot: paths.stateRoot, maxAgeMs: age || sharePolicy().freshness.maxGreenAgeMs, ...(crosses ? { big: bigOf(paths), redAt: redOf(paths), ageBounded: young > 0 } : {}), readsLater: young > 0, newRatchetMs, front: young > 0, gained: gainedOf(sharePolicy()) });
          // One PR lands on the desk's word alone, so an older GREEN or one without main's new ratchet is measured there again.
          const stage = ask(young ? undefined : sharePolicy().freshness.newRatchetGreenMs);
          const alone = deskAlone(stage, cars.length, Date.now(), age);
          if (alone) {
            const from = alone.deskGreen?.[one!.pr], big = !!from?.job.startsWith('pregate-');
            if (big || Date.now() - (stage.greenAt ?? 0) > young) appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.big-green-used', pr: one!.pr, head: one!.head, main, measuredMain: from?.main, by: from?.job, kind: big ? 'big check' : 'older landing check', ageMin: Math.round((Date.now() - (stage.greenAt ?? 0)) / 60_000) }) + '\n');
            return alone;
          }
          carriedFrom = stage.carriedFrom; deskGreen = stage.deskGreen;
          // The gates below run every ratchet on the new main. When they did not, the desk measures the new ratchet as before.
          if (stage.overRatchet) ratchetsAtDesk = () => ask();
          // with unmeasured_lands a desk check that ended without a result leaves the word to the shard below
          if (stage.verdict !== 'green' && !(stage.verdict === 'unmeasured' && !stage.waiting && sharePolicy().check.unmeasuredLands)) return stage;
          if (stage.verdict !== 'green') try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.desk-unmeasured', cars: cars.map(c => c.pr), heads: cars.map(c => c.head), commit, detail: stage.detail.slice(0, 300) }) + '\n'); } catch { /* observation only */ }
        }
        const shard = (kind: 'gates' | 'tsc', more: { typesOnly?: boolean; excluded?: ReadonlySet<string>; timeoutMs?: number } = {}) => runShard(paths, policy, kind, { host: '', spot: false }, commit, main, cars,
          undefined, undefined, { fast: true, signal, excluded, baseline: mainRatchet, ...more });
        // Kept apart from the verdict of the ride: with the gates unmeasured and main's own type error the ride is red, and the body lets that pass.
        let gates: string | undefined;
        const parts = sharePolicy().check.typesApart ? await fastParts({ gates: async () => { const r = await shard('gates'); gates = r.verdict; return r; }, types: left => shard('tsc', { typesOnly: true, ...left }), now: Date.now },
          excluded ?? new Set(), policy.check.timeoutSec * 1000, signal) : await shard('tsc');
        const result: CheckResult = { ...parts, carriedFrom, deskGreen, verdict: parts.verdict === 'preempted' ? 'unmeasured' : parts.verdict };
        return withRatchets(result, sharePolicy().check.typesApart ? gates : result.verdict === 'green' ? 'green' : undefined, ratchetsAtDesk);
      },
      /** MEASURED-BEFORE-IT-BOARDS: the question `check` asks for one car, with the same age and the same reading of what main changed. */
      unmeasured(cars, alone, order = true) {
        const { freshness } = sharePolicy(), young = alone ? freshness.deskGreenLandsMs ?? 0 : freshness.maxGreenAgeMs, main = liveMain(paths.repo), out = new Map<number, string>();
        if (!(young > 0) || !main || !cars.length) return out;
        const { cheapChecks } = require('../../kit/gate-desk/cheap-check.js') as typeof import('../../kit/gate-desk/cheap-check.js');
        const now = Date.now(), desk = liveDeskStore(paths.stateRoot), rows = desk.list('cheap-check-'), store = { ...desk, list: () => rows }, kinds = loadJobKinds();
        let room = (freshness.deskWaitingMax ?? Infinity) - rows.filter(j => j.status === 'queued' && j.params.front === '1').length;
        const hand = alone ? liveHandGreens(paths) : undefined, crosses = greensCross(paths);
        for (const car of cars) {
          if (hand?.get(car.pr, car.head, main)) continue;
          if (Date.now() - now > AHEAD_MS) break; // the ride itself asks for the rest
          try {
            const { waiting } = cheapChecks(store, kinds, main, [car], now, { repo: paths.repo, stateRoot: paths.stateRoot, maxAgeMs: crosses ? freshness.maxGreenAgeMs : young, ...(crosses ? { big: bigOf(paths), redAt: redOf(paths), ageBounded: alone } : {}), readsLater: alone, ...(alone ? {} : { newRatchetMs: freshness.newRatchetGreenMs }), front: order, gained: gainedOf({ freshness }), mayAsk: () => order && room-- > 0 });
            if (waiting?.[car.pr] !== undefined) out.set(car.pr, waiting[car.pr]!);
          } catch { /* the ride asks again and says why */ }
        }
        return out;
      },
      async post(car) {
        const { liveReviewIo } = await import('../../kit/stage-ledger/review-live.js');
        const io = liveReviewIo(paths.stateRoot);
        if (!io) throw Error('Review ledger unavailable');
        const result = requestReview(io, { pr: car.pr, head: car.head, actor: 'LAND-TRAIN',
          via: 'land-train', scope: 'core', reason: 'Post-land core review' });
        if (!result.ok) throw Error(result.reason);
        return result.entry.state;
      },
    },
    deferredCheck: (car, sha) => checkLanded(car, sha, paths.repo, policy.check.timeoutSec * 1000, sh),
    deferredFailure: (car, detail) => postFailure(car, detail, d.repairCell, liveIncidentIo(paths.stateRoot, msgStoreMail('LAND-GRAPH'), { intakeSender: 'LAND-GRAPH' })),
    postLand() {
      postLandState = liveSecurityReviewState(new Date(this.now()));
      return postLandState.advisory;
    },
    async main() {
      return mainNow();
    },
    freshness: {
      mainStatus: main => { const result = mainStatus(paths.stateRoot, new Date(), main); return { ...result, status: result.checkStatus }; },
      async inspect(car, main) {
        const base = git(paths.repo, ['merge-base', main, car.head]);
        if (!base.ok) throw new Error('freshness merge-base unavailable');
        const count = git(paths.repo, ['rev-list', '--count', `${base.out}..${main}`]);
        const date = git(paths.repo, ['show', '-s', '--format=%ct', base.out]);
        if (!count.ok || !/^\d+$/.test(count.out) || !date.ok || !/^\d+$/.test(date.out)) throw new Error('freshness base facts unavailable');
        const tree = git(paths.repo, ['merge-tree', '--write-tree', main, car.head]);
        if (tree.status !== 0 && tree.status !== 1) throw new Error('freshness merge-tree unavailable');
        let resolved = false;
        if (tree.status === 1) {
          const prior = readSmartMergeReceipt(landDir, car.pr, car.head);
          resolved = patchFor(car, main) !== null;
          if (!resolved && !(prior?.headBefore === car.head && prior.main === main && prior.reviewRequired)) {
            await repairResolution(car);
            resolved = patchFor(car, main) !== null;
          }
        }
        const impact = standsAcrossMain(gitAt(paths.repo), 'freshness', car.head, main);
        const touched = impact.stands ? 0 : Number(count.out);
        return { overlap: impact.measured, base: base.out, behind: Number(count.out), ageH: Math.max(0, (Date.now() - Number(date.out) * 1000) / 3_600_000), conflict: tree.status === 1 && !resolved, touched };
      },
      async pretsc(car, commit, main, signal) {
        const deadlineMs = Date.now() + policy.freshness.pretscTimeoutSec * 1000;
        const timedOut = (): ShardResult => ({ verdict: 'unmeasured', detail: 'pre-tsc@- rc=124 · wall budget exhausted', signature: 'tsc:124' });
        if (signal?.aborted) return timedOut();
        const ranked = capacityHosts();
        const pinned = policy.freshness.pretscHosts.split(/\s+/).filter(h => ranked.includes(h));
        const note = (row: Record<string, unknown>) => { try { appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), pr: car.pr, head: car.head, ...row }) + '\n'); } catch { /* observation only */ } };
        // TRAIN-PRETSC-HOST-FIT: the measured pre-tsc attempts order the pool (fit first · unfit behind · timing-out hosts benched)
        // before the RAM ranking · absent policy block = the old pool.
        let base = pinned.length ? pinned : ranked;
        const fitPolicy = policy.freshness.pretscHostFit;
        if (fitPolicy) {
          const now = Date.now();
          let lines = '';
          try { lines = readFileSync(paths.ledgerFile, 'utf8'); } catch { /* no history = every host unmeasured */ }
          const attempts = readPretscAttempts(lines, policy.freshness.pretscTimeoutSec, policy.check.timeoutSec, now - (fitPolicy.windowMin + fitPolicy.benchMin) * 60_000);
          const fit = pretscHostFit(base, attempts, fitPolicy, policy.freshness.pretscTimeoutSec, now);
          if (fit.benched.length || fit.unfit.length) note({ event: 'train.pretsc-host-fit', hosts: fit.hosts, allBenched: fit.allBenched,
            benched: fit.benched.map(b => ({ host: b.host, streak: b.streak, until: new Date(b.untilMs).toISOString() })), unfit: fit.unfit });
          base = fit.hosts;
        }
        // TSC-HOST-RANK-MEM: hosts measured short of tsc RAM leave the pool before the CPU-ranked first pick.
        const probePool = await new Promise<PretscPool | 'aborted'>((resolvePool) => {
          const leftMs = deadlineMs - Date.now();
          if (signal?.aborted || leftMs <= 0) { resolvePool('aborted'); return; }
          let settled = false;
          const onAbort = () => { if (settled) return; settled = true; clearTimeout(timer); resolvePool('aborted'); };
          const timer = setTimeout(onAbort, leftMs);
          signal?.addEventListener('abort', onAbort, { once: true });
          pretscHostsByMemory(base, liveSlotProbe(), undefined, liveReserveKind(), liveKnobLookup()).then(
            (res) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolvePool(res); },
            () => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolvePool({ hosts: [...base], row: null }); },
          );
        });
        if (probePool === 'aborted') return timedOut();
        const pool = probePool;
        if (pool.row) note(pool.row);
        // Check the merged car's changed roots against main · a timeout re-picks the next host within one shared car deadline.
        const r = await pretscWithRepick(pool.hosts, base, fitPolicy?.repick ?? 0,
          (hosts, prePool) => {
            const on = (order: string[], pre: string[]): Promise<ShardResult> => {
              const remMs = deadlineMs - Date.now();
              if (signal?.aborted || remMs <= 0) return Promise.resolve(timedOut());
              return runShard(paths, policy, 'tsc', { host: '', spot: false }, commit, main, [car], order, pre, { signal, timeoutMs: remMs });
            };
            if (!fitPolicy?.perHost) return on(hosts, prePool);
            return livePretscHosts().run(hosts, fitPolicy, { signal, deadlineMs }, host => on([host], [host]), note);
          }, note, { signal, deadlineMs });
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
      const tip = git(paths.repo, ['rev-parse', 'origin/main']);
      const resolutionMain = tip.ok && git(paths.repo, ['merge-base', '--is-ancestor', tip.out, main]).ok ? tip.out : main;
      for (const car of cars) {
        const resolved = patchFor(car, resolutionMain);
        const tree = git(paths.repo, ['merge-tree', '--write-tree', commit, resolved ?? car.head]);
        const id = tree.out.split('\n')[0] ?? '';
        if (!tree.ok || !/^[0-9a-f]{40}$/.test(id)) {
          // With main alone too? The base may be a speculative train (main ⊕ train k), so ask origin/main itself (merge-tree exit code).
          const withMain = !resolved && tip.ok && !git(paths.repo, ['merge-tree', '--write-tree', tip.out, car.head]).ok;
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
      const run = (kind: ShardKind) => { const [cmd, args, extra] = shardCommand(paths, kind, pr, commit, main, ''); return sh(cmd, args, { env: { ...env, ...extra }, timeoutMs, signal: opts.signal }); };
      const [ratchet, tsc, iso] = await Promise.all([
        run('ratchet'),
        run('tsc'),
        opts.isolation ? run('isolation') : Promise.resolve({ rc: 0, out: 'isolation skipped (scene-only train)' }),
      ]);
      log(`LAND_TRAIN check ${commit.slice(0, 12)} on ${main.slice(0, 12)} ${JSON.stringify({ ratchet: ratchet.rc, tsc: tsc.rc, isolation: iso.rc })}`);
      // Main probes and pooled checks encode their signatures differently. A measured
      // ratchet RED on bare main is sufficient even when the combined signatures differ.
      if (!cars.length && commit === main) {
        const pass = { rc: 0, out: '' };
        const probe = classifyCheck({ ratchet, tsc: pass, isolation: pass });
        if (probe.verdict === 'green') await mainRatchet.measured(main, ratchet);
        if (probe.verdict === 'red') await mainRatchet.observe({ event: 'train.main-red', main, signature: probe.signature, names: ratchetNames(ratchet.out), output: ratchet.out });
      }
      const checked = cars.length ? await mainRatchet.compare(main, ratchet, () => {
        const [cmd, args, extra] = shardCommand(paths, 'ratchet', '1', main, main, '');
        return sh(cmd, args, { env: { ...env, ...extra }, timeoutMs, signal: opts.signal });
      }, { cars, commit, gate: 'ratchet' }) : ratchet;
      return classifyCheck({ ratchet: checked, tsc, isolation: iso });
    },
    land(car, receipt, signal, beforeLand, drillAdmission) { return performLand.call(this, car, receipt, signal, beforeLand, drillAdmission); },
    async prepareLand(car, receipt, signal, beforeLand, drillAdmission) {
      let publish!: (value: PreparedLand) => void;
      const ready = new Promise<PreparedLand>(resolve => { publish = resolve; });
      let proceed!: () => void;
      const wait = new Promise<void>(resolve => { proceed = resolve; });
      const rendezvous: Rendezvous = { publish: () => publish({ merge: () => { proceed(); return result; } }), wait };
      const result = performLand.call(this, car, receipt, signal, beforeLand, drillAdmission, rendezvous);
      void result.then(value => publish({ result: value }), error => publish({ result: { landed: false, held: true, detail: String(error) } }));
      return ready;
    },
    mergeBundle: () => sharePolicy().mergeBundle ?? 0,
    mergeRides: () => sharePolicy().mergeRides ?? 1,
    // Map-reduce shards: placed round robin on the policy's tsc hosts · empty = the capacity ranking (no facts = one pseudo host).
    shards: {
      health: policy.check.hostUnmeasuredBench && trainShardHealth(paths.stateRoot, policy.check.hostUnmeasuredBench),
      async pool() {
        // LAND-REFUSAL-PATTERN (대표 12-06 09:3x «꺼진 gcp3 — 머신 원장을 보고 결정»): a pinned host the guardian ledger rules out
        // (unknown · retired · unhealthy · reserved) never takes a shard · all ruled out = the capacity ranking below.
        const pinned = tscPool.filter((h) => !ledgerRulesOut(h.host));
        // Prefer admitted shard hosts within the existing eligible set. Never bypass pins or health checks.
        const ranked = pinned.length ? pinned : capacityHosts().map((host) => ({ host, spot: policy.check.spotHosts.includes(host) }));
        // An unreadable ledger keeps the existing order — pool priority is a preference, never a gate (r1 core).
        let land: ReturnType<typeof activeResourcePools> = [];
        try { land = activeResourcePools(readResourceLedgerShared(resourceLedgerPath(paths.stateRoot))).filter(p => p.purpose === 'land'); } catch { land = []; }
        const admitted = new Set(land.flatMap(p => p.members.map(m => m.host)));
        ranked.sort((a, b) => Number(admitted.has(b.host)) - Number(admitted.has(a.host)));
        return ranked.length ? ranked : [{ host: '', spot: false }];
      },
      capable(kind, hosts) {
        if (kind === 'ratchet') return hosts; // ratchetPool admits before applying preferences
        let lines = '';
        try { lines = readFileSync(paths.ledgerFile, 'utf8'); } catch { /* first attempt */ }
        const { admits } = shardAdmission(paths, kind, lines, policy, shardResources(kind));
        return hosts.filter(h => admits(h.host));
      },
      ratchetPool: cars => ratchetPool(paths, policy, cars),
      run: (kind, host, commit, main, cars, signal, gates, excluded) => runShard(paths, policy, kind, host, commit, main, cars, undefined, undefined, { signal, gates, excluded, baseline: mainRatchet }),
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
    readPauseMs: () => githubPauseMs(paths.stateRoot),
    async verifyReceipt(car) {
      const current = await prListed(d, car.pr).catch(() => null);
      const head = await fetchPrHeadAsync(paths.repo, car.pr, policy.check.timeoutSec * 1000);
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
      const blocked = boardingBlock(paths.repo, d, pr, diverted, greenAfterDiversion(paths));
      if (blocked) return { why: blocked.why };
      const stackBlock = await stackReader(paths, d, row => this.ledger({ ...row, pr: car.pr }))(pr);
      if (stackBlock) return { why: stackBlock, reboard: { to: head }, transient: true };
      const files = ownPaths(paths.repo, head);
      if (!files?.length || JSON.stringify(files) !== JSON.stringify(car.files))
        return { why: 'PR paths changed. Reboard for lane selection.', reboard: { to: head } };
      const verdict = boardingEnvelope(d, paths, pr, undefined, car.boarding);
      if (!('why' in verdict) && car.receipt.startsWith('opwaiver-') !== verdict.receipt.startsWith('opwaiver-'))
        return { why: 'Pregate admission changed', reboard: { to: head } };
      if (car.boarding && car.boarding.fingerprint !== verdict.fingerprint) {
        this.ledger({ event: 'train.boarding-envelope-fallback', pr: car.pr, head, reason: 'fingerprint mismatch' });
      }
      if ('why' in verdict) {
        if (verdict.lane === 'receipt') return { why: 'no GREEN receipt for current head', reboard: { to: head } };
        return { why: verdict.why, ...(verdict.lane === 'held' && verdict.reviewFail ? { reviewFail: true as const } : {}) };
      }
      if (patchId !== undefined) this.ledger({ event: 'train.car-follow', pr: car.pr, from: car.head, to: pr.head, patch_id: patchId });
      const contract = contractFromDocument(pr.body ?? '');
      if ('value' in contract && contract.value.goal) {
        try {
          const measured = identity.of(head);
          if (measured.ok) {
            const ledger = join(paths.stateRoot, 'land-graph', 'receipts.jsonl');
            const same = (from: string, to: string) => identity.same(from, to).same;
            const matches = matchingTrainContracts(readReceiptRows(ledger), car.pr, head, measured.patchId, same);
            const existing = trainLifeIdentity(matches, car.pr, head, measured.patchId, same);
            if ((matches.length === 0 || existing) && (!existing || existing.goal === contract.value.goal)) {
              appendGoalContract(ledger, { document: pr.body ?? '', pr: car.pr, head, odi: existing?.odi ?? measured.patchId });
            } else log(`LAND_TRAIN #${car.pr} life ledger contract goal conflict`);
          } else log(`LAND_TRAIN #${car.pr} life ledger identity unavailable: ${measured.reason}`);
        } catch (error) { log(`LAND_TRAIN #${car.pr} life ledger contract write failed: ${String(error)}`); }
      }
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
      const pr = await prListed(d, car.pr).catch(() => null);
      const selection = selectTrainReceipt(d, car.pr, car.head, paths);
      const admission = pr ? reviewHoldOf(d, { ...pr, head: car.head }, selection.carry?.kind === 'outside' ? null : selection.receipt) : null;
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
    classifyMemory: trainClassifyMemory(join(dirname(landTrainQueuePath(paths.stateRoot)), 'classify-memory.json')),
    asides(state) { const file = trainAsidesPath(paths.stateRoot); mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(state)); renameSync(`${file}.tmp`, file); },
    parkedKpi(state) { const file = trainParkedKpiPath(paths.stateRoot); mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(state)); renameSync(`${file}.tmp`, file); },
    situations: () => loadTrainSituations(),
    supervise: liveSupervise(paths.stateRoot),
    knobs: liveKnobs(paths.stateRoot),
    // the measuring code's identity: every ledger event of this process carries it (rev) · the supervisor reads only its own rev
    codeRevision: () => LOADED_REVISION,
    slimLedgerRun() {
      const run = randomUUID();
      const path = join(paths.stateRoot, 'land-graph', 'train.slim.jsonl');
      let pending: { key: string; event: Record<string, unknown>; at: string; lastAt: string; seen: number } | undefined;
      let failed = false; // one log line per run — an unwritable slim path never floods the log (the legacy ledger is untouched)
      const append = (row: Record<string, unknown>) => {
        try { appendFileSync(path, JSON.stringify(row) + '\n'); }
        catch (error) { if (!failed) log(`LAND_TRAIN slim ledger not written: ${String(error)}`); failed = true; }
      };
      const flush = () => {
        if (!pending) return;
        append({ ...pending.event, at: pending.at, lastAt: pending.lastAt, ledgerRun: run, seen: pending.seen });
        pending = undefined;
      };
      append({ event: 'train.run-header', ledgerRun: run, at: new Date().toISOString(), rev: LOADED_REVISION });
      return {
        record(event) {
          const key = JSON.stringify(event);
          const at = new Date().toISOString();
          if (pending?.key === key) { pending.seen++; pending.lastAt = at; return; }
          flush();
          pending = { key, event: JSON.parse(key) as Record<string, unknown>, at, lastAt: at, seen: 1 };
        },
        finish: flush,
      };
    },
    lesson(line) { try { appendFileSync(paths.knowhowFile, line + '\n'); } catch (e) { log(`LAND_TRAIN lesson not written: ${String(e)}`); } },
    now: () => Date.now(),
    ledger(event) {
      if (event.event === 'train.main-red' || event.event === 'train.adapt') void mainRatchet.observe(event);
      // The review node records the skip before landing. Preserve that decision through same-diff head refreshes.
      if (event.event === 'train.review-skipped' && typeof event.pr === 'number' && postLandState?.advisory) {
        skippedReviews.set(event.pr, postLandState.receiptLine);
      } else if (event.event === 'train.review' && typeof event.pr === 'number') {
        skippedReviews.delete(event.pr);
      }
      const line = JSON.stringify({ at: new Date(ledgerNow()).toISOString(), ...event, ...(LOADED_REVISION ? { rev: LOADED_REVISION } : {}) });
      try { writeFileSync(paths.ledgerFile, line + '\n', { flag: 'a' }); }
      catch (error) {
        // A stale-head row is the durable deduplication record: do not mark the receipt seen if it was not written.
        if (event.event === 'train.green-intake-skip' && event.why === 'stale-head') throw error;
      }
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

function policySource(path = process.env.ELANOUS_LAND_TRAIN_POLICY ?? LAND_TRAIN_POLICY, stateRoot?: string) {
  const source = readFileSync(path, 'utf8');
  const doc = parseYaml(source);
  // the imported parts have ledger values under their own file name; a changed part goes into the text in place of its import
  const parts = (Array.isArray(doc?.imports) ? doc.imports as unknown[] : []).filter((f): f is string => typeof f === 'string' && /^land-train-[a-z0-9-]+\.yaml$/u.test(f))
    .map(file => ({ file, own: parseYaml(readFileSync(join(LAND_TRAIN_POLICY, '..', file), 'utf8')) as Record<string, unknown> }));
  return () => {
    const effective = withOpsValues('land-train.yaml', doc, { stateRoot });
    const changed = parts.map(p => ({ ...p, now: withOpsValues(p.file, p.own, { stateRoot }) })).filter(p => p.now !== p.own);
    if (effective === doc && !changed.length) return source;
    return JSON.stringify(Object.assign({}, effective, changed.length ? { imports: (doc.imports as string[]).filter(f => !changed.some(p => p.file === f)) } : {}, ...changed.map(p => p.now)));
  };
}

export function loadLandTrainPolicyFile(path?: string, stateRoot?: string): string {
  return policySource(path, stateRoot)();
}

/** SYSTEM-LANDS-NAMED-KINDS: what this head changes against its merge base, minus the kinds DIRECTOR named. No answer from git is not «nothing». */
export function unnamedKindsOf(repo: string, head: string, lands: SystemLands | undefined): string[] | 'unread' {
  const files = changedFiles(repo, head);
  return files === 'unread' ? files : unnamedOf(files, lands, repo, head, () => false);
}
/** SYSTEM-NAMED-SOURCE-KEEPS-PERSON-PATHS: naming `source` or `policy` opens the kind, never a path a person lands (secrets, permissions, money,
 *  deletion, a customer's PC, real input, the gate). Such a PR has the kind `protected`, which no value can name. Docs and tests are read by their
 *  kind only, as before. Until 12-24 only the fleet's own door asked `handPath`; 53 of 525 landings in six hours would have passed on a review alone. */
function unnamedOf(files: { path: string; removed: string }[], lands: SystemLands | undefined, repo: string, head: string, /** the review of this head is on file and found nothing that blocks */ reviewed: () => boolean): string[] {
  const all = lands?.kinds ?? [], product = files.map(f => f.path).filter(path => !kindsOf([{ path, removed: '0' }], all).every(kind => kind === 'docs' || kind === 'tests'));
  const weaker = (paths: string[]) => weakerTestsDiff(gitAt(repo, { timeoutMs: 30_000 }), head, 'origin/main', paths) !== null;   // not read = weaker
  // REVIEWED-PATHS-LAND-BY-SYSTEM: a file that only keeps others out of the public copy is no reason for a person, and a file of `reviewed.paths` needs its review.
  const r = lands?.reviewed, kept = r && files.some(f => f.path === PUBLIC_LIST && f.removed === '0') && onlyKeepsOut(repo, head) ? product.filter(f => f !== PUBLIC_LIST) : product;
  const soft = r ? kept.filter(f => r.paths.test(f) && !r.keeps.test(f) && !handPath([f], true)) : [], hard = kept.filter(f => !soft.includes(f));
  return [...kindsOf(files, all, weaker).filter(kind => !lands?.named.includes(kind)), ...((hard.length && handPath(hard)) || (soft.length && handPath(soft) && !reviewed()) ? ['protected'] : [])];
}
const PUBLIC_LIST = 'release/public-export.yaml';
/** Every line this head adds to the public list stands under `exclude:` and names a plain path. Not readable = no. The caller knows that it takes none away. */
function onlyKeepsOut(repo: string, head: string): boolean {
  const diff = git(repo, ['diff', '-U0', '--no-renames', '--no-ext-diff', `origin/main...${head}`, '--', PUBLIC_LIST]), now = git(repo, ['show', `${head}:${PUBLIC_LIST}`]);
  if (!diff.ok || !now.ok) return false;
  const lines = now.out.split('\n'), added = [...diff.out.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].flatMap(m => Array.from({ length: Number(m[2] ?? 1) }, (_, i) => Number(m[1]) - 1 + i));
  const under = (i: number): string | undefined => { for (let n = i; n >= 0; n--) if (/^\S/.test(lines[n] ?? '') && !lines[n]!.startsWith('#')) return lines[n]; return undefined; };
  return added.length > 0 && added.every(i => /^  (?:- [A-Za-z0-9_.@*][^\s!'"&{}[\]]*(?:\s+#.*)?|#.*)$/.test(lines[i] ?? '') && /^exclude:\s*(#.*)?$/.test(under(i) ?? ''));
}
function changedFiles(repo: string, head: string): { path: string; removed: string }[] | 'unread' {
  const diff = git(repo, ['diff', '--numstat', '-z', '--no-renames', `origin/main...${head}`]);
  const files = diff.out.split('\0').filter(Boolean).map(row => { const [, removed = '', ...path] = row.split('\t'); return { path: path.join('\t'), removed }; });
  return !diff.ok || !files.length ? 'unread' : files;
}

/** MUST-IS-THE-SYSTEMS: a PR on the must-land list of this release is the system's whatever its number. 12-24: four repairs were put first with `land train must`; their
 *  numbers end in 76, 96, 97 and 98, so with a share of 60 the train left them out before it read the order, and the hand line had refused them while they were held:
 *  nobody had them for an hour and a half. Only whose it is changes: hold, review, conflict, protected paths and the counts are asked as before, and a share of 0 still
 *  stops everything. An unreadable list = by number, as before. */
export function shareOf(paths: Pick<LivePaths, 'stateRoot' | 'release'>, pr: number, sharePct: number, head?: string, urgentOn = false, rows?: readonly { pr: number; head: string }[]): number {
  if (sharePct <= 0) return sharePct;
  if (urgentOn && head && (rows ?? readUrgent(paths.stateRoot)).some(row => row.pr === pr && row.head === head)) return 100;
  try { return readMustLandList(paths.stateRoot, (paths.release ?? readableRelease)())?.prs.includes(pr) ? 100 : sharePct; } catch { return sharePct; }
}

/** What stands in the way of the PRs of a new must-land list, one line each; nothing is asked of GitHub. */
export function mustWaits(paths: Pick<LivePaths, 'stateRoot' | 'repo'> & { seatState?: string }, prs: readonly number[]): string[] {
  try {
    const heads = readSharedPrHeads(paths, [...prs]), held = heldPrs(paths.stateRoot);
    return prs.flatMap(pr => {
      const head = heads.get(pr), why = held.has(pr) ? 'a land hold stands' : !head ? 'its head is not on this machine: open?' : systemTakes(paths, pr, head);
      return why ? [`  #${pr} waits: ${why}`] : [];
    });
  } catch (e) { return [`  what stands in their way could not be read: ${String(e).slice(0, 120)}`]; }
}

/** The terms of one PR now. A PR of the fleet that brings more than the named kinds, or whose number is outside the share, rides on the fleet's
 *  own kinds and count, unless it touches a path a person lands. Everything else keeps the ordinary terms. */
export function systemDoor(paths: Pick<LivePaths, 'stateRoot' | 'repo' | 'release'> & { seatState?: string }, car: Pick<Car, 'pr' | 'head'>, policy: Pick<LandTrainPolicy, 'systemSharePct' | 'systemLands' | 'urgentFirst'> & Partial<Pick<LandTrainPolicy, 'proofOnly'>>, /** the hand line only asks whose it is: a review still to come is waited for by the ordinary gate */ asking = false, urgentRows?: readonly { pr: number; head: string }[]) {
  const { systemLands: lands } = policy, sharePct = shareOf(paths, car.pr, policy.systemSharePct, car.head, policy.urgentFirst?.on, urgentRows), changed = changedFiles(paths.repo, car.head);
  const unnamed = changed === 'unread' ? changed : unnamedOf(changed, lands, paths.repo, car.head, () => reviewIsClear(paths.stateRoot, car.pr, car.head) || (asking && !reviewOnFile(paths.stateRoot, car.pr, car.head)));
  const config = policy.proofOnly;
  let proof: ProofOnly | null = null;
  if (config?.on && changed !== 'unread' && noProduct(changed, { ...config, kinds: lands?.kinds ?? [] })) {
    const said = proofFacts(paths.stateRoot, car.head, sharedOpenList(paths)?.prs.find(p => p.number === car.pr), { ...config, kinds: lands?.kinds ?? [] });
    proof = said && proofOnly(changed, { ...config, kinds: lands?.kinds ?? [], ...said });
  }
  const own = systemLandings(paths.stateRoot), plain = { proof, fleet: false, read: undefined as string[] | undefined, sharePct, unnamed: () => unnamed, count: own, left: () => own.leftFor(car.pr) };
  // HAND-BACK: the hand line took this head back. No share, count or fleet rule gives it to the system again.
  // HAND-GREEN-IS-A-TICKET: with the hand line's own GREEN in hand there is nothing left to wait for.
  if (handedBack(paths.stateRoot, car.pr, car.head) && (urgentHandedBack(paths.stateRoot, car.pr, car.head) || !liveHandGreens(paths).ticket(car.pr, car.head))) return { ...plain, unnamed: () => [HANDED_BACK] };
  if (lands?.read && changed !== 'unread' && unnamed !== 'unread' && unnamed.length && unnamed.every(kind => READ_KINDS.has(kind)) && !keptForPerson(changed.map(f => f.path), lands.read.keeps)
    && readByDirector(paths.seatState, car.pr, car.head) && reviewIsClear(paths.stateRoot, car.pr, car.head)) return { ...plain, read: unnamed, unnamed: () => [] as string[] };
  if (!lands?.fleet || sharePct <= 0 || changed === 'unread' || unnamed === 'unread' || (systemOwns(car.pr, sharePct) && !unnamed.length)) return plain;
  const over = unnamed.filter(kind => !lands.fleet!.kinds.includes(kind));
  if (over.length || handPath(changed.map(f => f.path)) || !fleetHead(paths.stateRoot, car.pr, car.head)) return plain;
  const count = systemLandings(paths.stateRoot, lands.fleet.open);
  return { ...plain, fleet: true, read: undefined, sharePct: 100, unnamed: () => [] as string[], count, left: () => count.leftFor(car.pr) || -1 };
}

/** Milliseconds until the governor lets a PR be read again; `pr view` is a GraphQL call. */
export const githubPauseMs = (stateRoot: string, now = Date.now()): number => Math.max(0, (activeCooldown({ stateRoot, now: () => now }, 'graphql')?.until ?? 0) - now);

/** The PRs in the train's queue that no lane has parked and that could be read. No queue file = none. */
function boardable(stateRoot: string): ReadonlySet<number> {
  try { return new Set(parseQueue(readFileSync(landTrainQueuePath(stateRoot), 'utf8')).filter(l => !/\bparked:|expired; read unknown/i.test(l.note)).map(l => l.pr)); } catch { return new Set(); }
}

/** READ-HEAD-WAKES: what may have changed since this head was set aside for a person. The door itself decides again when it boards. */
export function readNow(paths: Pick<LivePaths, 'stateRoot' | 'seatState' | 'repo'>, car: Pick<Car, 'pr' | 'head'>): boolean {
  if (!reviewIsClear(paths.stateRoot, car.pr, car.head)) return false;
  const policy = trainPolicyReader(paths.stateRoot)(), lands = policy.systemLands;
  if (lands?.read && readByDirector(paths.seatState, car.pr, car.head)) return true;
  // REVIEWED-PATHS-LAND-BY-SYSTEM: set aside before its review was there, and nothing but that review was missing.
  return !!lands?.reviewed && systemDoor(paths, car, policy).unnamed().length === 0;
}

/** The PRs whose land hold stands now. Who may hold is asked once for each seat and kind of word: 450 holds took 7 seconds one by one. */
export function heldPrs(stateRoot: string): ReadonlySet<number> {
  const stands = new Map<string, boolean>(), out = new Set<number>();
  for (const [pr, h] of Object.entries(readHolds(stateRoot))) {
    const key = JSON.stringify([h.by, holdKind(h.reason)]); if (!stands.has(key)) stands.set(key, !!holdVerdict(h).block);
    if (stands.get(key)) out.add(Number(pr));
  }
  return out;
}

/** LOOKS-AT-ITS-OWN: outside the share, and no PR of the fleet, which has a count of its own. The look asks it for each line of the queue, and
 *  keeps the PRs of its must-land list itself, from the one reading it has. */
export function outsideShare(paths: Pick<LivePaths, 'stateRoot'>, pr: number, head: string | undefined, { systemSharePct, systemLands }: Pick<LandTrainPolicy, 'systemSharePct' | 'systemLands'>): boolean {
  if (systemOwns(pr, systemSharePct)) return false;
  if (!systemLands?.fleet || systemSharePct <= 0) return true;
  return !!head && !fleetHead(paths.stateRoot, pr, head, true); // no git: 385 lines asked it once each, 6.5 s a look
}

/** The receipt a train would take for this head, by the same choice: one that main has passed over is none. */
export function holdsReceipt(d: Pick<LandDeps, 'stateRoot' | 'receipt'>, paths: LivePaths, pr: number, head: string): boolean {
  const { receipt } = selectTrainReceipt(d, pr, head, paths);
  return !!receipt && !('red' in receipt && receipt.red);
}

/** SHARE-LEAVES-NO-PR-ALONE: may the system land this head now? '' = yes; else its words, and the PR is the hand line's. On 12-23 the hand line
 *  read only the number (PR % 100 < 25) while the system took docs and tests, once: nine code PRs had no line for two minutes. */
export const LANDED_WHY = 'it has landed';
const LIST_AGE_MS = 3_600_000;   // not-policy: the list is taken anew every few minutes; one of an hour ago says nothing about a PR that was opened again
/** CLOSED-IS-ANSWERED-AT-ONCE. S: the hand line asks about every PR of its list. C: 12-31, 18 closed ones cost it a full question each, 186 times in half an
 *  hour. A: the shared list of open PRs knows. A number the list passes and does not name was not open when it was taken; a newer number, or no list, says
 *  nothing here and is asked in full. And a head that changes nothing is nobody's to land: its files were «unread» for good. '' = go on. */
export function nothingToLand(paths: Pick<LivePaths, 'stateRoot' | 'repo'>, pr: number, head: string): string {
  const list = lastOpenPrSnapshotFile(paths.stateRoot, snapshotTarget(paths.repo), LIST_AGE_MS), open = list ? [...list.prs, ...(list.skipped ?? [])].map(p => p.number) : [];
  if (open.length && !open.includes(pr) && open.some(n => n > pr)) return 'closed: it is not among the open pull requests';
  const files = ownPaths(paths.repo, head);
  return files && !files.length ? 'nothing to land: it changes no file' : '';
}
/** Its own commit names a landed PR at the end of its title. One the list still names can only have landed since, so not the whole month is read. */
function landedOnMain(paths: Pick<LivePaths, 'stateRoot' | 'repo'>, pr: number): boolean {
  const list = sharedOpenList(paths), since = list?.prs.some(p => p.number === pr) ? new Date(list.fetchedAt - 86_400_000).toISOString() : '30.days';
  return git(paths.repo, ['log', 'origin/main', '--format=%s', '--fixed-strings', `--grep=(#${pr})`, `--since=${since}`]).out.split('\n').some(title => title.trimEnd().endsWith(`(#${pr})`));
}
export function systemTakes(paths: Pick<LivePaths, 'stateRoot' | 'repo' | 'release'> & { seatState?: string }, pr: number, head: string, /** HAND-BACK: the hand line asks, before it measures or merges this PR */ hand?: { ledgerFile: string; now?: number; /** a receipt this head can board on now */ holds?: (pr: number, head: string) => boolean;
  /** ANSWER-FIRST: the order at the desk is given by somebody else, after this answer */ later?: (pr: number, head: string) => void }, urgentRows?: readonly { pr: number; head: string }[]): string {
  // The hand line names a head by its first 12 digits, and the reader of the tests takes 40: 22 of 26 PRs were «less-tests» for that alone (12-24).
  const full = git(paths.repo, ['rev-parse', '--verify', '-q', head + '^{commit}']), car = { pr, head: full.ok ? full.out : head }, policy = trainPolicyReader(paths.stateRoot)(), door = systemDoor(paths, car, policy, true, urgentRows);
  if (door.proof) return door.proof.reason;
  const why = notOurs(car, door.sharePct, door.unnamed, door.left);
  if (why || !hand) return why;
  // 12-24: 7 of 10 PRs handed back with «the system said nothing about it» had landed the day before. One that landed is nobody's: no check, no row.
  // Its own commit names it at the end of the title. #49883 and #52024 are open, and another PR's body names them.
  if (landedOnMain(paths, pr)) return LANDED_WHY;
  const urgent = policy.urgentFirst?.on ? readUrgent(paths.stateRoot).find(row => row.pr === pr && row.head === car.head) : undefined;
  if (urgent?.readyAt !== undefined && policy.urgentFirst) {
    const hold = readHolds(paths.stateRoot)[String(pr)], held = !!hold && !!holdVerdict(hold).block;
    if (held) return why;
    const back = withClaimLock(paths.stateRoot, () => urgentHandBack(paths.stateRoot, hand.ledgerFile, pr, car.head, urgent.readyAt!, policy.urgentFirst!.boardWithinMin, hand.now ?? Date.now()));
    return back ? `${PERSON_WHY}${HANDED_BACK}` : why;
  }
  const age = policy.freshness.deskGreenLandsMs ?? 0;
  const min = policy.systemLands?.handBackMin ?? 0, hold = readHolds(paths.stateRoot)[String(pr)], held = !!hold && !!holdVerdict(hold).block;
  // SYSTEM-FIRST: the minutes start when this head first becomes ready, survive a restart, and a new head starts again.
  // A check, a place in a train or a merge under way is the system doing something, so the hand line is not told it may land.
  // The question itself is not that work: a check is ordered only when the hand line is about to measure the head.
  // A book or a desk that cannot be read throws: an unreadable answer never means «land».
  const now = hand.now ?? Date.now();
  if (!held) noteHeadReady(paths.stateRoot, pr, car.head, now);
  const readyAt = headReadyAt(paths.stateRoot, pr, car.head);
  let busy = '';
  try { busy = systemBusyWith(paths.stateRoot, hand.ledgerFile, pr, car.head, undefined, now, policy.intake.runDeadlineSec ? policy.intake.runDeadlineSec * 1000 : undefined); }
  catch (e) {
    // The desk only says whether a check runs. Without that word the head counts as busy: it waits twice the time, and is not left alone for good.
    if (!String(e).includes(DESK_UNREAD)) return `the system's answer cannot be read: ${String(e).slice(0, 160)}`;
    busy = DESK_UNREAD;
  }
  const merging = busy === 'a merge of this head is under way';
  const stood = !held && !merging && workerStands(hand.ledgerFile, boardable(paths.stateRoot), min, now);
  const due = readyAt !== undefined && min > 0 && now - readyAt >= (busy ? 2 : 1) * min * 60_000; // not-policy: busy work has at most twice the configured time
  // ANSWER-FIRST. S: a PR that is the system's is ordered at the desk by this question. C: 12-31, with share 100 that took up to 37 s (is its old GREEN still good:
  // git, 5,400 desk files), the hand line hung up after 20, and heard nothing. Q: does the answer need it? A: no. Until the set time it is «system», after it «hand»;
  // a desk that says no writes that in the book, and the next question reads it there.
  const settled = !!stood || due || merging, ordered = !settled && hand.later && full.ok;
  if (ordered && (!busy || busy === DESK_UNREAD)) hand.later!(pr, full.out);
  const cannot = settled || ordered || (full.ok && liveHandGreens(paths).ticket(pr, full.out)) ? undefined : askDesk({ ...paths, ledgerFile: hand.ledgerFile }, pr, full.ok ? full.out : null, age, now, policy.freshness.deskWaitingMax, () => !!hand.holds?.(pr, car.head), () => lightAnswer(paths, policy.freshness, pr, car.head));   // no word = it measures, or has a young GREEN
  if (merging) return why;
  return askHandBack(paths.stateRoot, hand.ledgerFile, pr, head, min, now, cannot ?? (stood || undefined), !!busy, held) ? `${PERSON_WHY}${HANDED_BACK}` : why;
}

/** PASSED-OVER-GOES-TO-THE-DESK. S: main has passed over a pregate GREEN, so the head is measured once more. C: on 12-24 that pregate waited 79 minutes for a
 *  server and 14 of 65 such PRs landed, while a PR that never had a receipt was measured by the desk after 7. Q: why is the one with a receipt behind? A: it is not:
 *  a PR the system may land by itself asks the desk, whose GREEN is the ticket every other PR of the share boards on. The desk says no (RED, no room, two checks
 *  without a result), or a person lands it = the pregate, as before.
 *  Observation: `train.receipt-regate` with the desk's job. Decision: the same door and limits as the hand line's question. Recovery: `freshness.desk_green_lands_min` 0. */
function passedOverAtDesk(paths: LivePaths, pr: number, head: string, /** its pregate, when one was asked for */ pregate?: string): string | undefined {
  const { freshness } = trainPolicyReader(paths.stateRoot)(), age = freshness.deskGreenLandsMs ?? 0;
  if (!(age > 0) || pregate === 'running' || systemTakes(paths, pr, head) || askDesk(paths, pr, head, age, undefined, freshness.deskWaitingMax) !== undefined) return undefined;
  return openCheck(paths.stateRoot, pr, head);
}

/** SYSTEM-LANDS-LEFT: the PRs that took one of the counted landings. Only a ledger write opens landings, and each write starts a new
 *  count: the value and its rev come from one row, read again under the merge lock. The PR is written before its merge command, so a
 *  crash can cost a landing and never add one. */
export function systemLandings(stateRoot: string, /** given = the fleet's own count: the policy opens it, a ledger write starts a new one */ fleetLeft?: number) {
  const fleet = fleetLeft !== undefined, file = join(stateRoot, 'land-graph', fleet ? 'fleet-landings.json' : 'system-landings.json');
  const now = (): { rev: number; prs: number[]; set: number; left: number } => {
    const store = OpsValueStore.open(stateRoot, { readonly: true });
    let row; try { row = store?.get(fleet ? FLEET_LEFT_KEY : LEFT_KEY); } finally { store?.close(); }
    const open = row && (!row.until || Date.parse(row.until) > Date.now()) ? { rev: row.rev, set: Number(row.value) } : { rev: 0, set: fleetLeft ?? 0 };
    const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { rev: number; prs: number[] } : null, prs = saved?.rev === open.rev ? saved.prs : [];
    return { rev: open.rev, prs, set: open.set, left: Math.max(0, open.set - prs.length) };
  };
  return {
    left: () => now().left,
    /** This count as it stands: what was opened, by which write, and what is left of it. */
    state: () => { const n = now(); return { key: fleet ? FLEET_LEFT_KEY : LEFT_KEY, rev: n.rev, set: n.set, left: n.left }; },
    /** The PRs that took a landing of this count. */
    took: () => now().prs,
    /** What this PR finds: a PR that already took one tries again for free. */
    leftFor: (pr: number) => { const n = now(); return n.prs.includes(pr) ? 1 : n.left; },
    take(pr: number): boolean {
      const n = now();
      if (n.prs.includes(pr)) return true;
      if (!(n.left > 0)) return false;
      mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify({ rev: n.rev, prs: [...n.prs, pr] })); renameSync(`${file}.tmp`, file);
      return true;
    },
  };
}

/** SYSTEM-LANDINGS-RUN-LOW (DIRECTOR 12-24 17:44). S: a counted number of landings is opened and every merge takes one. Q: who hears that they end? On 12-24 the 100 of
 *  07:56 were used up at 17:06 and the system stood for 38 minutes: the ledger said so, and nobody was told. A: the owner of landing gets one mail when fewer than
 *  `system_lands.warn_left_pct` percent are left and one when none is; each count (the rev of its value) says each once.
 *  Observation: `train.landings-low`. Decision: the count under the merge lock. Recovery: `eln ops-value set <key>` opens a new count; at 0 the hand line lands every PR at once. */
export function sayLandingsLow(count: Pick<ReturnType<typeof systemLandings>, 'state'>, warnPct: number, ledger: (row: Record<string, unknown>) => void,
  mail: (key: string, to: string, body: string, meta: { actionRequired: boolean }) => unknown = msgStoreMail('LAND-GRAPH')): void {
  try {
    const { key, rev, set, left } = count.state();
    // One landing takes one, so each line is crossed once; a retry that crosses it again finds its mail by the same name.
    if (!(warnPct > 0) || !(set > 0) || (left !== 0 && left !== Math.ceil(set * warnPct / 100) - 1)) return;
    ledger({ event: 'train.landings-low', key, left, of: set, countRev: rev });
    mail(`landings-low:${key}:${rev}:${left ? 'low' : 'none'}`, 'TRAIN-MANAGER', left
      ? `The system may land ${left} more PRs of the ${set} that were opened. At 0 it stops and only the hand line lands. To go on: eln ops-value set '${key}' <number> --by <you> --why <reason>.`
      : `The system has used all ${set} landings and has stopped. Only the hand line lands now. To go on: eln ops-value set '${key}' <number> --by <you> --why <reason>.`, { actionRequired: true });
  } catch (error) { ledger({ event: 'train.landings-low', error: String(error).slice(0, 200) }); }   // a notice never stops a landing
}

/** Keep the boot YAML as the fallback for unset/expiry. Check the overlay even when expiry has not bumped the rev. */
export function trainPolicyReader(stateRoot: string) {
  const read = policySource(undefined, stateRoot);
  let previous: { source: string; policy: LandTrainPolicy } | undefined;
  return () => {
    const source = read();
    if (source !== previous?.source) previous = { source, policy: parseLandTrainPolicyText(source) };
    const { policy } = previous;
    return policy.systemLands ? { ...policy, systemLands: { ...policy.systemLands, left: systemLandings(stateRoot).left(),
      ...(policy.systemLands.fleet && { fleet: { ...policy.systemLands.fleet, left: systemLandings(stateRoot, policy.systemLands.fleet.open).left() } }) } } : policy;
  };
}

function liveReviewDispatcher(policy: LandTrainPolicy, paths: LivePaths) {
  return async () => {
    const { liveReviewIo } = await import('../../kit/stage-ledger/review-live.js');
    return (car: Pick<Car, 'pr' | 'head'>, now: Date) => dispatchTrainReview(liveReviewIo(paths.stateRoot), car.pr, car.head, now,
      // HOST-PATH-LITERALS-TO-CFG: the ledger stores the checkout as a token (`${hq.root}/latest`), never this host's literal.
      { refreshAfterMs: policy.intake.holdBackoffSec * 1000, trainRepo: portableHostPathLive(paths.repo) });
  };
}

/** Queue intake sends asks through the same door as the train's review node. */
export function liveReviewAskAhead(policy: LandTrainPolicy, paths: LivePaths) {
  const dispatcher = liveReviewDispatcher(policy, paths);
  return async (car: Pick<Car, 'pr' | 'head'>, now: Date) => (await dispatcher())(car, now);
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
