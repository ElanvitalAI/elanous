import { existsSync, mkdirSync, openSync, closeSync, writeSync, realpathSync, readdirSync, readFileSync, statSync, writeFileSync, renameSync, rmSync, lstatSync, readlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir, hostname, loadavg } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { Command } from 'commander';
import {
  createTerminalConfirmChannel,
  requestConfirmation,
  type ConfirmChannel,
  type ConfirmOpts,
  type ConfirmResult,
} from '../hitl/confirm.js';
import { EVERY_OPEN_PR } from '../git-fs/every-open-pr.js';
import { forbidFullTypecheckOnLocal, isHeadquartersTypecheckShell, runGate as runChangedTypecheckGate, typecheckDispatchFlags } from '../../scripts/ci-typecheck-changed.js';
import { runIsolationHardcodeGate } from '../../scripts/ci-isolation-hardcode-gate.js';
import { androidFilesIn, runAndroidUnitTestGate } from '../../scripts/ci-android-unit-tests.js';
import { iosFilesIn, runIosUnitTestGate } from '../../scripts/ci-ios-unit-tests.js';
import { runPwaBuildGate } from '../../scripts/ci-pwa-build-gate.js';
import { runMockModuleRestoreGate } from '../../scripts/ci-mock-module-restore-gate.js';
import { runModelHardcodeGate } from '../../scripts/ci-model-hardcode-gate.js';
import { runDaemonPortGate } from '../../scripts/ci-daemon-port-gate.js';
import { runPublicLeakGate } from '../../scripts/ci-public-leak-gate.js';
import { exportLeakCheck, publicExportChangedFiles, type ExportLeakCheck } from '../../scripts/ci-public-export-leak-gate.js';
import { exportImportCheck, type ExportImportCheck } from '../../scripts/ci-public-export-import-gate.js';
import { checkCommands, extractElanousCommands, type Finding as DocsCliFinding } from '../../scripts/docs-cli-check.js';
import { runTestInterferenceGate } from '../../scripts/ci-test-interference-gate.js';
import { landGlobalChecks, runLandGlobalChecksGate } from '../../scripts/land-global-checks.js';
import { isGoalDocumentFileName } from '../self-implement/goal-document.js';
import { queryFederatedUnfinishedRunLedgers, type FederatedUnfinishedRunLedgerEntry, type FederatedUnfinishedRunLedgerQuery } from '../self-implement/run-ledger.js';
import { queryRunningRuns, type RunningRunsResult } from '../self-implement/running-runs.js';
import { debug } from '../debug/log.js';
import { runGitCommand } from '../git-fs/runner.js';
import { callingSeatFromEnv, decidePushSeatOwnership, delegatedSeatsOf, seatLabelOf } from '../git-fs/push-ownership.js';
import {
  defaultCensusParallelRunner,
  defaultCmdRunner,
  DEFAULT_PR_GH_COMMAND_TIMEOUT_MS,
  makePrManager,
  resolveDeliverableBase,
  sanitizeCredentialText,
  type CmdRunner,
  type PrManager,
  type UpsertPrOutcome,
} from '../autopilot/pr-manager.js';
import { observePrLineage } from '../pr-tool/census.js';
import {
  collectBaseLandingCommits,
  computeGranularityStats,
  computeLineageStats,
  computeSourceSplit,
  extractPrNumberFromSubject,
  formatLineageReport,
  countRecentLandings,
  DEFAULT_GRANULARITY_SINCE,
  formatGranularityReport,
  formatOverlapAdvisory,
  formatRecentLandingRateAdvisory,
  formatSourceSplitReport,
  overlapWithCurrentChanges,
  parseNameOnlyList,
  previousLandingSummary,
  unionPaths,
} from './pr-granularity.js';
import { branchLineageSlug, findSiblingPrs } from './pr-lineage.js';
import { parseReleaseNoteSection } from '../release-loop/release-note.js';
import { registerPrLandOptions } from './pr-land-options.js';
import { landingFreezeMessage } from '../release-loop/landing-freeze.js';
import type { ReviewAdmissionNote, TrainReviewAdmission, VerifyOverlapEvidenceInput } from './pr-land-overlap-evidence.js';
import { classifyTypecheckDrift, executeDriftPlan, planDriftRepair, resolveDriftAutorepairMode, type DriftDeps } from './pr-land-drift-repair.js';
import { needsConductorMapRefresh, openConductorMapRefreshPr } from './pr-land-conductor-map.js';
import { runTypeDriftRadarAfterLanding } from './pr-land-drift-radar.js';
import { gateEnvFingerprint, gateLockfileHash, loadGateReceipts } from '../self-implement/gate-receipt-registry.js';
import { getUserConfig } from '../user-config/reader.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { spawnElanousSync as defaultSpawnElanousSync } from '../instance/spawn-elanous.js';
import { msgPostArgsAsCaller } from '../kit/mail-route/sender.js';
import { classifyPrLandRefusal, mayLaunchPrLandDriftRepair, observeDirectPrLandRefusal, observePrLandRefusal, type PrLandRefusalContext } from './pr-land-refusal.js';
import { bindPrLandRefusalToRecover, PR_LAND_CARD_ID_ENV } from './pr-land-recovery.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from './pr-land-heavy-remote.js';
import { runPrLandRemoteGit, type PrLandRemoteGitInput, type PrLandRemoteGitResult } from './pr-land-remote-git.js';
import { readPrBaseNameWithRetry } from './pr-land-base-read.js';
import { comparePinnedLandingHead, readContractShadowLanding } from './pr-land-contract-shadow.js';
import { integrateTrain } from '../self-implement/merge-train.js';
import type { LandingPodShadowInput, LandingPodShadowVerdict } from './pr-land-pod-shadow-job.js';
import type { TaskCard } from '../task-agent/task-hand.js';
import { INFLIGHT_REGISTRY_FILE, removeInflightForPr } from '../pr-tool/inflight-registry.js';
import type { L8ShadowQueueDeps } from '../self-implement/l8-merge-queue.js';
import { createMacrophageRuntime } from '../release-loop/macrophage-heal-node.js';
import { censusOpenPrs, gitLocalPatch, guardNewPr, parseDiffHunks, readOpenPrs, sharedCensusDiffCache, type Seat } from '../pr-tool/census.js';
import { snapshotOpenPrSource } from '../kit/work-pull/open-pr-pages.js';
import { guardHotspotStart, hotspotApprovalCommentId, type HotspotApproval, type HotspotApprovalSource } from './open-guard.js';
import { recordHotspotStartForecast, type HotspotStartForecastRow } from './hotspot-start-forecast.js';
import { registerRestackPlanCommand } from './pr-land-restack.js';
import { remoteUrlVia } from '../git-fs/origin-url.js';
import { OP_FACE_SEATS } from '../seat/director-seat.js';

export { branchLineageSlug, findSiblingPrs };

export interface PrLandOpts {
  /** Pin an existing PR and its reviewed head; both must be supplied together. */
  pr?: string;
  expectedHead?: string;
  base?: string;
  cwd?: string;
  dryRun?: boolean;
  hold?: boolean;
  title?: string;
  titleFile?: string;
  body?: string;
  bodyFile?: string;
  commitMessage?: string;
  commitMessageFile?: string;
  includeActiveRunFiles?: boolean;
  excludeActiveRunFiles?: boolean;
  excludeActiveRunSources?: boolean;
  landReason?: string;
  /** Explicit reason for bypassing the landing freeze. */
  forceFreeze?: string;
  /** Land even though changed files would leak into the public export (the reason goes in --land-reason). */
  allowPublicLeak?: boolean;
  /** Pinned landing only: JSON evidence (rebased · re-gated · reviewed head) that replaces the unavailable non-interactive overlap approval. */
  overlapEvidence?: string;
  /** Pinned landing opt-in: run the heavy changed-file gate on msb1 at the reviewed head and current main tip. */
  heavyRemote?: boolean;
  /** Opt-in comparison of the heavy remote verdict with a Pod Job; the remote verdict still decides landing. */
  heavyOnPodShadow?: boolean;
}

type PrLandDirectAuthorization =
  | { allowed: true; auditActor?: 'OP' | 'train-runner'; seat?: string }
  | { allowed: false; seat: string };

/**
 * Direct merge authority for `pr land`. `ELANOUS_TRAIN_RUNNER=1` is the one process marker
 * trusted train runners must pass; `ELANOUS_TRACK` identifies a seat. Seats may still use
 * `--hold` to create/update a PR without merging it. Calls without a seat identity retain the
 * existing manual CLI path; this guard restricts identified seats.
 */
export function authorizePrLandDirectMerge(
  opts: Pick<PrLandOpts, 'hold'>,
  env: NodeJS.ProcessEnv = process.env,
): PrLandDirectAuthorization {
  if (opts.hold) return { allowed: true };
  const raw = env.ELANOUS_TRACK?.trim() ?? '';
  // SECURITY-FU-48126 (#48126 authz): the grant and the audit must name the SAME seat. The grant is an exact face
  // seat (DIRECTOR, or OP during the cutover) after trim and case fold; the audit records that normalized seat,
  // never the raw track, so a folded or padded track cannot land as a different seat than the one that was allowed.
  const seat = raw.toUpperCase();
  if ((OP_FACE_SEATS as readonly string[]).includes(seat)) return { allowed: true, auditActor: 'OP', seat };
  if (env.ELANOUS_TRAIN_RUNNER?.trim() === '1') return { allowed: true, auditActor: 'train-runner', ...(raw ? { seat: raw } : {}) };
  return raw ? { allowed: false, seat: raw } : { allowed: true };
}

export interface PrGranularityOpts {
  since?: string;
  cwd?: string;
  base?: string;
  withSource?: boolean;
}

/** `GIT-S14` 재시도 횟수·간격. 표본의 재시도는 «즉시»에도 성공했다 — 짧게 둔다. */
export const PR_LAND_MERGEABLE_UNKNOWN_RETRIES = 3;
export const PR_LAND_MERGEABLE_UNKNOWN_WAIT_MS = 5_000;

const CONFLICT_AUTOMERGE_DISABLE = new Set(['0', 'false', 'off', 'no']);

function conflictAutomergeEnabled(): boolean {
  const value = process.env.ELANOUS_PR_LAND_CONFLICT_AUTOMERGE?.trim().toLowerCase();
  return value === undefined || !CONFLICT_AUTOMERGE_DISABLE.has(value);
}

function isAppendOnlyDocConflict(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.every((path) => path.startsWith('docs/')
    && /\.(?:md|mdx|txt|rst|csv|tsv)$/i.test(path));
}

/** Cross-process, at-most-once claim for one pinned PR head. */
function claimConflictAutomergeAttempt(pr: number, head: string, stateDir?: string): boolean {
  const root = stateDir ?? join(elanousStateRoot(), 'pr-land-conflict-automerge');
  const key = createHash('sha256').update(`${pr}:${head.toLowerCase()}`).digest('hex');
  const file = join(root, `${key}.json`);
  try {
    mkdirSync(root, { recursive: true });
    const fd = openSync(file, 'wx', 0o600);
    try { writeSync(fd, JSON.stringify({ pr, head: head.toLowerCase(), claimedAt: new Date().toISOString() })); }
    finally { closeSync(fd); }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function githubOwnerRepo(raw: string): string | undefined {
  const value = raw.trim();
  let path: string;
  if (value.startsWith('git@github.com:')) {
    path = value.slice('git@github.com:'.length);
  } else {
    let parsed: URL;
    try { parsed = new URL(value); } catch { return undefined; }
    const ssh = parsed.protocol === 'ssh:';
    if ((!ssh && parsed.protocol !== 'https:') || parsed.hostname.toLowerCase() !== 'github.com'
      || parsed.port || parsed.search || parsed.hash || parsed.password
      || (ssh ? parsed.username !== 'git' : parsed.username !== '')) return undefined;
    path = parsed.pathname.replace(/^\//, '');
  }
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(path);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined;
}

function conflictOwnerSeat(login: string | undefined): string {
  if (!login) return 'OP';
  try {
    const mapping: unknown = JSON.parse(process.env.ELANOUS_PR_CONFLICT_OWNER_MAP ?? '{}');
    const seat = mapping && typeof mapping === 'object' ? (mapping as Record<string, unknown>)[login] : undefined;
    return typeof seat === 'string' && ['OP', 'TC', 'MK', 'UX', 'OPT', 'OPC'].includes(seat) ? seat : 'OP';
  } catch { return 'OP'; }
}

function notifyCodeConflictOwner(input: {
  cwd: string; pr: number; head: string; files: readonly string[]; reason: string; login?: string;
  send?: (input: { cwd: string; recipient: string; body: string }) => boolean;
}): { sent: boolean; recipient: string } {
  const recipient = conflictOwnerSeat(input.login);
  const body = `[LAND-CONFLICT-AUTOMERGE-LIVE] PR #${input.pr} head ${input.head.slice(0, 12)} 코드 충돌은 자동 병합하지 않았습니다. 경로: ${input.files.join(' · ')} · 사유: ${input.reason} · 수리 런/주인 확인이 필요합니다.`;
  const sent = input.send
    ? input.send({ cwd: input.cwd, recipient, body })
    // KIT mail-route sender — `--from` = the seat running `pr land` (never a hardcoded seat · #87535 shape); no seat = LAND-GRAPH.
    : defaultSpawnElanousSync(msgPostArgsAsCaller({ to: recipient, kind: 'report', body, fallback: 'LAND-GRAPH', cwd: input.cwd }), {
      executable: 'eln', cwd: input.cwd, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024,
    }).status === 0;
  return { sent, recipient };
}

function pushLiveConflictMerge(input: {
  run: CmdRunner; cwd: string; pr: number; head: string; base: string; url: string;
  integration: ReturnType<typeof integrateTrain>; stateDir?: string;
}): { pushed: boolean; reason: string; branch?: string } {
  const { run, cwd, pr, head, base, url, integration } = input;
  if (!conflictAutomergeEnabled()) return { pushed: false, reason: 'disabled-by-ELANOUS_PR_LAND_CONFLICT_AUTOMERGE' };
  const conflict = integration.conflictPlans?.find((entry) => entry.number === pr);
  const repair = conflict?.repairPlan;
  if (!conflict || repair?.decision !== 'automerge' || !repair.mergedFiles || !isAppendOnlyDocConflict(conflict.files)) {
    return { pushed: false, reason: 'not-an-append-only-document-conflict' };
  }
  if (integration.unmeasured || !integration.commitSha || integration.conflicts.length) return { pushed: false, reason: 'integration-unmeasured-or-conflicted' };

  const view = run('gh', ['pr', 'view', url, '--json', 'headRefOid,headRefName,headRepositoryOwner,headRepository,labels'], { cwd });
  let identity: { headRefOid?: string; headRefName?: string; headRepositoryOwner?: { login?: string }; headRepository?: { name?: string }; labels?: { name?: string }[] } = {};
  try { if (view.ok) identity = JSON.parse(view.out) as typeof identity; } catch { /* unavailable means refuse */ }
  const branch = identity.headRefName;
  const ownerRepo = identity.headRepositoryOwner?.login && identity.headRepository?.name
    ? `${identity.headRepositoryOwner.login}/${identity.headRepository.name}`.toLowerCase() : undefined;
  if (!branch || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-')
    || identity.headRefOid?.toLowerCase() !== head.toLowerCase()) return { pushed: false, reason: 'pinned-pr-identity-unavailable-or-changed' };
  const validBranch = run('git', ['check-ref-format', '--branch', branch], { cwd });
  if (!validBranch.ok) return { pushed: false, reason: 'invalid-pr-head-branch' };
  // SEAT-FOREIGN-PR-PUSH-GUARD (OP #134088): 남의 PR 가지 push 거부 — 가지 접두어·PR 작성
  // 자리(`seat:` 라벨) ↔ 호출 자리(ELANOUS_TRACK) 대조. 주인 위임(`delegates:<호출자리>`)만 허용.
  const ownership = decidePushSeatOwnership({ callingSeat: callingSeatFromEnv(cwd), branch,
    ownerSeat: seatLabelOf(identity.labels), delegatedTo: delegatedSeatsOf(identity.labels) });
  if (ownership.kind === 'refuse') return { pushed: false, reason: `push-owner-guard:${ownership.reason}` };
  const pushRemote = run('git', ['remote', 'get-url', '--push', 'origin'], { cwd });
  const pushUrls = pushRemote.ok ? pushRemote.out.trim().split(/\r?\n/).filter(Boolean) : [];
  if (pushUrls.length !== 1 || !ownerRepo || githubOwnerRepo(pushUrls[0]!) !== ownerRepo) {
    return { pushed: false, reason: 'pr-head-is-not-the-single-configured-push-repository' };
  }
  const pushUrl = pushUrls[0]!;
  const remoteHead = run('git', ['ls-remote', '--heads', pushUrl, `refs/heads/${branch}`], { cwd });
  const remoteSha = remoteHead.ok ? remoteHead.out.trim().split(/\s+/)[0] : undefined;
  if (remoteSha?.toLowerCase() !== head.toLowerCase()) return { pushed: false, reason: 'remote-pr-head-changed-or-unavailable' };

  const commitObject = run('git', ['cat-file', '-p', integration.commitSha], { cwd });
  const parents = commitObject.ok
    ? commitObject.out.split('\n').filter((line) => line.startsWith('parent ')).map((line) => line.slice('parent '.length).trim())
    : [];
  if (parents[0]?.toLowerCase() !== base.toLowerCase() || parents[1]?.toLowerCase() !== head.toLowerCase() || parents.length !== 2) {
    return { pushed: false, reason: 'merge-commit-parent-order-or-pin-mismatch' };
  }
  let claimed = false;
  try { claimed = claimConflictAutomergeAttempt(pr, head, input.stateDir); }
  catch (error) { return { pushed: false, reason: `attempt-claim-unavailable:${String(error)}` }; }
  if (!claimed) return { pushed: false, reason: 'head-already-attempted' };
  const pushed = run('git', ['push', `--force-with-lease=refs/heads/${branch}:${head}`, pushUrl, `${integration.commitSha}:refs/heads/${branch}`], { cwd });
  if (!pushed.ok) return { pushed: false, reason: `push-refused:${pushed.out.trim().slice(0, 240)}` };
  return { pushed: true, reason: repair.reason, branch };
}

export interface PrLandDeps {
  manager?: PrManager;
  /** Confirmed merge cleanup; failures are observed and never undo the merge. */
  onMergedSupersede?: (number: number, cwd: string) => Promise<void>;
  /** Confirmed fragment-only landing; opens a generated-only CONDUCTOR refresh PR. */
  onMergedConductorCellFragments?: (number: number, cwd: string) => Promise<string | undefined>;
  /** 병합 재시도 사이 대기(시험 주입용 · 기본 실제 대기). */
  sleep?: (ms: number) => Promise<void>;
  run?: CmdRunner;
  /** Isolated ledger sink for planned-file open-guard tests. */
  appendHotspotStartForecast?: (row: HotspotStartForecastRow) => void;
  resolveBase?: (run: CmdRunner, cwd: string, explicit?: string) => string | undefined;
  currentBranch?: (cwd: string) => string | undefined;
  readFile?: (path: string) => string;
  /** Per-head live conflict repair claim directory; tests pass an isolated directory. */
  conflictAutomergeStateDir?: string;
  /** Narrow test seam for the conflict-owner mail sent through spawnElanousSync. */
  sendCodeConflictNotice?: (input: { cwd: string; recipient: string; body: string }) => boolean;
  /** 증거 파일 없는 already-ancestor 자동 판정이 리뷰 결과를 찾는 자리(기본 `<TA 상태 디렉터리>/review-results`). */
  reviewResultsDir?: string;
  /** Test seam for persisted drift/gate receipts used by typefix-carry; production reads canonical stores. */
  typefixCarryEvidenceSources?: VerifyOverlapEvidenceInput['typefixCarryEvidenceSources'];
  /** REVIEW-ONE-READER-PR-LAND: resolve the train's review reader for one PR (the `pr land` CLI wires the live
   *  src/land-graph/review-gate-live.ts read — the computation `eln land review-gate` prints) · absent = the review evidence keeps
   *  the verdict / must-fix contract refusal. */
  trainReviewAdmission?: (pr: number) => Promise<TrainReviewAdmission | undefined>;
  /** INFLIGHT-REGISTRY — 착지 뒤 등록부 줄을 찾을 과제 카드 상태(기본 `taskAgentStatePath()` · 등록부는 그 옆). */
  taskStatePath?: string;
  listUnfinishedRuns?: () => FederatedUnfinishedRunLedgerQuery | readonly FederatedUnfinishedRunLedgerEntry[];
  queryRunningRuns?: () => RunningRunsResult;
  listOpenPrs?: () => readonly { number: number; headRefName: string }[] | null;
  out?: { log: (message: string) => void; error: (message: string) => void };
  setExitCode?: (code: number) => void;
  runTypecheckGate?: (out: { log: (message: string) => void; error: (message: string) => void }) => boolean;
  /** Isolated receipt directory; injected typecheck seams opt into receipt reuse only with this path. */
  typecheckReceiptDir?: string;
  driftAutorepair?: { mode?: 'off' | 'shadow' | 'live'; deps?: DriftDeps; attemptsByHead?: number; attemptsByPr?: number; readAttempts?: (pr: number, head: string) => { byHead: number; byPr: number }; recordAttempt?: (pr: number, head: string) => void; launch?: (goal: string, boundaryFiles: readonly string[]) => void; escalate?: (mail: string) => void };
  /** Post-landing export drift radar; test seam keeps remote checks and owner mail out of unit tests. */
  driftRadar?: (input: { cwd: string; mergeCommit: string }) => { scanned: number; warned: number; skipped: number };
  runIsolationGate?: (out: { log: (message: string) => void; error: (message: string) => void }) => boolean;
  runMockModuleRestoreGate?: (out: { log: (message: string) => void; error: (message: string) => void }) => boolean;
  runModelHardcodeGate?: (out: { log: (message: string) => void; error: (message: string) => void }) => boolean;
  runDaemonPortGate?: (out: { log: (message: string) => void; error: (message: string) => void }) => boolean;
  /** 공개 유출 래칫(경고 전용) — 반환 0 동일 · 1 늘었다 · 2 못 쟀다 · 3 줄었다. */
  runPublicLeakGate?: (changedFiles: readonly string[], out: { log: (message: string) => void; error: (message: string) => void }) => number;
  /** Test seam — the post-transform export leak check on changed files. */
  runExportLeakCheck?: (changedFiles: readonly string[], cwd: string) => ExportLeakCheck;
  /** Test seam — local 1-minute and 5-minute load around a heavy remote gate. Default `os.loadavg`. */
  loadavg?: () => readonly [number, number, number];
  /** Test seam — host identity for HQ-local-heavy-gate placement coverage. */
  hostName?: () => string;
  /** Test seam — included files must not import a module the public export excludes. */
  runExportImportCheck?: (changedFiles: readonly string[], cwd: string) => ExportImportCheck | Promise<ExportImportCheck>;
  /** 공개 문서의 `elanous …` 호출 ↔ 실제 `--help` 대조(경고 전용) — 바뀐 공개 문서 경로를 받아 어긋남 목록을 돌려준다. */
  runDocsCliCheck?: (docFiles: readonly string[]) => DocsCliFinding[];
  /** 변경 시험 파일 간 간섭 검사 심(시험 주입용). */
  runTestInterferenceGate?: (out: { log: (message: string) => void; error: (message: string) => void }, changedFiles: readonly string[]) => Promise<number>;
  /** 전역 검사 게이트 심(시험 주입용) — 바뀐 파일 꼴로 끌려온 전역 시험(scripts/land-global-checks.ts)을 돌린다. */
  runLandGlobalChecks?: (out: { log: (message: string) => void; error: (message: string) => void }, changedFiles: readonly string[]) => boolean;
  /** 안드로이드 단위 시험 게이트 심(시험 주입용). */
  runAndroidGate?: (out: { log: (message: string) => void; error: (message: string) => void }, changedFiles: readonly string[]) => boolean;
  /** iOS 시험 게이트 심(시험 주입용). */
  runIosGate?: (out: { log: (message: string) => void; error: (message: string) => void }, changedFiles: readonly string[]) => boolean;
  runPwaGate?: (out: { log: (message: string) => void; error: (message: string) => void }, changedFiles: readonly string[]) => boolean;
  runHeavyRemote?: (input: HeavyRemoteInput) => HeavyRemoteResult;
  /** Remote Git transport seam; production uses the SSH worker and verifies its receipts on HQ. */
  runRemoteGit?: (input: PrLandRemoteGitInput) => PrLandRemoteGitResult;
  runLandingPodShadow?: (input: LandingPodShadowInput) => Promise<LandingPodShadowVerdict>;
  isInteractive?: () => boolean;
  /** Clock for the recent-landings window (test seam · default Date.now). */
  now?: () => number;
  requestConfirmation?: (opts: ConfirmOpts) => Promise<ConfirmResult>;
  overlapConfirmChannels?: ConfirmChannel[];
  overlapConfirmTimeoutMs?: number;
  decideOverlapLanding?: () => OverlapLandingDecision | Promise<OverlapLandingDecision>;
  /** Operational freeze authority (isolated in tests). */
  prodFreezeRoot?: string;
}

export const OVERLAP_DECISION_PROMPT = '겹친 파일이 있습니다. 이번 착지를 그대로 병합할까요?';

export type OverlapLandingDecisionOutcome = 'user-merge' | 'user-hold' | 'unavailable';

export interface OverlapLandingDecision {
  outcome: OverlapLandingDecisionOutcome;
  channel: ConfirmResult['channel'];
  interactive: boolean;
}

function defaultIsInteractive(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

export function createOverlapConfirmChannel(io: {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
} = {}): ConfirmChannel {
  let rl: ReturnType<typeof createInterface> | undefined;
  let settle: ((answer: boolean | null) => void) | undefined;
  let settled = false;

  const finish = (answer: boolean | null): void => {
    const current = rl;
    rl = undefined;
    if (settled) {
      current?.close();
      return;
    }
    settled = true;
    const resolvePending = settle;
    settle = undefined;
    current?.close();
    resolvePending?.(answer);
  };

  return createTerminalConfirmChannel({
    show(req) {
      const yes = req.yesLabel ?? 'Yes';
      const no = req.noLabel ?? 'No';
      (io.output ?? process.stdout).write(`${req.prompt} [${yes} / ${no}]\n`);
    },
    clear() {
      finish(null);
    },
    awaitAnswer() {
      return new Promise((resolve) => {
        if (settled) {
          resolve(null);
          return;
        }
        settle = resolve;
        rl = createInterface({
          input: io.input ?? process.stdin,
          output: io.output ?? process.stdout,
        });
        if (settled) {
          finish(null);
          return;
        }
        rl.question('> ', (answer) => {
          const text = answer.trim().toLowerCase();
          if (text === 'n' || text === 'no' || text === 'hold' || text === '쌓아 두기') {
            finish(false);
            return;
          }
          finish(true);
        });
      });
    },
  });
}

/** Map a HITL confirm result to an overlap landing choice. all-failed/timeout stay unavailable even when the fallback answer is true. */
export function overlapDecisionFromConfirm(result: ConfirmResult): Pick<OverlapLandingDecision, 'outcome' | 'channel'> {
  if (result.channel === 'all-failed' || result.channel === 'timeout') {
    return { outcome: 'unavailable', channel: result.channel };
  }
  return { outcome: result.answer ? 'user-merge' : 'user-hold', channel: result.channel };
}

export async function decideOverlapLanding(input: {
  isInteractive?: () => boolean;
  requestConfirmation?: (opts: ConfirmOpts) => Promise<ConfirmResult>;
  channels?: ConfirmChannel[];
  timeoutMs?: number;
} = {}): Promise<OverlapLandingDecision> {
  const interactive = (input.isInteractive ?? defaultIsInteractive)();
  const confirm = input.requestConfirmation ?? requestConfirmation;
  const channels = interactive ? (input.channels ?? [createOverlapConfirmChannel()]) : [];
  const result = await confirm({
    prompt: OVERLAP_DECISION_PROMPT,
    yesLabel: '그대로 병합',
    noLabel: '쌓아 두기',
    channels,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  });
  return { ...overlapDecisionFromConfirm(result), interactive };
}

const liveOut = { log: (message: string) => console.log(message), error: (message: string) => console.error(message) };

export function shouldRefusePrLandLocalHeavySteps(env: NodeJS.ProcessEnv, host: string, cwd: string, heavyRemote: boolean): boolean {
  return !heavyRemote && forbidFullTypecheckOnLocal(env, host, cwd) && isHeadquartersTypecheckShell(host, cwd);
}

type PrLandRemoteTypecheckResult = { status: number | null; stdout: string; stderr: string };
export type PrLandRemoteTypecheckRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; encoding: 'utf8'; maxBuffer: number },
) => PrLandRemoteTypecheckResult;

function canonicalCheckoutPath(cwd: string): string {
  const absolute = resolve(cwd);
  try { return realpathSync(absolute); } catch { return absolute; }
}

export function runPrLandTypecheckGate(
  out: { log: (message: string) => void; error: (message: string) => void },
  cwd: string,
  options: { env?: NodeJS.ProcessEnv; host?: string; baseRef?: string; runRemote?: PrLandRemoteTypecheckRunner } = {},
): boolean {
  const targetCwd = canonicalCheckoutPath(cwd);
  const env = options.env ?? process.env;
  const host = options.host ?? hostname();
  const dispatch = typecheckDispatchFlags({ local: false, rest: [] }, env, host, targetCwd);
  if (dispatch.error) {
    out.error(`[typecheck] ${dispatch.error}`);
    return false;
  }
  if (dispatch.remote !== undefined) {
    const remoteHost = dispatch.remote === true ? undefined : dispatch.remote;
    const script = resolve(targetCwd, 'scripts/ci-typecheck-changed.ts');
    const args = [script, '--remote', ...(remoteHost ? [remoteHost] : [])];
    const runRemote = options.runRemote ?? ((command, argv, runOptions) => {
      const result = spawnSync(command, argv, runOptions);
      return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    });
    const result = runRemote(process.execPath, args, {
      cwd: targetCwd, env: { ...env, ...(options.baseRef ? { TSC_BASE_REF: options.baseRef } : {}) }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    });
    for (const line of result.stdout.split(/\r?\n/u).filter(Boolean)) out.log(line);
    for (const line of result.stderr.split(/\r?\n/u).filter(Boolean)) out.error(line);
    if (result.status === 0) return true;
    if (result.status === null) out.error('[typecheck] ci-typecheck-changed 원격 디스패치가 종료 코드를 남기지 않았다.');
    return false;
  }

  let failed = false;
  const exit = ((code: number): never => {
    failed = code !== 0;
    throw new Error(`ci-typecheck-changed exited ${code}`);
  });
  try {
    runChangedTypecheckGate({ log: out.log, warn: out.error, error: out.error, exit, cwd: targetCwd, baseRef: options.baseRef,
      forbidFullLocal: forbidFullTypecheckOnLocal(env, host, targetCwd), allowMissingCheckoutDependencies: true });
  } catch (error) {
    if (!failed) throw error;
  }
  return !failed;
}

interface PrLandTypecheckReceipt {
  schema: 1;
  pr: number;
  head: string;
  base: string;
  inputHash: string;
  verdict: 'passed';
  savedAt: string;
}

export interface PrLandTypecheckReceiptInput {
  pr: number;
  head: string;
  base: string;
  cwd: string;
  changedPaths: readonly string[];
  host: string;
  env?: NodeJS.ProcessEnv;
  receiptDir?: string;
}

/** Filesystem metadata makes a changed or removed installed dependency invalidate a cached pass. */
function installedTypeDependencyHash(cwd: string): string | undefined {
  const roots = ['node_modules', ...(existsSync(join(cwd, 'apps', 'pwa')) ? ['apps/pwa/node_modules'] : [])];
  const hash = createHash('sha256');
  const visitedTargets = new Set<string>();
  const walk = (relativePath: string): void => {
    const path = join(cwd, relativePath);
    const entry = lstatSync(path, { bigint: true });
    hash.update(`${relativePath}\0${entry.mode}\0${entry.size}\0${entry.mtimeNs}\0${entry.ctimeNs}\0`);
    if (entry.isSymbolicLink()) {
      const target = realpathSync(path);
      const targetPath = relative(cwd, target);
      if (!targetPath || targetPath === '..' || targetPath.startsWith(`..${sep}`) || isAbsolute(targetPath))
        throw new Error('external installed dependency cannot be reused');
      hash.update(`link:${readlinkSync(path)}\0target:${targetPath}\0`);
      if (!roots.some(root => targetPath === root || targetPath.startsWith(`${root}${sep}`))
        && !visitedTargets.has(target)) {
        visitedTargets.add(target);
        walk(targetPath);
      }
    }
    if (entry.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(relativePath, name));
  };
  try { for (const root of roots) walk(root); return hash.digest('hex'); }
  catch { return undefined; }
}

/** Reuse only an exact PR/head/base pass of the combined changed-tsc, TSC and ratchet gate. */
export function runPrLandTypecheckWithReceipt(input: PrLandTypecheckReceiptInput, gate: () => boolean): { ok: boolean; source: 'receipt' | 'gate' } {
  const sha = /^[a-f0-9]{40}$/i;
  if (!Number.isSafeInteger(input.pr) || input.pr <= 0 || !sha.test(input.head) || !sha.test(input.base))
    return { ok: gate(), source: 'gate' };
  const dir = input.receiptDir ?? join(getElanousConfigDir(), 'pr-land-typecheck-receipts');
  const path = join(dir, `${input.pr}.json`);
  let inputHash: string | undefined;
  try {
    const env = input.env ?? process.env;
    const installed = installedTypeDependencyHash(input.cwd);
    if (!installed) throw new Error('installed type dependencies unavailable');
    const dispatch = typecheckDispatchFlags({ local: false, rest: [] }, env, input.host, canonicalCheckoutPath(input.cwd));
    if (dispatch.error) throw new Error(dispatch.error);
    inputHash = createHash('sha256').update(JSON.stringify({
      head: input.head.toLowerCase(), base: input.base.toLowerCase(),
      checkout: canonicalCheckoutPath(input.cwd), paths: [...new Set(input.changedPaths)].sort(),
      bun: Bun.version, lock: gateLockfileHash(input.cwd), installed,
      environment: gateEnvFingerprint(env), host: input.host, remote: dispatch.remote ?? null,
      options: Object.fromEntries(['CI', 'ELANOUS_TSC_AFFECTED_ROOTS', 'TSC_GATE_ROOTS', 'TSC_HEAP_MB',
        'NODE_OPTIONS', 'ELANOUS_TYPECHECK_REMOTE'].map(key => [key, env[key] ?? null])),
    })).digest('hex');
    const saved: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const receipt = saved as Partial<PrLandTypecheckReceipt>;
      if (receipt.schema === 1 && receipt.pr === input.pr && receipt.head?.toLowerCase() === input.head.toLowerCase()
        && receipt.base?.toLowerCase() === input.base.toLowerCase() && receipt.inputHash === inputHash
        && receipt.verdict === 'passed' && typeof receipt.savedAt === 'string') return { ok: true, source: 'receipt' };
    }
  } catch { /* Missing or unreadable evidence runs the gate. */ }
  const ok = gate();
  if (ok && inputHash) {
    const receipt: PrLandTypecheckReceipt = { schema: 1, pr: input.pr, head: input.head.toLowerCase(),
      base: input.base.toLowerCase(), inputHash, verdict: 'passed', savedAt: new Date().toISOString() };
    const temp = join(dir, `.${input.pr}.${process.pid}.${randomUUID()}.tmp`);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(temp, `${JSON.stringify(receipt)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temp, path);
    } catch { rmSync(temp, { force: true }); /* Receipt persistence cannot change the gate verdict. */ }
  }
  return { ok, source: 'gate' };
}

// ⛔⭐⭐ `args: []` 가 «필수»다 — 기본값이 `process.argv.slice(2)` 라, 그냥 부르면
//   이 게이트가 ***`elanous pr land` 의 인자를 자기 인자로 읽는다***.
//   🚨 그 자리에 `--update` 가 있으면 게이트가 «막는 대신 baseline 을 다시 쓴다»
//      (= 위반을 정당한 잔류로 삼키고 조용히 통과). 그래서 인자를 «끊어» 넘긴다.
// ⭐ 몽키패치가 «없다» — 이 스크립트는 형제(ci-typecheck-changed)와 같은 관례로
//   `runIsolationHardcodeGate(io): number` 를 이미 export 하고 있고, process.exit 는
//   `import.meta.main` 뒤에만 있다. 그래서 여기선 «반환값»만 읽으면 된다.
// ⛔⭐⭐⭐ 「막는다」와 「못 쟀다」를 «같은 값으로 접지 않는다» (🅢 132차 지적 · 2026-08-26).
//   ⓐ 위반을 «찾았다»            → 막는다(return false). 그게 이 게이트의 일이다
//   ⓑ 게이트 «자신»이 못 돌았다   → ***막지 않는다***. 대신 「못 쟀다」를 «이름으로» 낸다
//   🚨 왜 ⓑ 가 fail-open 인가 — 이 게이트는 세 창이 «다 쓰는» 착지 경로에 붙는다.
//      fail-closed 면 게이트가 깨지는 순간 전 트랙의 착지가 멈추고, 그 멈춤이
//      ***「내 변경이 나쁘다」로 «보인다»*** — 원인이 게이트인 줄 아무도 모른다.
//   ⛔ 그리고 침묵으로 통과시키지 «않는다». 조용한 fail-open 은 「검사했다」로 읽히고,
//      그러면 이 게이트는 «있어도 없는» 것이 된다.
/**
 * 격리 하드코딩 게이트를 «착지하는 트리»에서 돌린다.
 * 🩸 2026-09-25: 종전엔 `cwd` 없이 불러 게이트가 «자기 스크립트가 있는 트리»(= `bun <pilot>/bin/elanous.mjs pr land` 면 pilot)를
 *   검사했다 — 워크트리에서 착지하는 PR 은 «PR 이 아니라 pilot» 이 판정됐다. #20413 의 새 하드코딩이 통과했고,
 *   그 뒤 pilot 이 그것을 받자 «고치는» PR(#20417)까지 막혔다.
 */
export function runPrLandIsolationGate(
  out: { log: (message: string) => void; error: (message: string) => void },
  cwd: string = process.cwd(),
  gate: typeof runIsolationHardcodeGate = runIsolationHardcodeGate,
  /** PR-LAND-ISOLATION-GATE-WHOLE-TREE — this landing's files: a drift in a file the landing does not touch is not its
   *  own and must not block it. Unknown or empty = the whole tree (never a silent skip). */
  changedFiles?: readonly string[],
): boolean {
  const top = runGitCommand(cwd, ['rev-parse', '--show-toplevel'], { encoding: 'utf-8' });
  const root = top.status === 0 && String(top.stdout ?? '').trim() ? String(top.stdout).trim() : cwd;
  const args = changedFiles && changedFiles.length > 0 ? ['--changed-files', ...changedFiles] : [];
  return gate({ args, cwd: root, log: out.log, error: out.error }) === 0;
}

/** PR-LAND-ISOLATION-GATE-WHOLE-TREE — split refusal text by actual scan scope so whole-tree
 *  baseline debt is never falsely reported as "changed files introduce". */
export function prLandIsolationGateFailureMessage(changedFiles?: readonly string[]): string {
  if (changedFiles && changedFiles.length > 0) {
    return '✗ isolation-gate: scripts/ci-isolation-hardcode-gate.ts blocked pr land because changed files introduce new homedir+.elanous hardcoding.';
  }
  return '✗ isolation-gate: scripts/ci-isolation-hardcode-gate.ts blocked pr land because whole-tree scan found baseline debt exceeding scripts/isolation-hardcode-baseline.txt (changed files unavailable or empty).';
}

/** ⭐ 2026-09-24 — 공개 유출 래칫은 «경고만» 낸다(착지를 막지 않는다 · 막는 것은 공개 결정 뒤 · 채널 합의).
 *  계기: 기준선 뒤 3시간 만에 🅢 착지분에서 유출 증가 다섯을 이 게이트가 잡았다 — 착지 순간에 보여야 그 자리에서 고친다. */
function runPrLandPublicLeakGate(changedFiles: readonly string[], out: { log: (message: string) => void; error: (message: string) => void }, cwd: string, baselineRef: string): number {
  const top = runGitCommand(cwd, ['rev-parse', '--show-toplevel'], { encoding: 'utf-8' });
  if (top.status !== 0 || !String(top.stdout ?? '').trim()) return 2;
  return runPublicLeakGate({ args: ['--changed-files', ...changedFiles], root: String(top.stdout).trim(), baselineRef, log: out.log, error: out.log });
}

/** The prepare check on this landing's changed files — scripts/ci-public-export-leak-gate.ts. */
export function runPrLandExportLeakCheck(changedFiles: readonly string[], cwd: string): ExportLeakCheck {
  const top = runGitCommand(cwd, ['rev-parse', '--show-toplevel'], { encoding: 'utf-8' });
  return exportLeakCheck(changedFiles, top.status === 0 && String(top.stdout ?? '').trim() ? String(top.stdout).trim() : cwd);
}

/** Included files importing an excluded module — scripts/ci-public-export-import-gate.ts. cwd is the tree being landed. */
export function runPrLandExportImportCheck(changedFiles: readonly string[], cwd: string): Promise<ExportImportCheck> {
  const top = runGitCommand(cwd, ['rev-parse', '--show-toplevel'], { encoding: 'utf-8' });
  return exportImportCheck(changedFiles, top.status === 0 && String(top.stdout ?? '').trim() ? String(top.stdout).trim() : cwd);
}

/** Blocks the landing when a changed public file imports a module the public export excludes. */
export async function exportImportBlock(
  changedFiles: readonly string[] | undefined,
  check: () => ExportImportCheck | Promise<ExportImportCheck>,
  out: { log: (message: string) => void; error: (message: string) => void },
): Promise<boolean> {
  if (!changedFiles || changedFiles.length === 0) return true;
  let result: ExportImportCheck;
  try { result = await check(); } catch { result = { measured: false, hits: [], unseen: 0, detail: '검사 실행 실패' }; }
  const blocked = !result.measured || result.hits.length > 0;
  record('public-export-import', !blocked, { measured: result.measured, hits: result.hits.length, unseen: result.unseen });
  debug.log('pr.land', 'import-gate', { blocked, hits: result.hits.map(({ file, target }) => ({ file, target })), measured: result.measured, unseen: result.unseen });
  if (!result.measured) {
    out.error(`✗ public-export-import: 못 쟀다 — 막는다(${result.detail ?? '?'})`);
    return false;
  }
  if (result.unseen > 0) out.log(`⚠ public-export-import: 비리터럴 지정자 ${result.unseen}곳은 못 봄`);
  if (result.hits.length === 0) {
    out.log('✓ public-export-import: 바뀐 공개 파일이 공개 내보내기에서 제외된 모듈을 import 하지 않는다.');
    return true;
  }
  out.error(`✗ public-export-import: 공개 파일이 공개 내보내기에서 제외된 모듈을 import 한다 (${result.hits.length}곳) — 공개본 빌드가 여기서 깨진다:`);
  for (const hit of result.hits.slice(0, 20)) out.error(`   ${hit.file}:${hit.line} → ${hit.target}`);
  if (result.hits.length > 20) out.error(`   … 외 ${result.hits.length - 20}곳`);
  return false;
}

/** Blocks changed public files that leak or cannot be measured. */
/**
 * MARKER-GUARD — a changed file that still holds merge-conflict markers is refused before landing.
 * A file counts only when it has both a `<<<<<<< ` and a `>>>>>>> ` line (`=======` alone is a Markdown underline).
 * 10-06 02:4x: a hand landing put three marker lines into release/next.md on main (hotfix #24333).
 */
export function conflictMarkerFiles(changedFiles: readonly string[] | undefined, cwd: string, read: (path: string) => string | undefined = (path) => {
  // No size cutoff: a large file with markers must still be refused (ACP must-fix). A deleted file reads as undefined.
  try { const full = resolve(cwd, path); return existsSync(full) && statSync(full).isFile() ? readFileSync(full, 'utf8') : undefined; }
  catch { return undefined; }
}): string[] {
  return (changedFiles ?? []).filter((path) => {
    const text = read(path);
    return text !== undefined && /^<{7} /m.test(text) && /^>{7} /m.test(text);
  });
}

export function conflictMarkerBlock(changedFiles: readonly string[] | undefined, cwd: string,
  out: { log: (message: string) => void; error: (message: string) => void }, read?: (path: string) => string | undefined): boolean {
  const hits = read ? conflictMarkerFiles(changedFiles, cwd, read) : conflictMarkerFiles(changedFiles, cwd);
  if (hits.length) {
    debug.log('pr.land', 'conflict-markers-blocked', { files: hits });
    out.error(`✗ conflict-markers: 충돌 표시(<<<<<<< · >>>>>>>)가 남은 파일 ${hits.length}개 — ${hits.join(', ')} · 표시를 풀고 다시 착지하라`);
    return false;
  }
  return true;
}

export function exportLeakBlock(
  changedFiles: readonly string[] | undefined,
  check: () => ExportLeakCheck,
  allow: boolean,
  out: { log: (message: string) => void; error: (message: string) => void },
  cwd: string = process.cwd(),
  onRefusal?: (message: string) => void,
): boolean {
  if (!changedFiles || changedFiles.length === 0) return true;
  let result: ExportLeakCheck;
  try { result = check(); } catch { result = { measured: false, hits: [], detail: '검사 실행 실패' }; }
  let publicFiles: string[] = [];
  if (!result.measured) {
    try { publicFiles = publicExportChangedFiles(changedFiles, cwd); }
    catch { publicFiles = [...changedFiles]; } // A missing/invalid manifest cannot prove these files are private.
  }
  const applicable = result.hits.filter((hit) => hit.marker !== 'skill-boundary' || changedFiles.includes(hit.file));
  const missingReason: ExportLeakCheck['hits'][number][] = [];
  const blockedHits: ExportLeakCheck['hits'][number][] = [];
  let allowed = 0;
  for (const hit of applicable) {
    let lines: string[];
    try { lines = readFileSync(join(cwd, hit.file), 'utf8').split(/\r?\n/); }
    catch { blockedHits.push(hit); continue; }
    const notes = [lines[hit.line - 1], lines[hit.line - 2]].filter((line): line is string => line !== undefined)
      .map((line) => /(?:\/\/|\/\*|\*|#|<!--)\s*public-export-allow:\s*(.*)/u.exec(line));
    if (notes.some((note) => note?.[1]?.replace(/(?:\*\/|-->)\s*$/u, '').trim())) { allowed++; continue; }
    blockedHits.push(hit);
    if (notes.some(Boolean)) missingReason.push(hit);
  }
  const blocked = (!result.measured && publicFiles.length > 0) || (blockedHits.length > 0 && !allow);
  record('public-export-leak', !blocked, { measured: result.measured, hits: applicable.length, allowed });
  debug.log('pr.land', 'leak-gate', { blocked, hits: applicable.map(({ file, marker }) => ({ file, marker })), measured: result.measured, allowed });
  if (!result.measured) {
    const write = blocked ? out.error : out.log;
    write(`${blocked ? '✗' : '⚠'} public-export-leak: 못 쟀다${blocked ? ' — 막는다' : ' — 공개 대상 변경 없음'}(${result.detail ?? '?'}) · 확인: bun scripts/public-export.ts --leak-check --json --all --files <파일…>`);
    return !blocked;
  }
  if (blockedHits.length === 0) { out.log('✓ public-export-leak: 바뀐 파일이 공개본에 사적 흔적을 싣지 않는다(prepare 와 같은 변환 뒤).'); return true; }
  const write = allow ? out.log : out.error;
  const refusal = `${allow ? '⚠' : '✗'} public-export-leak: 바뀐 파일 ${blockedHits.length}곳이 공개본에 사적 흔적을 싣는다 — 다음 release prepare 가 여기서 실패한다:`;
  write(refusal);
  if (!allow) onRefusal?.(refusal);
  for (const hit of blockedHits.slice(0, 20)) write(`   ${hit.file}:${hit.line} · ${hit.marker}${missingReason.includes(hit) ? ' · 사유 없음' : ''}`);
  if (blockedHits.length > 20) write(`   … 외 ${blockedHits.length - 20}곳`);
  write('   확인: bun scripts/public-export.ts --leak-check --all --files <파일…>');
  if (allow) { out.log('   --allow-public-leak 로 넘긴다(이유는 --land-reason).'); return true; }
  out.error('   고치거나, 공개본과 무관한 것이 확실하면 --allow-public-leak --land-reason "<이유>" 로 넘긴다.');
  return false;
}

export function publicLeakWarning(
  changedFiles: readonly string[] | undefined,
  gate: (changedFiles: readonly string[], out: { log: (message: string) => void; error: (message: string) => void }) => number,
  out: { log: (message: string) => void; error: (message: string) => void },
): void {
  if (!changedFiles || changedFiles.length === 0) return;
  const captured: string[] = [];
  const sink = { log: (m: string) => captured.push(m), error: (m: string) => captured.push(m) };
  let rc: number;
  try { rc = gate(changedFiles, sink); } catch (error) {
    out.log(`⚠ public-leak-gate(경고 전용): 못 쟀다 — ${error instanceof Error ? error.message : String(error)}`);
    record('public-leak-gate', true, { warnOnly: true, measured: false });
    return;
  }
  record('public-leak-gate', true, { warnOnly: true, measured: rc !== 2, grew: rc === 1, shrank: rc === 3 });
  if (rc === 0) { out.log('✓ public-leak-gate(경고 전용): 공개 유출이 늘지 않았다.'); return; }
  if (rc === 3) {
    for (const line of captured.filter((l) => /→/.test(l))) out.log(`✓ public-leak-gate(경고 전용): 공개 유출이 줄었다 · 기준선 --update 권장 — ${line.trim()}`);
    return;
  }
  if (rc === 1) {
    out.log('⚠ public-leak-gate(경고 전용 · 착지는 막지 않는다): 공개 유출이 늘었다 —');
    for (const line of captured.filter((l) => /→/.test(l))) out.log(`   ${line.trim()}`);
    out.log('   확인: bun scripts/public-export.ts --leak-check --path <파일> --all');
    return;
  }
  out.log('⚠ public-leak-gate(경고 전용): 못 쟀다(기준선 없음 등).');
}

/** 공개 문서(`release/public/내부 문서 `**`` ⊕ `README.md`) 중 이번 착지가 바꾼 것만 — 지워진 파일은 뺀다. */
export function publicDocPaths(changedFiles: readonly string[] | undefined, exists: (path: string) => boolean): string[] {
  return [...new Set(changedFiles ?? [])].filter((f) => (f === 'README.md' || /^release\/public\/docs\/.+\.md$/.test(f)) && exists(f));
}

/** ⭐ 2026-09-26 — 공개 문서의 `elanous …` 호출이 실제 CLI(`--help`)에 있나를 «경고만» 낸다(착지는 막지 않는다).
 *  계기: 09-25 README·install.md 가 거짓이 된 원인이 전부 «CLI 가 바뀌었는데 문서가 모름»이었다(RFC 공개 매뉴얼 M3).
 *  ⛔ 범위는 «바뀐 공개 문서»뿐 — 전 문서 대조는 38초라 착지마다 돌리지 않는다(문서 배포 때 `bun scripts/docs-cli-check.ts` 전수). */
export function docsCliWarning(
  docFiles: readonly string[],
  check: (docFiles: readonly string[]) => DocsCliFinding[],
  out: { log: (message: string) => void },
): void {
  if (docFiles.length === 0) return;
  let findings: DocsCliFinding[];
  try { findings = check(docFiles); } catch (error) {
    out.log(`⚠ docs-cli-check(경고 전용): 못 쟀다 — ${error instanceof Error ? error.message : String(error)}`);
    record('docs-cli-check', true, { warnOnly: true, measured: false, files: docFiles.length });
    return;
  }
  const mismatches = findings.filter((f) => f.kind !== 'unmeasured');
  const unmeasured = findings.length - mismatches.length;
  record('docs-cli-check', true, { warnOnly: true, measured: true, files: docFiles.length, mismatches: mismatches.length, unmeasured });
  if (findings.length === 0) { out.log(`✓ docs-cli-check(경고 전용): 바뀐 공개 문서 ${docFiles.length}개의 elanous 호출이 실제 CLI 와 맞는다.`); return; }
  out.log(`⚠ docs-cli-check(경고 전용 · 착지는 막지 않는다): 바뀐 공개 문서 ${docFiles.length}개 — 어긋남 ${mismatches.length} · 못 잰 것 ${unmeasured}`);
  for (const f of findings) out.log(`   ${f.kind}  ${f.ref.file}:${f.ref.line}  ${f.detail}`);
  out.log('   확인: bun scripts/docs-cli-check.ts <파일>');
}

function runPrLandDocsCliCheck(root: string): (docFiles: readonly string[]) => DocsCliFinding[] {
  return (docFiles) => checkCommands(docFiles.flatMap((f) => extractElanousCommands(f, readFileSync(join(root, f), 'utf8'))));
}

export function runPrLandMockModuleRestoreGate(out: { log: (message: string) => void; error: (message: string) => void }, cwd: string = process.cwd()): boolean {
  const top = runGitCommand(cwd, ['rev-parse', '--show-toplevel'], { encoding: 'utf-8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined } as NodeJS.ProcessEnv });
  const root = top.status === 0 && String(top.stdout ?? '').trim() ? String(top.stdout).trim() : cwd;
  return runMockModuleRestoreGate({ args: [], cwd: root, compareRef: 'origin/main', log: out.log, error: out.error }) === 0;
}

// 🚨 안드로이드 축 — `bun test` 우주 «밖»이라 다른 게이트가 원리상 못 본다.
//    ⭐ 두 층으로 나눈다:
//      ⑴ «깨우기»는 변경 파일로 — 안드로이드를 안 만진 PR 은 Gradle 을 «부르지도» 않는다.
//         ⛔ 인자 없이 부르면 문서 한 줄 PR 도 매번 Gradle 을 돌려 착지가 수십 초씩 늦고,
//            그렇게 느린 게이트는 결국 «꺼진다» — 있어도 없는 게이트가 된다.
//      ⑵ 깨어난 «뒤»에는 변경 범위가 아니라 ***안드로이드 시험 전부***를 돌린다.
//         2026-09-07 실측: 내가 안 만진 파일이 이미 깨져 있었고, 변경 범위만 봤다면 못 봤다.
function runPrLandAndroidGate(
  out: { log: (message: string) => void; error: (message: string) => void },
  changedFiles: readonly string[] = [],
  cwd: string = process.cwd(),
): boolean {
  return runAndroidUnitTestGate({ args: ['--changed-files', ...changedFiles], cwd, log: out.log, error: out.error }) === 0;
}

/** ⛔ 보호는 «호출부»에 둔다 — 주입된 게이트가 던져도 같은 계약이 서야 한다.
 *  runner 안에 두면 DI 경로가 그 보호를 «비껴간다»(첫 판이 그랬고 시험이 잡았다). */
// ⛔⭐ `label` 을 «받는다» — 이 함수는 isolation 하나가 아니라 «여러 게이트»가 쓴다.
//   📏 실측(2026-09-05): mock-module-restore 게이트가 던져도 경고가 「isolation-gate」라고 말했다.
//     `.github/workflows` 가 없어 `pr land` 가 «유일한» 강제점이므로, 여기서 이름을 틀리게 대면
//     읽는 사람이 «멀쩡한 게이트»를 고치러 간다.
async function testInterferenceGateVerdict(
  gate: (out: { log: (message: string) => void; error: (message: string) => void }, changedFiles: readonly string[]) => Promise<number>,
  changedFiles: readonly string[],
  out: { log: (message: string) => void; error: (message: string) => void },
): Promise<{ measured: boolean }> {
  try {
    await gate(out, changedFiles);
    return { measured: true };
  } catch (error) {
    out.error(`⚠ test-interference-gate: 게이트가 «못 쟀다» — ${error instanceof Error ? error.message : String(error)}`);
    out.error('⚠ test-interference-gate: 「간섭 없음」이 아니라 「검사 못 함」이다. 이 착지는 통과시키되 게이트를 고쳐라.');
    return { measured: false };
  }
}

function gateVerdict(
  label: string,
  gate: (out: { log: (message: string) => void; error: (message: string) => void }) => boolean,
  out: { log: (message: string) => void; error: (message: string) => void },
  failClosed = false,
): { ok: boolean; measured: boolean } {
  try {
    return { ok: gate(out), measured: true };
  } catch (error) {
    out.error(`⚠ ${label}: 게이트가 «못 쟀다» — ${error instanceof Error ? error.message : String(error)}`);
    out.error(`⚠ ${label}: 「위반 없음」이 아니라 「검사 못 함」이다. ${failClosed ? '착지를 막는다.' : '이 착지는 통과시키되 게이트를 고쳐라.'}`);
    return { ok: !failClosed, measured: false };
  }
}

function liveCurrentBranch(cwd: string): string | undefined {
  const result = runGitCommand(cwd, ['branch', '--show-current'], { encoding: 'utf-8' });
  const branch = result.status === 0 ? result.stdout.trim() : '';
  return branch || undefined;
}

function record(step: string, ok: boolean, extra: Record<string, unknown> = {}): void {
  debug.log('pr.land', 'step', { step, ok, ...extra });
}

export function nextMdWarning(body: string, changedFiles: readonly string[], out: { log: (message: string) => void }): void {
  const section = body.split(/^## 릴리스 노트[ \t]*\r?$/m).at(-1)!;
  const parsed = parseReleaseNoteSection(body);
  const hasNote = parsed.fragment !== undefined || parsed.problems.length > 0;
  const kind = parsed.fragment?.kind ?? (hasNote
    ? /^[ \t]*- 종류:[ \t]*(feat|fix|security|internal)[ \t]*\r?$/m.exec(section.split(/^#{1,6}[ \t]+/m)[0]!)?.[1]
    : undefined);
  const reason = hasNote
    ? (kind === 'feat' || kind === 'fix' || kind === 'security' ? `release-note:${kind}` : undefined)
    : (changedFiles.some((file) => /^(?:apps\/pwa\/src\/|src\/cli\/|src\/dashboard\/)/.test(file)) ? 'user-facing-path' : undefined);
  const warn = !!reason && !changedFiles.includes('release/next.md');
  record('next-md', true, { warnOnly: true, reason: reason ?? (hasNote ? 'non-user-facing-note' : 'no-user-facing-path') });
  if (warn) out.log('⚠ next-md: 사용자에게 보이는 변경인데 release/next.md 에 줄이 없습니다 — 공개 노트에서 빠집니다. 「- <kind> — <영어 한 문장>. Documentation: … Target: next.」 한 줄을 더하십시오.');
}

type PrRemoteCapability = 'github' | 'local-path' | 'no-remote' | 'other';

function isLocalRemote(raw: string): boolean {
  if (/^(?:\.{1,2}[\\/]|~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(raw)) return true;
  if (!raw.includes('://') && !raw.includes(':') && !/\s/.test(raw) && raw.length > 0) return true;
  try {
    return new URL(raw).protocol === 'file:';
  } catch {
    return false;
  }
}

/** GitHub is recognized only from the parsed URL/SCP host, never from its path. */
function isGitHubRemote(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'ssh:') && url.hostname.toLowerCase() === 'github.com';
  } catch {
    const scp = /^(?:[^@/]+@)?([^/:]+):[^/]+\/.+$/.exec(raw);
    return scp?.[1]?.toLowerCase() === 'github.com';
  }
}

interface RemoteBranchRef {
  remote: string;
  branch: string;
}

function resolveRemoteBranchRef(run: CmdRunner, cwd: string, base: string): RemoteBranchRef {
  const remoteResult = run('git', ['remote'], { cwd });
  const remotes = remoteResult.ok
    ? remoteResult.out.split(/\r?\n/).map((remote) => remote.trim()).filter(Boolean)
    : [];
  const remote = remotes
    .filter((name) => base.startsWith(`${name}/`))
    .sort((left, right) => right.length - left.length)[0];
  if (remote) return { remote, branch: base.slice(remote.length + 1) };
  return { remote: 'origin', branch: base };
}

function remoteBaseTarget(run: CmdRunner, cwd: string, base: string): { remote: string; branch: string; url: string } | undefined {
  const ref = resolveRemoteBranchRef(run, cwd, base);
  // GH-MIRROR-ORIGIN-URL-SAFE: the raw configured URL — a fetch mirror's insteadOf made get-url a local path («local-path»)
  const url = remoteUrlVia((argv) => { const r = run('git', argv, { cwd }); return r.ok ? r.out : null; }, ref.remote);
  return url ? { ...ref, url } : undefined;
}

function remoteCapability(run: CmdRunner, cwd: string, base: string, target = remoteBaseTarget(run, cwd, base)): PrRemoteCapability {
  if (target) {
    if (isLocalRemote(target.url)) return 'local-path';
    return isGitHubRemote(target.url) ? 'github' : 'other';
  }
  const remotes = run('git', ['remote'], { cwd });
  return remotes.ok && remotes.out.trim() === '' ? 'no-remote' : 'other';
}

function baseLine(base: string, capability: PrRemoteCapability): { text: string; ok: boolean } {
  if (capability === 'github') return { text: `✓ base: ${base}`, ok: true };
  const reason = capability === 'local-path'
    ? '로컬 경로 원격'
    : capability === 'no-remote'
      ? '원격 없음'
      : '그 외 원격';
  return { text: `⚠ base: ${base} (PR 생성 불가: ${reason})`, ok: false };
}

export interface PorcelainStatusRecord {
  xy: string;
  path: string;
  originalPath?: string;
}

export function parsePorcelainStatus(output: string): PorcelainStatusRecord[] {
  const records: PorcelainStatusRecord[] = [];
  const fields = output.split('\0');
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field || field.length < 4) continue;
    const xy = field.slice(0, 2);
    const originalPath = xy.includes('R') || xy.includes('C') ? fields[++index] : undefined;
    records.push({ xy, path: field.slice(3), ...(originalPath ? { originalPath } : {}) });
  }
  return records;
}

function stagedPaths(run: CmdRunner, cwd: string): PorcelainStatusRecord[] | null {
  const status = run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd });
  return status.ok ? parsePorcelainStatus(status.out) : null;
}

interface NumstatRecord {
  readonly added: number;
  readonly deleted: number;
  readonly path: string;
}

/** `git diff --numstat` lines: added, deleted, path, tab-separated. Binary rows (`-`) are skipped. */
export function parseNumstat(output: string): NumstatRecord[] {
  const records: NumstatRecord[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const firstTab = line.indexOf('\t');
    const secondTab = firstTab >= 0 ? line.indexOf('\t', firstTab + 1) : -1;
    if (firstTab < 0 || secondTab < 0) continue;
    const added = Number(line.slice(0, firstTab));
    const deleted = Number(line.slice(firstTab + 1, secondTab));
    const path = line.slice(secondTab + 1);
    if (!Number.isFinite(added) || !Number.isFinite(deleted) || !path) continue;
    records.push({ added, deleted, path });
  }
  return records;
}

/**
 * Body phrases a goalless plan document uses to describe itself.
 *
 * 🚨 실측 정정(2026-09-07): 초판 표식은 `'골/grounding 없이 만들어졌다'` 였는데
 *    ***그 문장은 실물에 «0건»이었다*** — 저자가 문서를 안 읽고 문면을 지어냈다.
 *    📏 워크트리의 오염 문서 72개 중 «0 히트». 오탐은 0인데 ***미탐이 100%*** 였다.
 * ⇒ ✅ 실물 문면으로 바꾼다:
 *    "요청된 골은 `write a plan`이지만, … historian 조사 재료가 «제공되지 않았다»"
 *
 * ⛔ 그리고 «둘이 같은 문장 단위 안에서 순서대로» 나와야 참이다 —
 *    한쪽만으로는 그 낱말을 «인용»한 정당한 문서를 문다.
 */
const UNGROUNDED_PLAN_ARTIFACT_MARKERS = ['`write a plan`', '제공되지 않았다'] as const;

/** 문장/문단 단위로 쪼갠다 — 두 표식이 «같은 단위»에 있어야 근거가 된다. */
function planArtifactStructuralUnits(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .flatMap((block) => block.split(/(?<=[.!?。．]|다\.)\s+/))
    .map((unit) => unit.trim())
    .filter((unit) => unit.length > 0);
}

/**
 * Classify from document body only. A PLAN-/RFC-like name is not evidence —
 * callers read the file and pass `{ body }` alone.
 */
export function planArtifactBodyDeclaresCreatedWithoutGoalOrGrounding(input: {
  body: string;
}): boolean {
  const [askMarker, missingMarker] = UNGROUNDED_PLAN_ARTIFACT_MARKERS;
  return planArtifactStructuralUnits(input.body).some((unit) => {
    const askAt = unit.indexOf(askMarker);
    const missingAt = unit.indexOf(missingMarker);
    return askAt >= 0 && missingAt >= 0 && askAt < missingAt;
  });
}

function deletionDominantFiles(run: CmdRunner, cwd: string): NumstatRecord[] | null {
  // HEAD, not the index: `git checkout <ref> -- <file>` writes both index and worktree,
  // which is the 2026-08-24 revert that landing would commit via `git add -A`.
  const diff = run('git', ['diff', '--numstat', 'HEAD'], { cwd });
  if (!diff.ok) return null;
  return parseNumstat(diff.out).filter(({ added, deleted }) => deleted > added);
}

function repoRelativePath(cwd: string, path: string): string | null {
  const normalized = relative(resolve(cwd), resolve(cwd, path)).replaceAll('\\', '/');
  return normalized && !normalized.startsWith('../') && normalized !== '..' ? normalized : null;
}

function activeRunFileConflicts(cwd: string, staged: readonly string[], runs: readonly FederatedUnfinishedRunLedgerEntry[]): Array<{ path: string; runIds: string[] }> {
  const stagedSet = new Set(staged.map((path) => repoRelativePath(cwd, path)).filter((path): path is string => path !== null));
  const conflicts = new Map<string, Set<string>>();
  for (const run of runs) {
    const runPaths = [...run.plannedPaths, ...(run.goalDocumentPath ? [run.goalDocumentPath] : [])];
    for (const path of runPaths) {
      const normalized = repoRelativePath(cwd, path);
      if (!normalized || !stagedSet.has(normalized)) continue;
      const runIds = conflicts.get(normalized) ?? new Set<string>();
      runIds.add(run.runId);
      conflicts.set(normalized, runIds);
    }
  }
  return [...conflicts.entries()].map(([path, runIds]) => ({ path, runIds: [...runIds].sort() })).sort((left, right) => left.path.localeCompare(right.path));
}

function unfinishedRunLookupFailures(query: FederatedUnfinishedRunLedgerQuery): Record<string, number> {
  return {
    unreadableLedgerDirectoryCount: query.unreadableLedgerDirectoryCount,
    missingLedgerDirectoryCount: query.missingLedgerDirectoryCount,
    unreadableLedgerDirectoryAccessCount: query.unreadableLedgerDirectoryAccessCount,
    indeterminateLedgerDirectoryCount: query.indeterminateLedgerDirectoryCount,
    unreadableLedgerCount: query.unreadableLedgerCount,
  };
}

function hasUnfinishedRunLookupFailures(query: FederatedUnfinishedRunLedgerQuery): boolean {
  return query.unreadableLedgerDirectoryAccessCount > 0
    || query.indeterminateLedgerDirectoryCount > 0
    || query.unreadableLedgerCount > 0;
}

function isFederatedUnfinishedRunLedgerQuery(value: FederatedUnfinishedRunLedgerQuery | readonly FederatedUnfinishedRunLedgerEntry[]): value is FederatedUnfinishedRunLedgerQuery {
  return !Array.isArray(value);
}

function unfinishedRunQuery(value: FederatedUnfinishedRunLedgerQuery | readonly FederatedUnfinishedRunLedgerEntry[]): FederatedUnfinishedRunLedgerQuery {
  if (isFederatedUnfinishedRunLedgerQuery(value)) return value;
  return {
    entries: value,
    ledgerDirectories: [],
    goalsDirectory: '',
    unreadableLedgerCount: 0,
    unreadableLedgerDirectoryCount: 0,
    missingLedgerDirectoryCount: 0,
    unreadableLedgerDirectoryAccessCount: 0,
    indeterminateLedgerDirectoryCount: 0,
    reconciledTerminatedElsewhereCount: 0,
    scope: 'self-implement-run-ledger-federated',
    note: 'Injected test seam without a federated lookup result.',
  };
}

function runningRunObservation(result: RunningRunsResult, unfinishedRunCount: number): Record<string, unknown> {
  const statusByRunId = new Map(result.entries.map((entry) => [entry.runId, entry]));
  const runningRunCount = result.countedStatuses.reduce((count, status) => count + result.counts[status], 0);
  return {
    unfinishedRunCount,
    runningRunCount,
    runningRunTotal: result.total,
    countedStatuses: result.countedStatuses,
    runningRunCounts: result.counts,
    runningRunUnreadableLedgerCount: result.ledger.unreadableLedgerCount,
    runningRunUnreadableLedgerDirectoryCount: result.ledger.unreadableLedgerDirectoryCount,
    runningRunMissingLedgerDirectoryCount: result.ledger.missingLedgerDirectoryCount,
    runningRunUnreadableLedgerDirectoryAccessCount: result.ledger.unreadableLedgerDirectoryAccessCount,
    runningRunIndeterminateLedgerDirectoryCount: result.ledger.indeterminateLedgerDirectoryCount,
    runningRunUnreadablePtyRoots: result.pty.unreadable,
    runningRunObservationIncomplete: result.ledger.unreadableLedgerCount > 0
      || result.ledger.unreadableLedgerDirectoryAccessCount > 0
      || result.ledger.indeterminateLedgerDirectoryCount > 0
      || result.pty.unreadable.length > 0,
    statusFor: (runId: string) => statusByRunId.get(runId)?.status ?? 'unassessed',
  };
}

function conflictRunStatuses(conflicts: readonly { path: string; runIds: readonly string[] }[], statusFor: (runId: string) => string): Array<{ path: string; runIds: Array<{ runId: string; status: string }> }> {
  return conflicts.map(({ path, runIds }) => ({ path, runIds: runIds.map((runId) => ({ runId, status: statusFor(runId) })) }));
}

function renderConflictRunIds(runIds: readonly { runId: string; status: string }[]): string {
  return runIds.map(({ runId, status }) => `${runId}) status=${status}`).join(', ');
}

function currentChangePaths(
  run: CmdRunner, cwd: string, staged: PorcelainStatusRecord[] | null, base: string,
  out: { log: (message: string) => void }, strict: true,
): string[] | null;
function currentChangePaths(
  run: CmdRunner, cwd: string, staged: PorcelainStatusRecord[] | null, base: string,
  out: { log: (message: string) => void }, strict?: false,
): string[];
function currentChangePaths(
  run: CmdRunner,
  cwd: string,
  staged: PorcelainStatusRecord[] | null,
  base: string,
  out: { log: (message: string) => void },
  strict = false,
): string[] | null {
  const fromStatus = staged
    ? staged.flatMap(({ path, originalPath }) => (originalPath ? [path, originalPath] : [path]))
    : [];
  const localBase = base.startsWith('origin/') ? base.slice('origin/'.length) : base;
  const remoteDisplayBase = `origin/${localBase}`;
  const remoteBase = `refs/remotes/${remoteDisplayBase}`;
  const remoteExists = run('git', ['rev-parse', '--verify', '--quiet', remoteBase], { cwd }).ok;
  const comparisonBase = remoteExists ? remoteBase : localBase;

  if (!remoteExists) {
    out.log(`⚠ changed-files: 원격 추적 ref ${remoteDisplayBase} 없음 — 로컬 ${localBase} 기준으로 계산합니다.`);
  } else {
    const divergence = run('git', ['rev-list', '--left-right', '--count', `${localBase}...${remoteBase}`], { cwd });
    const counts = divergence.ok ? divergence.out.trim().match(/^(\d+)\s+(\d+)$/) : null;
    const localAheadCount = counts ? Number(counts[1]) : null;
    const localBehindCount = counts ? Number(counts[2]) : null;
    if (localAheadCount === null || localBehindCount === null || localAheadCount > 0 || localBehindCount > 0) {
      out.log(`⚠ changed-files: 로컬 ${localBase}와 원격 ${remoteDisplayBase}가 갈립니다 (로컬 뒤처짐=${localBehindCount ?? 'unknown'}커밋) — ${remoteDisplayBase}...HEAD 기준으로 계산합니다.`);
    }
  }

  const diff = run('git', ['diff', '--name-only', '--no-renames', `${comparisonBase}...HEAD`], { cwd });
  if (strict && !diff.ok) return null;
  const fromDiff = diff.ok ? parseNameOnlyList(diff.out) : [];
  return unionPaths(fromStatus, fromDiff);
}

function collectResolvedBaseLandings(
  run: CmdRunner,
  cwd: string,
  since: string,
  baseRef: string,
) {
  return collectBaseLandingCommits(run, cwd, { since, baseRef });
}

const RECENT_LANDING_WINDOW_MINUTES = 30;

function currentAuthorEmail(run: CmdRunner, cwd: string): string | undefined {
  const result = run('git', ['config', 'user.email'], { cwd });
  if (!result.ok) return undefined;
  const email = result.out.trim();
  return email || undefined;
}

export function formatCommitMessageFallbackNotice(input: {
  branch: string;
  hasTitle: boolean;
}): string | null {
  if (!input.hasTitle) return null;
  return `⚠ commit-message: --title 은 PR 제목에만 쓰입니다. 커밋 메시지는 "chore: land ${input.branch}" 가 됩니다 — 같은 문면을 남기려면 --commit-message 를 함께 주십시오.`;
}

const LAND_REASON_MAX_LENGTH = 160;
const LAND_REASON_TRUNCATE_LENGTH = 157;

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

function formatSiblingPrAdvisory(siblings: readonly { number: number; headRefName: string }[]): string | null {
  if (siblings.length === 0) return null;
  const named = siblings.map((pr) => `#${pr.number} ${pr.headRefName}`).join(', ');
  return `⚠ sibling-prs: ${named} — 같은 골에서 나온 열린 PR입니다. 이어 붙일지 이것을 살릴지 고르십시오.`;
}

function lookupOpenPrs(run: CmdRunner, cwd: string): { number: number; headRefName: string }[] | null {
  const listed = run(
    'gh',
    ['pr', 'list', '--state', 'open', '--limit', String(SOURCE_SPLIT_PR_LIST_LIMIT), '--json', 'number,headRefName'],
    { cwd },
  );
  if (!listed.ok) return null;
  try {
    const parsed: unknown = JSON.parse(listed.out);
    if (!Array.isArray(parsed)) return null;
    const prs: { number: number; headRefName: string }[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') return null;
      const number = (entry as { number?: unknown }).number;
      const headRefName = (entry as { headRefName?: unknown }).headRefName;
      if (typeof number !== 'number' || !Number.isInteger(number) || typeof headRefName !== 'string') return null;
      prs.push({ number, headRefName });
    }
    return prs;
  } catch {
    return null;
  }
}

function emitSiblingPrAdvisory(
  branch: string,
  listOpenPrs: () => readonly { number: number; headRefName: string }[] | null,
  out: { log: (message: string) => void },
): boolean {
  if (branchLineageSlug(branch) === null) return false;
  let openPrs: readonly { number: number; headRefName: string }[] | null;
  try {
    openPrs = listOpenPrs();
  } catch (error) {
    record('sibling-prs', false, {
      outcome: 'lookup-failed',
      detail: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
  if (!openPrs) {
    record('sibling-prs', false, { outcome: 'lookup-failed' });
    return false;
  }
  const siblings = findSiblingPrs(branch, openPrs);
  const line = formatSiblingPrAdvisory(siblings);
  if (!line) {
    record('sibling-prs', true, { outcome: 'none' });
    return false;
  }
  out.log(line);
  record('sibling-prs', true, {
    outcome: 'found',
    count: siblings.length,
    numbers: siblings.map((pr) => pr.number),
  });
  return true;
}

export function formatLandReasonNotice(input: {
  reason?: string;
  advisoryShown: boolean;
}): string | null {
  if (!input.advisoryShown) return null;
  if (!input.reason) {
    return '⚠ land-reason: 권고가 떴는데 이유가 없습니다 — 지금 내야 한다면 --land-reason 으로 한 줄 남기십시오.';
  }
  const points = Array.from(input.reason);
  const displayed = points.length > LAND_REASON_MAX_LENGTH
    ? `${points.slice(0, LAND_REASON_TRUNCATE_LENGTH).join('')}...`
    : input.reason;
  return `✓ land-reason: ${displayed}`;
}

function emitRecentLandingRateAdvisory(
  run: CmdRunner,
  cwd: string,
  commits: readonly { subject: string; authorEmail: string; committedAtMs: number }[] | null,
  out: { log: (message: string) => void },
  now: () => number = Date.now,
): boolean {
  const windowMinutes = RECENT_LANDING_WINDOW_MINUTES;
  const authorEmail = currentAuthorEmail(run, cwd);
  if (!authorEmail || commits === null) {
    const previous = commits === null ? undefined : previousLandingSummary(commits, now());
    record('recent-landing-rate', true, {
      recentCount: 0,
      windowMinutes,
      emitted: false,
      scope: 'repository',
      hasPrevious: previous !== undefined,
    });
    return false;
  }
  const nowMs = now();
  const recentCount = countRecentLandings(commits, {
    authorEmail,
    nowMs,
    windowMinutes,
  });
  const previous = previousLandingSummary(commits, nowMs);
  const line = formatRecentLandingRateAdvisory({
    recentCount,
    windowMinutes,
    ...(previous ? { previous } : {}),
  });
  if (line) out.log(line);
  record('recent-landing-rate', true, {
    recentCount,
    windowMinutes,
    emitted: !!line,
    scope: 'repository',
    hasPrevious: previous !== undefined,
  });
  return !!line;
}

function emitLandingOverlapAdvisory(
  run: CmdRunner,
  cwd: string,
  base: string,
  currentFiles: readonly string[],
  out: { log: (message: string) => void },
  overlappingLandings: string[] = [],
  resolvedLandings?: NonNullable<ReturnType<typeof collectResolvedBaseLandings>>,
): boolean {
  if (currentFiles.length === 0) {
    record('overlap', true, { outcome: 'no-changed-files' });
    return false;
  }
  const commits = resolvedLandings ?? collectResolvedBaseLandings(run, cwd, DEFAULT_GRANULARITY_SINCE, base);
  if (commits === null) {
    record('overlap', false, { outcome: 'lookup-failed' });
    return false;
  }
  const overlaps = overlapWithCurrentChanges(commits, currentFiles);
  const current = new Set(currentFiles);
  overlappingLandings.push(...commits.filter((commit) => commit.files.some((file) => current.has(file))).map((commit) => commit.hash));
  const line = formatOverlapAdvisory(overlaps);
  if (line) {
    record('overlap', true, {
      outcome: 'found',
      overlappingFileCount: overlaps.length,
      comparedLandingCount: commits.length,
    });
    out.log(line);
    return true;
  }
  record('overlap', true, { outcome: 'none' });
  return false;
}

/** REVIEW-ONE-READER-PR-LAND: resolve the train's review reader once per pinned decision · a failed read is observed and left out
 *  (the review evidence then keeps its contract refusal · fail closed). */
async function resolveTrainReviewAdmission(deps: PrLandDeps, pr: number): Promise<TrainReviewAdmission | undefined> {
  if (!deps.trainReviewAdmission || !Number.isSafeInteger(pr) || pr <= 0) return undefined;
  try { return await deps.trainReviewAdmission(pr); } catch (error) {
    record('train-review-reader', false, { pr, error: String(error).slice(0, 200) });
    return undefined;
  }
}

/** The landing line's note when the train's review reader admitted a review that missed the verdict / must-fix contract. */
function trainAdmissionNote(v: { reviewAdmission?: ReviewAdmissionNote }): string {
  return v.reviewAdmission ? ` · 열차 리더 admit(${v.reviewAdmission.via ?? '-'}): ${v.reviewAdmission.why}` : '';
}

/** REVIEW-ONE-READER-PR-LAND: the live train review reader for `pr land` (the same read `eln land review-gate` prints). */
export async function liveTrainReviewAdmission(pr: number): Promise<TrainReviewAdmission | undefined> {
  const [{ liveReviewGate }, { trainReviewAdmissionPort }] = await Promise.all([import('./land-graph-cli.js'), import('../land-graph/review-gate-live.js')]);
  return trainReviewAdmissionPort(await liveReviewGate(pr));
}

/** The pinned overlap evidence decision is shared by landing and its read-only preview. */
export async function verifyPinnedOverlapDecision(input: {
  opts: PrLandOpts;
  deps: PrLandDeps;
  run: CmdRunner;
  cwd: string;
  base: string;
  readFile: (path: string) => string;
  overlappingLandings: readonly string[];
  decision: OverlapLandingDecisionOutcome | undefined;
  out: { log: (message: string) => void; error: (message: string) => void };
  refuse: (message: string) => void;
}): Promise<boolean> {
  const { opts, deps, run, cwd, base, readFile, overlappingLandings, decision, out, refuse } = input;
  if (decision === undefined || decision === 'user-merge') return true;
  // REVIEW-EXEMPT (graphs/policies/review-exempt.yaml · OP 11-30): a PR that only moves version lines (the release dev bump)
  // has nothing to review — it passes here before any same-head review is asked for. Anything else falls through unchanged.
  if (opts.expectedHead) {
    const vb = require('./pr-land-version-bump.js') as typeof import('./pr-land-version-bump.js');
    const policy = vb.loadVersionBumpPolicy();
    let verdict: ReturnType<typeof vb.versionBumpOnly> | null = null;
    try {
      if (policy) {
        const ref = resolveRemoteBranchRef(run, cwd, base);
        const diff = run('git', ['diff', '-U0', `${ref.remote}/${ref.branch}...${opts.expectedHead}`], { cwd });
        verdict = diff.ok ? vb.versionBumpOnly(diff.out, policy) : null;
      }
    } catch { verdict = null; } // unmeasured = not exempt
    if (verdict?.ok) {
      record('version-bump-only', true, { pr: Number(opts.pr), head: opts.expectedHead, files: verdict.files });
      out.log(`✓ overlap-evidence: version-bump-only — ${verdict.files.join(' · ')} 버전 줄만 바뀜(graphs/policies/review-exempt.yaml) · 리뷰 면제`);
      return true;
    }
  }
  const taskState = await import('../task-agent/task-card-state.js');
  const reviewResultsDir = deps.reviewResultsDir ?? join(dirname(taskState.taskAgentStatePath()), 'review-results');
  let accepted = false;
  let ancestorResyncNeeded = false;
  // REVIEW-ONE-READER-PR-LAND: the train's review reader — asked only for a review that misses the verdict / must-fix contract.
  const trainReviewAdmission = decision === 'unavailable' ? await resolveTrainReviewAdmission(deps, Number(opts.pr)) : undefined;
  if (decision === 'unavailable' && opts.overlapEvidence !== undefined) {
    const overlap = require('./pr-land-overlap-evidence.js') as typeof import('./pr-land-overlap-evidence.js');
    const ref = resolveRemoteBranchRef(run, cwd, base);
    const evidenceInput: VerifyOverlapEvidenceInput = {
      evidencePath: overlap.resolveOverlapEvidencePath(opts.overlapEvidence, cwd), pr: Number(opts.pr), expectedHead: opts.expectedHead!,
      remote: ref.remote, branch: ref.branch, cwd, run, readFile,
      reviewResultsDir: reviewResultsDir,
      persistTypefixCarryReceipt: opts.dryRun !== true,
      typefixCarryEvidenceSources: deps.typefixCarryEvidenceSources,
      listDir: (dir) => readdirSync(dir), reviewMtime: (path) => statSync(path).mtimeMs,
      reviewRealPath: (path) => realpathSync(path), overlappingLandings, trainReviewAdmission,
    };
    const verdict = overlap.verifyOverlapEvidence(evidenceInput);
    accepted = verdict.ok;
    if (verdict.ok) {
      out.log(verdict.mode === 'already-ancestor'
        ? `✓ overlap-evidence: already-ancestor — 겹친 최근 착지 ${overlappingLandings.length}개가 전부 head ${opts.expectedHead!.slice(0, 12)} 의 조상 · review pass must-fix 0 (${verdict.reviewResult})${trainAdmissionNote(verdict)}`
        : verdict.mode === 'base-advanced-disjoint'
          ? `✓ overlap-evidence: base-advanced-disjoint — gate base ${verdict.gateBase.slice(0, 12)} ⊂ head ${opts.expectedHead!.slice(0, 12)} · ${ref.remote}/${ref.branch} ${verdict.baseTip.slice(0, 12)} 까지 ${verdict.windowCommits}개 커밋이 PR 파일·공유 테스트 파일을 안 건드린다(델타 서로소) · review pass|warn must-fix 0 (${verdict.reviewResult})${trainAdmissionNote(verdict)}`
          : `✓ overlap-evidence: ${ref.remote}/${ref.branch} ${verdict.baseTip.slice(0, 12)} ⊂ head ${opts.expectedHead!.slice(0, 12)} · gate passed on that base · review pass must-fix 0 (${verdict.reviewResult})${trainAdmissionNote(verdict)}`);
    } else {
      const pureNotRebased = verdict.baseTip !== undefined && verdict.reason ===
        `not-rebased: ${ref.remote}/${ref.branch} ${verdict.baseTip.slice(0, 12)} is not an ancestor of ${opts.expectedHead!.slice(0, 12)}`;
      const measuredOverlap = verdict.baseTip !== undefined && verdict.reason.startsWith('base-stale-overlap:');
      if (pureNotRebased || measuredOverlap) {
        const patch = overlap.verifyOverlapEvidenceVirtualRebase(evidenceInput, verdict.baseTip!);
        accepted = patch.ok;
        record('virtual-rebase', patch.ok, {
          pr: Number(opts.pr), head: opts.expectedHead, baseTip: verdict.baseTip,
          reason: patch.ok ? 'same-patch-id' : patch.reason,
          reviewResult: patch.ok ? patch.reviewResult : null,
          evidencePath: opts.overlapEvidence,
        });
        if (patch.ok) {
          out.log(`✓ overlap-evidence: virtual-rebase — ${ref.remote}/${ref.branch} ${verdict.baseTip!.slice(0, 12)} 와 head ${opts.expectedHead!.slice(0, 12)} 충돌 없음 · patch-id ${patch.patchId.slice(0, 12)} 동일 · review pass|warn must-fix 0 (${patch.reviewResult})${trainAdmissionNote(patch)}`);
        } else if (measuredOverlap && !opts.dryRun) {
          // A stale overlapping base is normally refused. Let only a fully measured, reviewed
          // Git conflict proceed to the later conflict handler, which still refuses to land it.
          // That handler can push only a docs append-only merge or notify the code owner.
          const proof = overlap.verifyAppendOnlyConflictEvidence(evidenceInput, verdict.baseTip!);
          if (proof.ok) {
            const plan = integrateTrain(cwd, verdict.baseTip!, [{ number: Number(opts.pr), head: opts.expectedHead! }]);
            const conflict = plan.conflictPlans?.find((entry) => entry.number === Number(opts.pr));
            const repair = conflict?.repairPlan;
            accepted = Boolean(conflict?.files.length && !plan.unmeasured && repair
              && repair.decision !== 'escalate'
              && (repair.decision !== 'automerge' || repair.mergedFiles));
            if (accepted) {
              out.log(`✓ overlap-evidence: measured conflict on pinned base ${verdict.baseTip!.slice(0, 12)} · gate ${proof.gateBase.slice(0, 12)} · review ${proof.reviewResult}${trainAdmissionNote(proof)} · conflict handler will not land the PR`);
              record('overlap-conflict-evidence', true, { pr: Number(opts.pr), head: opts.expectedHead, base: verdict.baseTip, gateBase: proof.gateBase, files: conflict!.files, decision: repair!.decision });
            } else refuse(`✗ overlap-evidence: ${verdict.reason} · conflict plan is ${repair?.decision ?? 'unmeasured'} (${repair?.reason ?? 'conflict-analysis-unmeasured'})`);
          } else refuse(`✗ overlap-evidence: ${verdict.reason} · conflict evidence: ${proof.reason} · virtual-rebase: ${patch.reason}`);
        } else refuse(`✗ overlap-evidence: ${verdict.reason} · virtual-rebase: ${patch.reason}`);
      } else refuse(`✗ overlap-evidence: ${verdict.reason}`);
    }
  } else if (decision === 'unavailable') {
    const overlap = require('./pr-land-overlap-evidence.js') as typeof import('./pr-land-overlap-evidence.js');
    const verdict = overlap.verifyAncestorAutoPass({
      pr: Number(opts.pr), expectedHead: opts.expectedHead!, cwd, run, readFile, overlappingLandings,
      reviewResultsDir: reviewResultsDir,
      listDir: (dir) => readdirSync(dir), trainReviewAdmission,
    });
    accepted = verdict.ok;
    if (verdict.ok) {
      out.log(`✓ overlap-evidence: already-ancestor-auto — 겹친 최근 착지 ${overlappingLandings.length}개가 전부 head ${opts.expectedHead!.slice(0, 12)} 의 조상 · review pass|warn must-fix 0 (${verdict.reviewResult})${trainAdmissionNote(verdict)}`);
    } else {
      ancestorResyncNeeded = verdict.reason.startsWith('ancestor-auto-not-ancestor:');
      if (ancestorResyncNeeded) {
        const ref = resolveRemoteBranchRef(run, cwd, base);
        const remote = run('git', ['ls-remote', ref.remote, `refs/heads/${ref.branch}`], { cwd });
        const baseTip = remote.ok ? remote.out.trim().split(/\s+/u, 1)[0] ?? '' : '';
        const local = run('git', ['rev-parse', '--verify', `refs/remotes/${ref.remote}/${ref.branch}`], { cwd });
        const reviews = overlap.verifyAllSameHeadReviews({
          pr: Number(opts.pr), expectedHead: opts.expectedHead!, readFile,
          reviewResultsDir: reviewResultsDir,
          listDir: (dir) => readdirSync(dir), trainReviewAdmission,
        });
        const patch = reviews.ok && /^[a-f0-9]{40}$/iu.test(baseTip) && local.ok && local.out.trim() === baseTip
          ? (require('./pr-land-virtual-rebase.js') as typeof import('./pr-land-virtual-rebase.js')).verifyVirtualRebasePatch({ cwd, baseTip, head: opts.expectedHead! })
          : { ok: false as const, reason: reviews.ok ? 'base-stale-or-unmeasured' : reviews.reason };
        accepted = patch.ok;
        ancestorResyncNeeded = !accepted;
        record('virtual-rebase', patch.ok, {
          pr: Number(opts.pr), head: opts.expectedHead, baseTip: baseTip || null,
          reason: patch.ok ? 'same-patch-id' : ('reason' in patch ? patch.reason : 'virtual-rebase-unmeasured'),
          reviewResult: reviews.ok ? reviews.reviewResult : null,
        });
        if (patch.ok && reviews.ok) {
          out.log(`✓ overlap-evidence: virtual-rebase — ${ref.remote}/${ref.branch} ${baseTip.slice(0, 12)} 와 head ${opts.expectedHead!.slice(0, 12)} 충돌 없음 · patch-id ${patch.patchId.slice(0, 12)} 동일 · review pass|warn must-fix 0 (${reviews.reviewResult})${trainAdmissionNote(reviews)}`);
        } else refuse(`✗ virtual-rebase: ${'reason' in patch ? patch.reason : 'virtual-rebase-unmeasured'} · ${verdict.reason}`);
      } else refuse(`✗ ancestor-auto: ${verdict.reason}`);
    }
  }
  if (!accepted) {
    if (ancestorResyncNeeded && !opts.dryRun) {
      const labels = await import('../github/pr-labels.js');
      const marked = run('gh', ['pr', 'edit', String(opts.pr), '--add-label', labels.PR_LABEL_NAMES.needsRebase], { cwd });
      record('resync-marker', marked.ok, { pr: Number(opts.pr), reason: 'ancestor-auto-not-ancestor' });
      if (!marked.ok) out.error('⚠ resync-marker: needs-rebase 라벨을 남기지 못했습니다');
    }
    out.error('✗ expected-head: overlap merge approval unavailable for the reviewed head');
  }
  return accepted;
}

const SOURCE_SPLIT_PR_LIST_LIMIT = EVERY_OPEN_PR;
/**
 * merged 조회의 «폭주 방지» 절대 상한 — ⛔ 창을 덮는 값이 «아니라» 그 위의 천장이다.
 * ⚠️ `SOURCE_SPLIT_PR_LIST_LIMIT`(열린 PR 축)과 «같은 상수를 쓰면 안 된다» —
 *    그러면 천장이 창(하루 약 300 착지)보다 작아 `mergedPrLookupLimit` 이 항상 그 값으로 눌린다
 *    (2026-08-28 실측: 그 상태에서 `조회 창 밖 99` 가 남았다).
 */
const MERGED_PR_LOOKUP_RUNAWAY_CAP = 1000;
const SOURCE_LOOKUP_FAILED_LINE = '⚠ source: 브랜치 조회에 실패해 갈래를 내지 못했습니다.';
/** BENCH-ISOLATED-ARMS — 벤치 팔 PR 라벨(착지 금지). */
export const BENCH_LABEL = 'elanous:bench';

type MergedPrHeadRefsLookup = {
  map: Map<number, string>;
  count: number;
  limit: number;
  truncated: boolean;
};

function countPrNumberedLandings(commits: readonly { subject: string }[]): number {
  let count = 0;
  for (const commit of commits) {
    if (extractPrNumberFromSubject(commit.subject) !== null) count += 1;
  }
  return count;
}

/** Cover the window's PR-numbered landings; never exceed the runaway cap. */
function mergedPrLookupLimit(prNumberedLandingCount: number): number {
  return Math.min(MERGED_PR_LOOKUP_RUNAWAY_CAP, Math.max(prNumberedLandingCount, 1));
}

function lookupMergedPrHeadRefs(run: CmdRunner, cwd: string, limit: number): MergedPrHeadRefsLookup | null {
  const listed = run(
    'gh',
    ['pr', 'list', '--state', 'merged', '--limit', String(limit), '--json', 'number,headRefName'],
    { cwd },
  );
  if (!listed.ok) return null;
  try {
    const parsed: unknown = JSON.parse(listed.out);
    if (!Array.isArray(parsed)) return null;
    const map = new Map<number, string>();
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') return null;
      const number = (entry as { number?: unknown }).number;
      const headRefName = (entry as { headRefName?: unknown }).headRefName;
      if (typeof number !== 'number' || !Number.isInteger(number) || typeof headRefName !== 'string') return null;
      map.set(number, headRefName);
    }
    const count = parsed.length;
    return {
      map,
      count,
      limit,
      // 상한에 «닿았다»는 «날 사실»이다 — 그것이 무언가를 설명하는지는 아래 인쇄 조건이 가른다.
      truncated: count === limit,
    };
  } catch {
    return null;
  }
}

export function runPrGranularity(opts: PrGranularityOpts = {}, deps: PrLandDeps = {}): number {
  const out = deps.out ?? liveOut;
  const cwd = opts.cwd ?? process.cwd();
  const run = deps.run ?? defaultCmdRunner;
  const since = opts.since?.trim() || DEFAULT_GRANULARITY_SINCE;
  const resolveBase = deps.resolveBase ?? resolveDeliverableBase;
  const base = resolveBase(run, cwd, opts.base);
  if (!base) {
    out.error('✗ granularity: 비교 base를 해석하지 못했습니다.');
    return 1;
  }
  const commits = collectResolvedBaseLandings(run, cwd, since, base);
  if (commits === null) {
    out.error('✗ granularity: 로컬 git log 를 읽지 못했습니다.');
    return 1;
  }
  let sourceLookup: MergedPrHeadRefsLookup | null | undefined;
  if (opts.withSource) {
    sourceLookup = lookupMergedPrHeadRefs(run, cwd, mergedPrLookupLimit(countPrNumberedLandings(commits)));
  }
  for (const line of formatGranularityReport(computeGranularityStats(commits, sourceLookup?.map), since)) out.log(line);
  if (opts.withSource) {
    const lookup = sourceLookup ?? null;
    if (lookup === null) {
      out.log(SOURCE_LOOKUP_FAILED_LINE);
    } else {
      const headRefByPrNumber = lookup.map;
      for (const line of formatSourceSplitReport(computeSourceSplit(commits, headRefByPrNumber))) out.log(line);
      // ⭐ 계보 절도 «같은 조회»로 낸다 — lookupMergedPrHeadRefs 를 두 번 부르지 않는다.
      //   무리·미상 원인이 모두 0이면 formatLineageReport 가 빈 배열을 내 이 루프는 조용하다.
      const lineage = computeLineageStats(commits, headRefByPrNumber, lookup.truncated);
      for (const line of formatLineageReport(lineage)) out.log(line);
      // ⭐ 상한에 닿았더라도 «그것이 아무것도 설명하지 못하면» 이 줄을 내지 않는다 —
      //   상한을 창에서 유도한 뒤로는 「닿았다」가 흔해졌고, 그 줄만 보면 읽는 사람이
      //   ⛔ 「분모가 빠졌다」로 오독한다. 실제로 «못 본 착지»가 있을 때만 말한다.
      if (lookup.truncated && lineage.outsideLookupWindow > 0) {
        out.log(`MAYBE_TRUNCATED limit=${lookup.limit} count=${lookup.count}`);
      }
    }
  }
  return 0;
}

/** Execute the human PR landing sequence. Every failure is terminal. */
/** GitHub GraphQL `MergeableState` · `MergeStateStatus` 열거값. */
const GITHUB_MERGEABLE = new Set(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']);
const GITHUB_MERGE_STATE = new Set(['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE']);

/** Read-only identity check shared by pinned landing and its dry-run. Later landing gates still run only on a real landing. */
function inspectPinnedPr(run: CmdRunner, cwd: string, pr: number, expectedHead: string, expectedBase?: string) {
  const viewed = run('gh', ['pr', 'view', String(pr), '--json', 'headRefOid,headRefName,baseRefName,state,isDraft,url'], { cwd });
  let value: { headRefOid?: string; headRefName?: string; baseRefName?: string; state?: string; isDraft?: boolean; url?: string } = {};
  try {
    if (viewed.ok) {
      const parsed: unknown = JSON.parse(viewed.out);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed as typeof value;
    }
  } catch { /* unreadable is not approval */ }
  const local = run('git', ['rev-parse', 'HEAD'], { cwd });
  const dirty = run('git', ['status', '--porcelain'], { cwd });
  const reasons: string[] = [];
  if (value.state !== 'OPEN') reasons.push('PR is not OPEN or its state is unavailable');
  if (value.isDraft !== false) reasons.push(value.isDraft === true ? 'PR is draft' : 'PR ready status is unavailable');
  if (value.headRefOid?.toLowerCase() !== expectedHead.toLowerCase()) reasons.push('PR head differs from --expected-head or is unavailable');
  if (!value.url?.endsWith(`/pull/${pr}`) || !value.headRefName) reasons.push('PR identity or head branch is unavailable');
  // Heavy-remote evidence belongs to the confirmed head/base pair, not a retarget.
  if (expectedBase && value.baseRefName !== expectedBase) reasons.push(value.baseRefName ? `PR base is ${value.baseRefName}, not ${expectedBase}` : 'PR base is unavailable');
  if (!local.ok || local.out.trim().toLowerCase() !== expectedHead.toLowerCase()) reasons.push('local HEAD differs from --expected-head or is unavailable');
  if (!dirty.ok || dirty.out.trim()) reasons.push(dirty.ok ? 'local worktree is dirty' : 'local worktree status is unavailable');
  return { ok: reasons.length === 0, reasons, branch: value.headRefName, url: value.url, baseRefName: value.baseRefName };
}

const driftAttemptFile = (): string => join(elanousStateRoot(), 'pr-land-drift-attempts.json');
function readDriftAttempts(pr: number, head: string): { byHead: number; byPr: number } {
  try {
    const state = JSON.parse(readFileSync(driftAttemptFile(), 'utf8')) as Record<string, number>;
    return { byHead: state[`head:${head.toLowerCase()}`] ?? 0, byPr: state[`pr:${pr}`] ?? 0 };
  } catch { return { byHead: 0, byPr: 0 }; }
}
function recordDriftAttempt(pr: number, head: string): void {
  const path = driftAttemptFile();
  let state: Record<string, number> = {};
  try { state = JSON.parse(readFileSync(path, 'utf8')) as Record<string, number>; } catch { /* First attempt. */ }
  state[`head:${head.toLowerCase()}`] = (state[`head:${head.toLowerCase()}`] ?? 0) + 1;
  state[`pr:${pr}`] = (state[`pr:${pr}`] ?? 0) + 1;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state)}\n`);
}
function configuredDriftMode(): 'off' | 'shadow' | 'live' {
  try {
    const config = getUserConfig() as unknown as { raw?: { land?: { driftAutorepair?: { mode?: unknown } } } };
    return resolveDriftAutorepairMode(config.raw?.land?.driftAutorepair?.mode);
  } catch { return 'shadow'; }
}
async function launchDriftRepairThroughTaskCard(input: { pr: number; head: string; repo: string; branch: string; goal: string }): Promise<void> {
  const { cardPrNumber, readTaskAgentState, taskAgentStatePath } = await import('../task-agent/task-hand.js');
  const statePath = taskAgentStatePath();
  const state = readTaskAgentState<{ tasks?: Record<string, import('../task-agent/task-hand.js').TaskCard> }>(statePath);
  const cards = Object.values(state.tasks ?? {}).filter((card) => card.status === 'launched' && cardPrNumber(card) === input.pr);
  if (cards.length !== 1) throw new Error(`expected one launched task card for PR #${input.pr}; found ${cards.length}`);
  const { runRepairCycle } = await import('../task-agent/repair-cycle.js');
  const outcome = await runRepairCycle({ card: cards[0]!, statePath, repo: input.repo, pr: input.pr, head: input.head,
    branch: input.branch, mustFix: [input.goal], goalOverride: input.goal,
    liveMoves: new Set(['narrow-relaunch', 'salvage-relaunch', 'alternative']), now: new Date() });
  debug.log('pr.land', 'drift-repair-task-cycle', { pr: input.pr, head: input.head, card: cards[0]!.id,
    decision: outcome.decision, reason: outcome.reason });
  if (outcome.decision !== 'repair-requested') throw new Error(`task-card repair cycle did not launch: ${outcome.decision} · ${outcome.reason}`);
}
function defaultDriftDeps(): DriftDeps {
  const receiptDir = join(getElanousConfigDir(), 'gate-receipts');
  return {
    loadGateReceipts: (path) => {
      try {
        return readdirSync(path).filter(name => name.endsWith('.json'))
          .flatMap(name => Object.values(loadGateReceipts(join(path, name))))
          .reduce((registry, receipt) => ({ ...registry, [receipt.key]: receipt }), {});
      } catch { return {}; }
    },
    git: (args, cwd) => { const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', timeout: 30_000 }); return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; },
  };
}

export async function runPrLand(opts: PrLandOpts = {}, deps: PrLandDeps = {}): Promise<number> {
  const out = deps.out ?? liveOut;
  const directAuthorization = authorizePrLandDirectMerge(opts);
  if (!directAuthorization.allowed) {
    debug.log('pr.land', 'train-only-refused', { seat: directAuthorization.seat, pr: Number(opts.pr) || null, hold: false });
    out.error(`✗ train-only: ${directAuthorization.seat} 호출자의 직접 병합은 OP 또는 열차 실행기만 허용됩니다. PR만 쌓으려면 --hold를 사용하십시오.`);
    return 1;
  }
  if (directAuthorization.auditActor) {
    // Durable single-line JSONL ledger entry for each OP/train exception to train-only landing.
    debug.log('pr.land', 'train-only-bypass', {
      actor: directAuthorization.auditActor, seat: directAuthorization.seat ?? null,
      pr: Number(opts.pr) || null, hold: false,
    });
  }
  const landStartedAt = Date.now();
  const stage = (name: string, startedAt: number, ok: boolean, extra: Record<string, unknown> = {}): void => {
    if (!opts.heavyRemote) return;
    debug.log('pr.land', 'stage-timing', {
      pr: Number(opts.pr), stage: name, startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date().toISOString(), elapsedMs: Math.max(0, Date.now() - startedAt),
      totalElapsedMs: Math.max(0, Date.now() - landStartedAt), ok, ...extra,
    });
  };
  // Observe actual merge refusals, including the measured remote gate and public export leak.
  // Option syntax and unmeasured prerequisite errors do not describe a recovery edge.
  // LAND-REFUSAL-EDGES — a pinned refusal is also bound to the recover@1 edge with its raw line and card.
  // The card arrives only through the child env set by TA defaultLand — never a shell export.
  const cardId = process.env[PR_LAND_CARD_ID_ENV]?.trim() || undefined;
  const bindRecover = (message: string, context: PrLandRefusalContext = {}) => {
    const pr = Number(opts.pr);
    if (!Number.isSafeInteger(pr) || pr <= 0 || !opts.expectedHead) return undefined;
    try { return bindPrLandRefusalToRecover({ refusal: message, pr, head: opts.expectedHead, isDraft: context.isDraft, cardId }); }
    catch { return undefined; }
  };
  const refuse = (message: string, context: PrLandRefusalContext = {}): void => {
    out.error(message);
    observePrLandRefusal(message, context);
    const plan = bindRecover(message, context);
    if (!plan) return;
    try {
      debug.log('pr.land', 'recover-shadow', {
        pr: Number(opts.pr), head: opts.expectedHead, label: plan.evidence.label, route: plan.evidence.route,
        outcome: plan.outcome, action: plan.result.action, reason: plan.result.reason,
        delayMs: plan.result.delayMs ?? null, execution: 'none',
      });
    } catch {
      // Recovery observation must never replace the original landing refusal.
    }
  };
  // A direct failure binds only when today's refusal shape is recognized — the same measured sample
  // as observeDirectPrLandRefusal (#28939). An unclassified direct error is not a landing refusal.
  const observeDirect = (message: string, context: PrLandRefusalContext = {}): void => {
    observeDirectPrLandRefusal(message, context);
    if (classifyPrLandRefusal(message, context) !== 'other') bindRecover(message, context);
  };
  const refuseDirect = (message: string, context: PrLandRefusalContext = {}): void => {
    out.error(message);
    observeDirect(message, context);
  };
  if (opts.title !== undefined && opts.titleFile !== undefined) {
    out.error('✗ title: --title과 --title-file은 함께 사용할 수 없습니다.');
    return 1;
  }
  if (opts.body !== undefined && opts.bodyFile !== undefined) {
    out.error('✗ body: --body와 --body-file은 함께 사용할 수 없습니다.');
    return 1;
  }
  if (opts.forceFreeze !== undefined && !opts.forceFreeze.trim()) {
    out.error('✗ freeze: --force-freeze 에는 이유가 필요합니다.');
    return 1;
  }
  if (opts.allowPublicLeak && !opts.landReason?.trim()) {
    out.error('✗ public-export-leak: --allow-public-leak 에는 --land-reason "<이유>" 가 필요합니다.');
    return 1;
  }
  if (opts.includeActiveRunFiles && opts.excludeActiveRunFiles) {
    out.error('✗ active-run-files: --include-active-run-files와 --exclude-active-run-files는 함께 사용할 수 없습니다.');
    return 1;
  }
  if (opts.heavyRemote && (opts.pr === undefined || opts.expectedHead === undefined || opts.hold)) {
    out.error('✗ heavy-remote: --pr ⊕ --expected-head 머리 고정 착지에서만 쓴다.');
    return 1;
  }
  if (opts.heavyOnPodShadow && !opts.heavyRemote) {
    out.error('✗ heavy-on-pod-shadow: --heavy-remote 머리 고정 착지에서만 쓴다.');
    return 1;
  }

  const readFile = deps.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  let title = opts.title;
  let body = opts.body;
  let commitMessage = opts.commitMessage;
  if (opts.titleFile) {
    try { title = readFile(opts.titleFile); }
    catch (error) {
      out.error(`✗ title: --title-file 읽기 실패 (${opts.titleFile}): ${String((error as { message?: string })?.message ?? error)}`);
      return 1;
    }
  }
  if (opts.bodyFile) {
    try { body = readFile(opts.bodyFile); }
    catch (error) {
      out.error(`✗ body: --body-file 읽기 실패 (${opts.bodyFile}): ${String((error as { message?: string })?.message ?? error)}`);
      return 1;
    }
  }
  if (opts.commitMessageFile) {
    try { commitMessage = readFile(opts.commitMessageFile); }
    catch (error) {
      out.error(`✗ commit-message: --commit-message-file 읽기 실패 (${opts.commitMessageFile}): ${String((error as { message?: string })?.message ?? error)}`);
      return 1;
    }
  }

  const cwd = opts.cwd ?? process.cwd();
  const commandRunner = deps.run ?? defaultCmdRunner;
  const run: CmdRunner = (cmd, args, commandOptions) => {
    if (cmd !== 'gh') return commandRunner(cmd, args, commandOptions);
    const operation = args.slice(0, 2).join(' ') || 'gh';
    const timeoutMs = commandOptions?.timeoutMs ?? DEFAULT_PR_GH_COMMAND_TIMEOUT_MS;
    const startedAt = Date.now();
    debug.log('pr.land', 'gh-command-started', { operation, timeoutMs, cwd: commandOptions?.cwd ?? cwd });
    const result = commandRunner(cmd, args, deps.run ? commandOptions : { ...commandOptions, timeoutMs });
    const detail = result.err ? sanitizeCredentialText(result.err).slice(-400) : '';
    const timedOut = /\bETIMEDOUT\b|timed? out/i.test(detail);
    debug.log('pr.land', timedOut ? 'gh-command-timed-out' : 'gh-command-completed', {
      operation,
      timeoutMs,
      elapsedMs: Date.now() - startedAt,
      ok: result.ok,
      ...(typeof result.rc === 'number' ? { rc: result.rc } : {}),
      ...(detail ? { error: detail } : {}),
    }, timedOut ? { level: 'warn' } : undefined);
    return result;
  };
  const pinned = opts.pr !== undefined || opts.expectedHead !== undefined;
  if (opts.dryRun && opts.pr !== undefined && opts.expectedHead === undefined) {
    if (opts.overlapEvidence !== undefined || opts.hold) {
      out.error('✗ dry-run: --overlap-evidence 와 --hold 는 번호 지정 읽기 전용 미리보기에서 사용할 수 없습니다.');
      return 1;
    }
    const pr = Number(opts.pr);
    if (!/^[1-9]\d*$/.test(opts.pr) || !Number.isSafeInteger(pr)) {
      out.error('✗ dry-run: --pr 에는 양의 정수를 지정해야 합니다.');
      return 1;
    }
    const viewed = run('gh', ['pr', 'view', String(pr), '--json', 'headRefOid,state,headRefName,isDraft,mergeable,mergeStateStatus,url'], { cwd });
    if (!viewed.ok) {
      out.error(`✗ dry-run: PR #${pr} 를 조회하지 못했습니다 — 존재하지 않거나 GitHub 조회가 실패했습니다.`);
      return 1;
    }
    let value: { headRefOid?: string; state?: string; headRefName?: string; isDraft?: boolean; mergeable?: string; mergeStateStatus?: string; url?: string };
    try {
      const parsed: unknown = JSON.parse(viewed.out);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      value = parsed as typeof value;
    }
    catch {
      out.error(`✗ dry-run: PR #${pr} 조회 결과를 읽을 수 없습니다.`);
      return 1;
    }
    if (typeof value.headRefOid !== 'string' || !/^[a-f0-9]{40}$/i.test(value.headRefOid) || value.state !== 'OPEN') {
      out.error(`✗ dry-run: PR #${pr} 가 열려 있지 않거나 head 정보가 없습니다 (state=${value.state ?? 'unmeasured'}).`);
      return 1;
    }
    out.log(`PR #${pr} · head ${value.headRefOid} · state ${value.state}${value.headRefName ? ` · branch ${value.headRefName}` : ''}`);
    out.log('Landing plan (read-only preview):');
    out.log(`- GitHub PR state/head: PASS (${value.state}, ${value.headRefOid})`);
    if (value.isDraft === true) out.log('- Draft status: GitHub reports DRAFT; landing eligibility UNMEASURED.');
    else if (value.isDraft === false) out.log('- Draft status: observed — ready for review.');
    else if (value.isDraft !== false) out.log('- Draft status: UNMEASURED');
    if (value.mergeable === 'CONFLICTING') out.log('- Warning: GitHub reports merge conflicts; landing eligibility UNMEASURED.');
    else if (value.mergeable === 'MERGEABLE') out.log('- Mergeability: GitHub reports MERGEABLE; repository landing gates remain UNMEASURED.');
    else out.log(`- Mergeability: UNMEASURED${value.mergeable ? ` (${value.mergeable})` : ''}`);
    if (value.mergeStateStatus === 'BLOCKED' || value.mergeStateStatus === 'DIRTY' || value.mergeStateStatus === 'DRAFT') {
      out.log(`- Warning: GitHub merge state is ${value.mergeStateStatus}; landing eligibility UNMEASURED.`);
    } else if (value.mergeStateStatus && value.mergeStateStatus !== 'CLEAN') {
      out.log(`- GitHub merge state: ${value.mergeStateStatus} (additional requirements may apply; landing eligibility UNMEASURED).`);
    }
    out.log('- Local HEAD/worktree, branch/base, and same-branch guard: UNMEASURED — local git is not run');
    out.log('- Changed-file scope, active-run files, untracked files, plan artifacts, and deletion advisory: UNMEASURED — local files are not read');
    out.log('- Typecheck, isolation, mock-module restore, model-hardcode, daemon-port, test-interference, and global checks: UNMEASURED — gates are not run');
    out.log('- Public export/import, public leak, and docs CLI checks: UNMEASURED — gates are not run');
    out.log('- Android, iOS, and PWA gates: CONDITIONAL / UNMEASURED — changed-file applicability and builds are not checked');
    out.log('- Freeze, PR base/bench guards, sibling PRs, recent landings, overlap, and approval: UNMEASURED — not queried or approved');
    out.log('- GitHub draft/mergeability status: observed above; this preview does not approve or merge the PR.');
    out.log('- Mutations (ready/edit/create/merge, git commit/push, worktree): NOT RUN');
    return 0;
  }
  if (opts.dryRun && pinned) {
    const pr = Number(opts.pr);
    if (!/^[1-9]\d*$/.test(opts.pr ?? '') || !Number.isSafeInteger(pr) || !/^[a-f0-9]{40}$/i.test(opts.expectedHead ?? '')) {
      out.error('✗ expected-head: --pr and --expected-head (full SHA) are required together without --hold');
      return 1;
    }
    if (opts.hold) {
      out.error('✗ dry-run: --hold 는 머리 고정 읽기 전용 예행과 함께 사용할 수 없습니다.');
      return 1;
    }
    if (opts.overlapEvidence !== undefined && !opts.overlapEvidence.trim()) {
      out.error('✗ overlap-evidence: --overlap-evidence <file> 는 비어 있을 수 없습니다.');
      return 1;
    }
    const inspected = inspectPinnedPr(run, cwd, pr, opts.expectedHead!);
    const branch = (deps.currentBranch ?? liveCurrentBranch)(cwd);
    const reasons = [...inspected.reasons];
    if (!branch || branch !== inspected.branch) reasons.push('current branch differs from the PR head branch or is unavailable');
    out.log(`[dry-run] pinned PR #${pr} · expected head ${opts.expectedHead}`);
    for (const reason of reasons) out.log(`[dry-run] ✗ preflight: ${reason}`);
    if (reasons.includes('PR is draft')) out.log(`[dry-run] 선행: eln gh pr ready ${pr}`);
    if (reasons.length === 0) out.log('[dry-run] ✓ preflight: PR OPEN non-draft, matching PR/local HEAD and branch, clean worktree');
    if (reasons.length > 0) return 1;
    // A dry-run may inspect the remote tip but must not update refs, FETCH_HEAD, objects or PR labels.
    const readOnlyRun: CmdRunner = (command, args, options) => {
      if ((command === 'git' && /^(fetch|pull|push|merge|commit|checkout|switch|worktree|update-ref|reset|apply|am|rebase)$/u.test(args[0] ?? ''))
        || (command === 'gh' && args[0] === 'pr' && /^(edit|ready|merge|create|close|reopen)$/u.test(args[1] ?? ''))) {
        return { ok: false, out: '', err: 'dry-run forbids mutation' };
      }
      return run(command, args, options);
    };
    const base = (deps.resolveBase ?? resolveDeliverableBase)(readOnlyRun, cwd, opts.base);
    if (!base) { out.error('✗ base: 비교 base를 선택하지 못했습니다.'); return 1; }
    const ref = resolveRemoteBranchRef(readOnlyRun, cwd, base);
    const measuredBase = `refs/remotes/${ref.remote}/${ref.branch}`;
    const remoteTip = readOnlyRun('git', ['ls-remote', ref.remote, `refs/heads/${ref.branch}`], { cwd });
    const tip = remoteTip.ok ? remoteTip.out.trim().split(/\s+/u, 1)[0] : undefined;
    const localTip = readOnlyRun('git', ['rev-parse', '--verify', measuredBase], { cwd });
    if (!tip || !/^[a-f0-9]{40}$/iu.test(tip) || !localTip.ok || localTip.out.trim() !== tip) {
      out.error(`✗ overlap-preflight: ${base} 최신 SHA를 로컬에서 읽지 못했다. 읽기 전용 예행은 ref를 갱신하지 않는다.`);
      return 1;
    }
    const staged = stagedPaths(readOnlyRun, cwd);
    if (staged === null) {
      out.error('✗ overlap-preflight: PR 변경 파일을 읽지 못했다. 겹침을 미측정 상태로 둔다.');
      return 1;
    }
    const changed = readOnlyRun('git', ['diff', '--name-only', '--no-renames', `${measuredBase}...HEAD`], { cwd });
    if (!changed.ok) {
      out.error('✗ overlap-preflight: PR 변경 파일을 읽지 못했다. 겹침을 미측정 상태로 둔다.');
      return 1;
    }
    const changedPaths = unionPaths(staged.flatMap(({ path, originalPath }) => originalPath ? [path, originalPath] : [path]), parseNameOnlyList(changed.out));
    const landings = collectResolvedBaseLandings(readOnlyRun, cwd, DEFAULT_GRANULARITY_SINCE, measuredBase);
    if (landings === null) {
      out.error('✗ overlap-preflight: 최근 착지 조회가 실패했다. 겹침을 미측정 상태로 둔다.');
      return 1;
    }
    const overlappingLandings: string[] = [];
    const overlapFound = emitLandingOverlapAdvisory(readOnlyRun, cwd, measuredBase, changedPaths, out, overlappingLandings, landings);
    emitSiblingPrAdvisory(branch!, deps.listOpenPrs ?? (() => lookupOpenPrs(readOnlyRun, cwd)), out);
    if (overlapFound && !await verifyPinnedOverlapDecision({
      opts, deps, run: readOnlyRun, cwd, base, readFile, overlappingLandings,
      decision: 'unavailable', out, refuse: out.error,
    })) {
      out.log('[dry-run] Remaining landing gates, freeze and merge: UNMEASURED; no PR or git state changed.');
      return 1;
    }
    out.log(`[dry-run] ✓ overlap: ${overlapFound ? 'evidence accepted' : 'no recent overlapping landing'}`);
    out.log('[dry-run] Remaining landing gates, freeze and merge: UNMEASURED; no PR or git state changed.');
    return 0;
  }
  if (opts.overlapEvidence !== undefined && (!pinned || !opts.overlapEvidence.trim())) {
    out.error('✗ overlap-evidence: --overlap-evidence <file> 는 --pr ⊕ --expected-head 머리 고정 착지에서만 쓴다.');
    return 1;
  }
  let pinnedBranch: string | undefined;
  let pinnedUrl: string | undefined;
  const expectedHeavyBase = opts.heavyRemote ? resolveRemoteBranchRef(run, cwd, opts.base?.trim() || 'main').branch : undefined;
  if (opts.heavyRemote && !expectedHeavyBase) {
    out.error('✗ heavy-remote: PR base is unavailable. Landing is refused.');
    return 1;
  }
  if (pinned) {
    const pr = Number(opts.pr);
    if (!/^[1-9]\d*$/.test(opts.pr ?? '') || !Number.isSafeInteger(pr) || !/^[a-f0-9]{40}$/i.test(opts.expectedHead ?? '') || opts.hold) {
      out.error('✗ expected-head: --pr and --expected-head (full SHA) are required together without --hold');
      return 1;
    }
    const inspected = inspectPinnedPr(run, cwd, pr, opts.expectedHead!, expectedHeavyBase);
    if (!inspected.ok) {
      const baseReason = inspected.reasons.find((reason) => reason.startsWith('PR base'));
      refuse(baseReason
        ? `✗ heavy-remote: ${baseReason} — 재타기팅된 PR은 통과한 head/main 쌍이 아니다. 병합하지 않는다.`
        : '✗ expected-head: PR OPEN non-draft, matching local HEAD and clean worktree required', {
        isDraft: inspected.reasons.includes('PR is draft'),
      });
      return 1;
    }
    pinnedBranch = inspected.branch;
    pinnedUrl = inspected.url;
  }
  const resolveBase = deps.resolveBase ?? resolveDeliverableBase;
  const branch = (deps.currentBranch ?? liveCurrentBranch)(cwd);
  if (!branch || (pinned && branch !== pinnedBranch)) {
    const detail = pinned ? 'PR head branch와 현재 브랜치가 다릅니다.' : '현재 브랜치를 해석하지 못했습니다.';
    record('branch', false);
    refuse(`✗ branch: ${detail}`);
    return 1;
  }
  record('branch', true);
  out.log(`✓ branch: ${branch}`);

  const base = resolveBase(run, cwd, opts.base);
  if (!base) {
    const detail = '비교 base를 선택하지 못했습니다.';
    record('base', false);
    out.error(`✗ base: ${detail}`);
    return 1;
  }
  const baseTarget = remoteBaseTarget(run, cwd, base);
  const capability = remoteCapability(run, cwd, base, baseTarget);
  const baseOutput = baseLine(base, capability);
  record('base', baseOutput.ok, { capability });
  (baseOutput.ok ? out.log : out.error)(baseOutput.text);
  const hadTitle = opts.title !== undefined;
  const hasExplicitCommitMessage = opts.commitMessage !== undefined || opts.commitMessageFile !== undefined;
  const fallbackNotice = hasExplicitCommitMessage
    ? null
    : formatCommitMessageFallbackNotice({ branch, hasTitle: hadTitle });
  if (fallbackNotice) out.log(fallbackNotice);
  record('commit-message-fallback', true, { branch, hadTitle, emitted: fallbackNotice !== null });
  const recentAdvisoryShown = emitRecentLandingRateAdvisory(
    run,
    cwd,
    collectResolvedBaseLandings(run, cwd, DEFAULT_GRANULARITY_SINCE, base),
    out,
    deps.now,
  );

  // ⛔ local-path / no-remote 는 gh 가 원리상 못 한다. 이미 아는 자리에서 멈춘다.
  //    `other` 는 GitHub Enterprise 가 떨어지므로 막지 않는다 — gh 가 시도하게 둔다.
  if (capability === 'local-path' || capability === 'no-remote') return 1;

  // ⛔⭐⭐ 「현재 브랜치 == base」면 ***커밋 «전»에*** 멈춘다.
  //   📏 2026-08-12 실측(내가 밟았다): 브랜치 생성이 `index.lock` 으로 실패해 main 에 선 채로 이것을 쳤다.
  //     ⇒ `upsertPr` 이 «PR 을 못 만든다»고 거부했지만 그때는 ***이미 `add --all` + commit 이 main 에 얹힌 뒤***였고,
  //       그대로 push 돼 `chore: land main` 이라는 무의미한 커밋이 ***PR 흐름을 건너뛰고*** 들어갔다.
  //   🎯 ⇒ 📌 ***거부는 「할 수 없다」를 아는 «가장 이른» 자리에서 해야 한다*** — 부작용 뒤가 아니라.
  //   ⛔ base 는 `origin/main` 처럼 remote 표기일 수 있으므로 «접미»로 비교한다.
  const baseBranchName = base.includes('/') ? base.slice(base.lastIndexOf('/') + 1) : base;
  if (branch === base || branch === baseBranchName) {
    record('same-branch', false);
    out.error(`✗ same-branch: 현재 브랜치가 base 와 같다(${branch}) — 작업 브랜치로 옮긴 뒤 다시 치십시오. ⛔ 아무것도 커밋하지 않았습니다.`);
    return 1;
  }
  record('same-branch', true);

  // ⛔⭐ LAND-SCOPE-REVERT-GUARD — `upsertPr()` 의 `git add -A` 가 «PR 범위 밖» 되돌림까지
  //   그대로 커밋하는 것을 커밋 «전»에 막는다(2026-08-24 사고 원형: `git checkout <ref> -- <file>` 이
  //   index+worktree 를 되돌렸고 착지 커밋이 그 되돌림을 흡수했다). same-branch 가드와 같은 자리·같은 성격으로 거부한다.
  //   📏 판정: S = PR 범위(`base...HEAD`), T = 이번에 커밋될 작업트리/index 변경(추적 대상만 — untracked 는
  //     untracked-files 경고의 영역이다). T∖S 의 경로 p 가 `git diff --name-only <base> -- p` 로
  //     «차이 없음»이면 p 는 PR head 내용이 아니라 base 내용으로 되돌린 것이다 ⇒ 거부.
  //     diff 조회 실패는 fail-closed 로 착지를 막는다.
  {
    const scopeDiff = run('git', ['diff', '--name-only', '--no-renames', `${base}...HEAD`], { cwd });
    if (!scopeDiff.ok) {
      record('scope-revert-guard', false, { status: 'scope-diff-unreadable' });
      out.error('✗ scope-revert-guard: PR 범위(diff base...HEAD) 조회 실패 — 되돌림 검사를 못 했으므로 착지를 막습니다(fail-closed). ⛔ 아무것도 커밋하지 않았습니다.');
      return 1;
    }
    const prScope = new Set(scopeDiff.out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    const treeDiff = run('git', ['diff', '--name-only', 'HEAD'], { cwd });
    if (!treeDiff.ok) {
      record('scope-revert-guard', false, { status: 'tree-diff-unreadable' });
      out.error('✗ scope-revert-guard: 작업트리 변경(diff HEAD) 조회 실패 — 되돌림 검사를 못 했으므로 착지를 막습니다(fail-closed). ⛔ 아무것도 커밋하지 않았습니다.');
      return 1;
    }
    const candidatePaths = new Set(treeDiff.out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    for (const entry of stagedPaths(run, cwd) ?? []) {
      if (entry.xy === '??') continue; // 추적되지 않던 파일은 되돌림이 아니다 — untracked-files 경고가 따로 잡는다.
      candidatePaths.add(entry.path);
      if (entry.originalPath) candidatePaths.add(entry.originalPath);
    }
    const revertedPaths: string[] = [];
    for (const path of candidatePaths) {
      if (prScope.has(path)) continue;
      const againstBase = run('git', ['diff', '--name-only', '--no-renames', base, '--', path], { cwd });
      if (!againstBase.ok) {
        record('scope-revert-guard', false, { status: 'path-diff-unreadable', path });
        out.error(`✗ scope-revert-guard: 경로 ${path} 의 base 대비 diff 조회 실패 — 되돌림 검사를 못 했으므로 착지를 막습니다(fail-closed). ⛔ 아무것도 커밋하지 않았습니다.`);
        return 1;
      }
      // 차이 없음 = 트리/index 내용이 base 커밋 내용 그대로다 — PR head 내용을 되돌린 형태.
      if (againstBase.out.trim() === '') revertedPaths.push(path);
    }
    if (revertedPaths.length > 0) {
      record('scope-revert-guard', false, { paths: revertedPaths });
      out.error(`✗ scope-revert-guard: PR 범위 밖 경로를 base 내용으로 되돌린 것이 이번 커밋에 포함됩니다 — ${revertedPaths.join('; ')}. 작업트리/index 를 PR head 내용으로 복원한 뒤 다시 치십시오. ⛔ 아무것도 커밋하지 않았습니다.`);
      return 1;
    }
    record('scope-revert-guard', true, { candidatePathCount: candidatePaths.size, scopePathCount: prScope.size });
  }

  // `upsertPr()` performs `git add -A`; observe every path it would stage before that write.
  let activeRunConflicts: Array<{ path: string; runIds: string[] }> = [];
  const staged = stagedPaths(run, cwd);
  if (staged === null) {
    record('active-run-files', false, { status: 'staging-paths-unreadable' });
    out.error('✗ active-run-files: 전체 스테이징 대상 조회 실패. 도는 런 파일 위험 검사를 수행하지 못한 채 계속합니다.');
  } else {
    const stagedPaths = [...new Set(staged.flatMap(({ path, originalPath }) => originalPath ? [path, originalPath] : [path]))];
    const untrackedPaths = [...new Set(staged.filter(({ xy }) => xy === '??').map(({ path }) => path))];
    if (untrackedPaths.length > 0) {
      record('untracked-files', true, { count: untrackedPaths.length, paths: untrackedPaths });
      out.error(`⚠ untracked-files: 전체 스테이징에 추적되지 않던 파일 ${untrackedPaths.length}개가 포함됩니다 — ${untrackedPaths.join('; ')}.`);

      // ⛔⭐ 그 경고는 「담아야 할 새 파일」과 「담으면 안 되는 남의 산출물」을 «같은 값»으로 낸다.
      //   🩸 실측(2026-09-07): 자식의 계획 문서(`내부 문서 `RFC-write-plan-*``)가 «남의 PR»에 딸려 온 일이
      //      하루 «여섯» 번 났고(#15874 #15875 #15878 #15879 #15883 #15901),
      //      어제 것은 ***main 에 이미 착지했다***(#15735 — 그 PR 제목과 완전히 무관하다).
      //   ⇒ 그 부분집합을 «따로» 세어 이름을 댄다. ⛔ 막지는 «않는다» — 위 경고와 같은 성질이다
      //     (정당한 경우가 있다: 그 문서를 «고치는» PR).
      const ungroundedPlanArtifacts = untrackedPaths.filter((path) => {
        try {
          // ⛔⭐ `git status` 는 `{ cwd }` 로 돌아 «그 워크트리 기준 상대 경로»를 낸다.
          //   ⇒ `readFile(path)` 는 «프로세스 CWD» 에서 읽으므로 `--cwd` 를 쓰면 ***조용히 못 읽고***
          //     이 검사가 «없는 것처럼» 통과한다(무인 리뷰가 잡았다). 대상 트리에 결박한다.
          return planArtifactBodyDeclaresCreatedWithoutGoalOrGrounding({ body: readFile(resolve(cwd, path)) });
        } catch {
          return false; // 못 읽으면 «아니다»로 접지 않고 조용히 넘긴다 — 이 검사가 착지를 막지 않는다
        }
      });
      if (ungroundedPlanArtifacts.length > 0) {
        // ⛔⭐ 문면은 ***자가 «실제로 본 것»만*** 말한다 — 무인 리뷰 2차가 잡았다.
        //   🩸 앞 판은 「골이 `write a plan` 뿐이었고 조사 재료가 제공되지 않았다」고 «단언»했는데,
        //     이 자는 그것을 «증명하지 못한다». 리뷰가 준 반례를 눌러 확인했다:
        //     "`write a plan` 외 구현도 요청됐지만 historian 재료는 제공되지 않았다" → ***매치된다***.
        //   ⇒ 자를 더 좁히면 실물 변형(여섯 종)을 놓친다 ⇒ ***출력을 근거 수준으로 낮춘다.***
        record('ungrounded-plan-artifacts', true, {
          count: ungroundedPlanArtifacts.length,
          paths: ungroundedPlanArtifacts,
          evidence: 'body has `write a plan` followed by 제공되지 않았다 in one sentence unit (heuristic; not proof of goallessness)',
        });
        out.error(
          `⚠ ungrounded-plan-artifacts: 그중 ${ungroundedPlanArtifacts.length}개의 본문에 `
            + '「`write a plan`」 과 「제공되지 않았다」가 ***한 문장 안에 그 순서로*** 있습니다 — '
            + `${ungroundedPlanArtifacts.join('; ')}. `
            + '⛔ 자식의 계획 산출물이 딸려 온 형태일 수 있습니다 — 이 골의 것이 맞는지 «읽어» 확인하십시오'
            + '(휴리스틱이라 단정하지 않고, 막지도 않습니다).',
        );
      }
    }
    try {
      const query = unfinishedRunQuery((deps.listUnfinishedRuns ?? (() => queryFederatedUnfinishedRunLedgers({ includeTest: true })))());
      const failures = unfinishedRunLookupFailures(query);
      const lookupComplete = !hasUnfinishedRunLookupFailures(query);
      const conflicts = activeRunFileConflicts(cwd, stagedPaths, query.entries);
      let observation: Record<string, unknown>;
      let runningRunObservationComplete: boolean;
      let conflictStatuses: Array<{ path: string; runIds: Array<{ runId: string; status: string }> }>;
      try {
        const running = (deps.queryRunningRuns ?? (() => queryRunningRuns({ includeTest: true, caller: 'pr-land' })))();
        const summary = runningRunObservation(running, query.entries.length);
        const statusFor = summary.statusFor as (runId: string) => string;
        observation = { ...summary };
        delete observation.statusFor;
        runningRunObservationComplete = !observation.runningRunObservationIncomplete;
        conflictStatuses = conflictRunStatuses(conflicts, statusFor);
        if (!runningRunObservationComplete) {
          out.error(`⚠ active-run-files: 실제 도는 런 관측이 불완전합니다 (unreadableLedgers=${observation.runningRunUnreadableLedgerCount}, unreadableLedgerDirectoryAccesses=${observation.runningRunUnreadableLedgerDirectoryAccessCount}, indeterminateLedgerDirectories=${observation.runningRunIndeterminateLedgerDirectoryCount}, unreadablePtyRoots=${(observation.runningRunUnreadablePtyRoots as readonly string[]).join(',') || 'none'}). 관측된 도는 런 수와 완전히 측정된 0건을 구분해 미완 런 겹침 검사를 유지합니다.`);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        observation = { unfinishedRunCount: query.entries.length, runningRunObservation: 'unavailable', runningRunObservationDetail: detail };
        runningRunObservationComplete = false;
        conflictStatuses = conflictRunStatuses(conflicts, () => 'unassessed');
        out.error(`⚠ active-run-files: 실제 도는 런 관측 실패 (${detail}). 도는 런 0건과 구분해 미완 런 겹침 경고를 유지합니다.`);
      }
      const activeRunLookupComplete = lookupComplete && runningRunObservationComplete;
      const observationStatus = activeRunLookupComplete
        ? 'complete'
        : !lookupComplete && !runningRunObservationComplete
          ? 'unfinished-runs-and-running-observation-partial'
          : !lookupComplete
            ? 'unfinished-runs-partial'
            : observation.runningRunObservation === 'unavailable'
              ? 'running-runs-unavailable'
              : 'running-runs-partial';
      record('active-run-files', activeRunLookupComplete, {
        status: observationStatus,
        unfinishedRunLookupComplete: lookupComplete,
        runningRunObservationComplete,
        stagedPathCount: stagedPaths.length,
        untrackedPathCount: untrackedPaths.length,
        untrackedPaths,
        conflictCount: conflicts.length,
        conflicts,
        conflictStatuses,
        ...observation,
        ...failures,
      });
      if (!lookupComplete) {
        out.error(`⚠ active-run-files: 도는 런 조회가 불완전합니다 (unreadableLedgerDirectories=${failures.unreadableLedgerDirectoryCount}, missingDirectories=${failures.missingLedgerDirectoryCount}, unreadableDirectories=${failures.unreadableLedgerDirectoryAccessCount}, indeterminateDirectories=${failures.indeterminateLedgerDirectoryCount}, unreadableLedgers=${failures.unreadableLedgerCount}). 도는 런 없음과 구분해 계속합니다.`);
      }
      if (conflicts.length > 0) {
        activeRunConflicts = conflicts;
        const observed = observation.runningRunObservation === 'unavailable'
          ? '실제 도는 런은 측정하지 못했습니다'
          : runningRunObservationComplete
            ? `미완 런 ${observation.unfinishedRunCount}건 중 실제 도는 런 ${observation.runningRunCount}건 (countedStatuses=${(observation.countedStatuses as readonly string[]).join(',')})`
            : `미완 런 ${observation.unfinishedRunCount}건 중 관측된 실제 도는 런 ${observation.runningRunCount}건 (조회 불완전; countedStatuses=${(observation.countedStatuses as readonly string[]).join(',')})`;
        const conflictDetail = conflicts.map(({ path, runIds }) => `${path} (runId=${runIds.join(',')})`).join('; ');
        const statusDetail = conflictStatuses.map(({ path, runIds }) => `${path} (${renderConflictRunIds(runIds)}`).join('; ');
        out.error(`⚠ active-run-files: 전체 스테이징에 미완 런 겹침 파일 ${conflicts.length}개가 포함됩니다 — ${observed}; ${conflictDetail}; statuses=${statusDetail}.`);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      record('active-run-files', false, { status: 'unfinished-runs-unreadable', detail });
      out.error(`✗ active-run-files: 도는 런 조회 실패 (${detail}). 도는 런 없음과 구분해 계속합니다.`);
    }
  }

  const rawDeletionDominant = deletionDominantFiles(run, cwd);
  if (rawDeletionDominant && rawDeletionDominant.length > 0) {
    let deletionDominant = rawDeletionDominant;
    const vb = require('./pr-land-version-bump.js') as typeof import('./pr-land-version-bump.js');
    const vbPolicy = vb.loadVersionBumpPolicy(cwd) ?? vb.loadVersionBumpPolicy();
    const exemptCandidates = vbPolicy?.landExemptions?.deletionDominantFiles ?? [];
    if (vbPolicy && exemptCandidates.length > 0 && rawDeletionDominant.some(({ path }) => exemptCandidates.includes(path))) {
      const worktreeDiff = run('git', ['diff', '-U0', 'HEAD'], { cwd });
      const diffText = worktreeDiff.ok && worktreeDiff.out.trim()
        ? worktreeDiff.out
        : (() => { const d = run('git', ['diff', '-U0', `${base}...HEAD`], { cwd }); return d.ok ? d.out : ''; })();
      const candidateTitle = title?.trim() || commitMessage?.trim().split('\n', 1)[0]?.trim() || undefined;
      const verdict = vb.isReleaseDevBumpPrIdentity({ diff: diffText, branch, title: candidateTitle }, vbPolicy);
      if (verdict.ok && verdict.exemptDeletionDominantFiles.length > 0) {
        const exemptSet = new Set(verdict.exemptDeletionDominantFiles);
        const exempted = rawDeletionDominant.filter(({ path }) => exemptSet.has(path));
        deletionDominant = rawDeletionDominant.filter(({ path }) => !exemptSet.has(path));
        if (exempted.length > 0) {
          const exemptDetail = exempted.map(({ path, added, deleted }) => `${path} (+${added}/-${deleted})`).join('; ');
          record('deletion-dominant-files', true, {
            count: deletionDominant.length,
            files: deletionDominant,
            exempted: exempted.map(({ path }) => path),
            policy: 'graphs/policies/review-exempt.yaml',
          });
          out.log(`✓ deletion-dominant-files: version-dev-bump PR 신원 면제 — ${exemptDetail} (graphs/policies/review-exempt.yaml).`);
        }
      }
    }
    if (deletionDominant.length > 0) {
      const detail = deletionDominant.map(({ path, added, deleted }) => `${path} (+${added}/-${deleted})`).join('; ');
      record('deletion-dominant-files', true, {
        count: deletionDominant.length,
        files: deletionDominant,
      });
      out.error(`⚠ deletion-dominant-files: 삭제가 추가보다 많은 파일 ${deletionDominant.length}개 — ${detail}.`);
    }
  }

  // ⛔⭐ 제목 기본값은 «이 브랜치가 «더한» 마지막 커밋»에서만 온다.
  //   📏 2026-08-11 실측(내가 만든 결함): `git log -1` 만 쓰면 브랜치에 «자기 커밋이 없을 때»
  //     base 의 마지막 커밋 제목을 집어 ***전혀 다른 PR 의 제목***이 붙는다.
  //     실물 `#8300` — 하니스 재점화 PR 에 `[S] docs: FINDING §6d …(#8297)` 이 붙었다.
  //     (그 창에서 `git commit` 이 `index.lock` 으로 실패했고, `pr land` 가 그것을 흡수해 커밋했다.)
  //   ⇒ 📌 `<base>..HEAD` 로 범위를 좁히고, 비면 ***지어내지 않고*** `Land <branch>` 로 되돌아간다.
  //     ⛔ 「없음」을 「남의 제목」으로 채우지 않는다.
  if (opts.title === undefined && opts.titleFile === undefined) {
    const commitTitle = run('git', ['log', '-1', '--format=%s', `${base}..HEAD`], { cwd });
    if (commitTitle.ok && commitTitle.out.trim()) title = commitTitle.out.trim();
    // ⛔⭐⭐⭐⭐ **아직 커밋이 «없을» 때 — `--commit-message` 가 바로 그 제목이다**(2026-08-19 · 대표 지적).
    //
    // 🚨 실측한 결함: 위 조회는 커밋을 만들기 ***«전»***에 돈다. 그런데 가장 흔한 사용 형태는
    //   ***「미커밋 변경 ⊕ `--commit-message`」***다(작업 트리에서 바로 착지). 그 경로에서는
    //   `<base>..HEAD` 가 ***언제나 비어*** 있어 제목이 ***원리상 절대 안 잡히고*** `Land <branch>` 로 떨어졌다.
    //   📏 그 결과: 2026-08-17 18:46 부터 이틀간 ***156건***이 `Land <브랜치>` 제목 ⊕ 34자 플레이스홀더 본문으로
    //     들어갔다(두 세션 «모두» 밟았다). 같은 시각 하니스가 연 PR 은 본문이 22,741자였다.
    // ⭐ 이것은 ***「지어내기」가 아니다*** — `--commit-message` 는 ***곧 그 커밋의 제목이 될 문자열***이다.
    //   위 주석이 금지한 것은 「«남의» 커밋 제목을 집는 것」이고, 이건 «이 착지 자신의» 문면이다.
    //
    // 🚨🆕 **그리고 커밋이 «이미 있어도» 명시된 `--commit-message` 가 이긴다**(2026-08-28 실측).
    //   위 `git log -1` 이 «먼저» 돌아 브랜치의 마지막 커밋 제목을 집는다. 그런데 워크트리에서
    //   자식 뼈대를 이어받아 마감할 때는 «작업 커밋»(예: `wip`)이 이미 있고,
    //   그 경로에서 `--commit-message` 가 ***통째로 무시***됐다.
    //   📏 그래서 `wip (#13841)` 이 main 에 들어갔다 — 소스 3파일을 바꾼 착지인데 제목이 `wip` 이다.
    //   ⭐ 명시된 `--commit-message` 는 ***이 착지에 대한 사람의 «선언»***이므로 이전 작업 커밋보다 세다.
    //   ⛔ 명시가 «없을» 때는 지금처럼 커밋 제목을 쓴다 — 그건 「남의 문면」이 아니라 이 브랜치의 것이다.
    if (commitMessage?.trim()) {
      title = commitMessage.trim().split('\n', 1)[0]!.trim();
    }
  }

  const readPrBaseRepository = (): string | undefined => {
    if (!opts.heavyRemote || opts.pr === undefined) return undefined;
    const result = run('gh', ['pr', 'view', String(opts.pr), '--json', 'url'], { cwd });
    if (!result.ok) return undefined;
    try {
      const value = JSON.parse(result.out) as { url?: unknown };
      const match = typeof value.url === 'string'
        ? /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/\d+\/?$/iu.exec(value.url)
        : null;
      return match?.[1];
    } catch { return undefined; }
  };
  const currentMain = (): string | undefined => {
    // Pin the target repository branch. HQ origin may be the PR author's fork and
    // must not decide whether the base-repository branch is current.
    if (opts.heavyRemote) {
      const baseRepository = readPrBaseRepository();
      if (!baseRepository) return undefined;
      const remote = run('gh', ['api', `repos/${baseRepository}/git/ref/heads/${expectedHeavyBase!.split('/').map(encodeURIComponent).join('/')}`, '--jq', '.object.sha'], { cwd });
      const sha = remote.ok ? remote.out.trim() : '';
      return /^[a-f0-9]{40}$/iu.test(sha) ? sha : undefined;
    }
    // The legacy measured path names the remote's current tip, not a stale tracking ref.
    const fetched = run('git', ['fetch', '--quiet', 'origin', 'main'], { cwd });
    if (!fetched.ok) return undefined;
    const tip = run('git', ['rev-parse', '--verify', 'origin/main'], { cwd });
    return tip.ok && /^[a-f0-9]{40}$/i.test(tip.out.trim()) ? tip.out.trim() : undefined;
  };
  const currentPinnedBase = (): string | undefined => {
    if (opts.heavyRemote) return currentMain();
    const ref = resolveRemoteBranchRef(run, cwd, base);
    const fetched = run('git', ['fetch', '--quiet', ref.remote, ref.branch], { cwd });
    if (!fetched.ok) return undefined;
    const tip = run('git', ['rev-parse', '--verify', `${ref.remote}/${ref.branch}`], { cwd });
    return tip.ok && /^[a-f0-9]{40}$/i.test(tip.out.trim()) ? tip.out.trim() : undefined;
  };
  let overlapCheckedBase: string | undefined;
  if (pinned) {
    overlapCheckedBase = currentPinnedBase();
    if (!overlapCheckedBase) {
      out.error(`✗ overlap-preflight: ${base} 최신 SHA를 가져오지 못했다. 겹침 조상을 판정하지 않고 착지하지 않는다.`);
      return 1;
    }
  }
  // Pinned landings reject a known non-ancestor before local or remote heavy gates.
  // Unpinned landings keep their existing gate and advisory order.
  const initialChangedPaths = pinned ? currentChangePaths(run, cwd, staged, base, out, true) : [];
  if (initialChangedPaths === null) {
    out.error('✗ overlap-preflight: PR 변경 파일을 읽지 못했다. 겹침을 미측정 상태로 두고 무거운 게이트를 시작하지 않는다.');
    return 1;
  }
  let changedPaths: string[] = initialChangedPaths;
  let hold = !!opts.hold;
  const checkOverlap = async (): Promise<number | undefined> => {
    const overlappingLandings: string[] = [];
    const overlapFound = emitLandingOverlapAdvisory(run, cwd, base, changedPaths, out, overlappingLandings);
    const siblingFound = emitSiblingPrAdvisory(
      branch,
      deps.listOpenPrs ?? (() => lookupOpenPrs(run, cwd)),
      out,
    );
    const advisoryShown = recentAdvisoryShown || overlapFound || siblingFound;
    const reason = opts.landReason;
    const landReasonNotice = formatLandReasonNotice({ reason, advisoryShown });
    if (landReasonNotice) out.log(landReasonNotice);
    record('land-reason', true, {
      advisoryShown,
      hasReason: !!reason,
      reasonLength: reason ? codePointLength(reason) : 0,
      reasonLengthUnit: 'codepoint',
    });
    let overlapDecision: OverlapLandingDecision | undefined;
    if (overlapFound && !opts.hold && !opts.dryRun) {
      overlapDecision = await (deps.decideOverlapLanding ?? (() => decideOverlapLanding({
        isInteractive: deps.isInteractive,
        requestConfirmation: deps.requestConfirmation,
        channels: deps.overlapConfirmChannels,
        timeoutMs: deps.overlapConfirmTimeoutMs,
      })))();
      record('overlap-decision', true, {
        outcome: overlapDecision.outcome,
        channel: overlapDecision.channel,
        interactive: overlapDecision.interactive,
      });
    }
    hold = !!opts.hold || overlapDecision?.outcome === 'user-hold';
    if (pinned && !await verifyPinnedOverlapDecision({ opts, deps, run, cwd, base, readFile, overlappingLandings, decision: overlapDecision?.outcome, out, refuse })) return 1;
    return undefined;
  };
  if (pinned && (await checkOverlap()) !== undefined) return 1;


  const readLoad = deps.loadavg ?? loadavg;
  // gh pr merge pins only the PR head. A long gate — and the UNKNOWN merge wait — can
  // outlive the base it measured, so re-read origin/main after every gate and rerun until
  // the pair is stable. The bound fails closed; it is not an atomic base pin GitHub does not expose.
  const HEAVY_BASE_STABILITY_RETRIES = 3;
  let heavyInterferenceMeasured: boolean | null = null;
  let heavyGateHost: string | undefined;
  const heavyGate = async (main: string, phase: 'initial' | 'late-recheck' | 'post-merge'): Promise<HeavyRemoteResult | undefined> => {
    const before = readLoad();
    const started = Date.now();
    const ensureHeavyRemote = deps.runHeavyRemote ?? (await import('./pr-land-heavy-remote.js')).ensurePrLandHeavyRemote;
    const verdict = ensureHeavyRemote({
      pr: Number(opts.pr), head: opts.expectedHead!, main, repo: cwd,
    });
    if (verdict.ok) {
      heavyGateHost = verdict.host;
      heavyInterferenceMeasured = verdict.interferenceMeasured ?? null;
      if (heavyInterferenceMeasured === false) out.error(`⚠ test-interference-gate: ${verdict.host ?? 'remote'} 검사 미측정 — 경고 전용이므로 착지는 계속한다.`);
      if (heavyInterferenceMeasured === null) out.error(`⚠ test-interference-gate: ${verdict.host ?? 'remote'} 검사 상태 미상 — 경고 전용이므로 착지는 계속한다.`);
    }
    const after = readLoad();
    // One paired observation per gate, including a late rerun after main moved.
    // These are the local mbp loads around the remote call, not a load sample from the selected host.
    debug.log('pr.land', 'heavy-remote-load', {
      pr: Number(opts.pr), head: opts.expectedHead, main, host: verdict.host ?? null, attemptedHost: verdict.attemptedHost ?? null, phase,
      elapsedMs: Math.max(0, Date.now() - started), gateElapsedMs: verdict.elapsedMs,
      mbpLoad1Before: before[0], mbpLoad5Before: before[1],
      mbpLoad1After: after[0], mbpLoad5After: after[1],
      source: verdict.source, ok: verdict.ok,
    });
    record('heavy-remote', verdict.ok, {
      host: verdict.host ?? null, attemptedHost: verdict.attemptedHost ?? null, head: opts.expectedHead, main, phase, source: verdict.source,
      elapsedMs: verdict.elapsedMs, reason: verdict.reason, rootPlan: verdict.rootPlan ?? null,
    });
    stage(`heavy-remote-${phase}`, started, verdict.ok, { head: opts.expectedHead, main, source: verdict.source });
    return verdict;
  };
  let verifiedHeavyBase: string | undefined;
  if (opts.heavyRemote) {
    const main = overlapCheckedBase!;
    const verdict = await heavyGate(main, 'initial');
    if (!verdict?.ok) {
      const typecheckDrift = verdict?.typecheckDrift;
      refuseDirect(`✗ heavy-remote: 원격 게이트 ${verdict?.reason ?? 'unmeasured'} — 로컬 게이트로 폴백하지 않는다.`,
        typecheckDrift ? { typecheckDrift } : {});
      return 1;
    }
    verifiedHeavyBase = main;
    out.log(`✓ heavy-remote: host=${verdict.host ?? 'unknown'} head=${opts.expectedHead!.slice(0, 12)} main=${main.slice(0, 12)} source=${verdict.source} elapsed=${verdict.elapsedMs}ms`);
    out.log(`✓ typecheck-roots: ${JSON.stringify(verdict.rootPlan ?? { mode: 'not-applicable', roots: null, promoted: false, reason: 'no-root-plan-in-gate-output' })}`);
    // Existing tests inject the heavy gate and keep their earlier path. Production and
    // remote-Git integration tests cross this boundary before any merge admission.
    if (opts.heavyRemote) {
      const source = run('gh', ['pr', 'view', String(opts.pr), '--json', 'headRefOid,headRefName,headRepository,headRepositoryOwner'], { cwd });
      let repo = '';
      try {
        const value = JSON.parse(source.out) as { headRefOid?: string; headRefName?: string;
          headRepository?: { name?: string }; headRepositoryOwner?: { login?: string } };
        if (source.ok && value.headRefOid?.toLowerCase() === opts.expectedHead!.toLowerCase()
          && value.headRefName === pinnedBranch && value.headRepository?.name && value.headRepositoryOwner?.login) {
          repo = `${value.headRepositoryOwner.login}/${value.headRepository.name}`;
        }
      } catch { /* Unreadable source identity is a refusal, never a local fallback. */ }
      const baseRepository = readPrBaseRepository() ?? '';
      if (!repo || !baseRepository || !verdict.host) {
        refuseDirect('✗ remote-git: PR base/source repository or selected host unmeasured — no local fallback.');
        return 1;
      }
      const input: PrLandRemoteGitInput = { pr: Number(opts.pr), repository: repo, baseRepository,
        headRef: `refs/heads/${pinnedBranch}`, baseRef: expectedHeavyBase, head: opts.expectedHead!, main,
        host: verdict.host, cwd };
      const result = (deps.runRemoteGit ?? ((value) => runPrLandRemoteGit(value, {
        run, observe: (event, data) => debug.log('pr.land', event, data),
      })))(input);
      record('remote-git', result.ok, { pr: Number(opts.pr), host: verdict.host, head: opts.expectedHead,
        main, reason: result.ok ? null : result.reason });
      if (!result.ok || result.resultHead.toLowerCase() !== opts.expectedHead!.toLowerCase()) {
        refuseDirect(`✗ remote-git: ${result.ok ? 'result-head-mismatch' : result.reason} — no local fallback.`);
        return 1;
      }
      out.log(`✓ remote-git: host=${result.host} head=${result.resultHead.slice(0, 12)} · authenticated GitHub API source-ref check matched`);
    }
    if (opts.heavyOnPodShadow) {
      const { runHeavyOnPodShadow } = await import('./pr-land-pod-shadow.js');
      const warmReuse = await import('../task-orchestrator/surfaces/warm-reuse-evidence.js');
      await runHeavyOnPodShadow({
        enabled: true, pr: Number(opts.pr), head: opts.expectedHead!,
        local: { measured: verdict.rootPlan != null, ok: verdict.ok, rootPlan: verdict.rootPlan ?? null },
        runPod: async () => {
          const runPod = deps.runLandingPodShadow ?? (await import('./pr-land-pod-shadow-job.js')).runLandingPodShadowJob;
          return runPod({ pr: Number(opts.pr), repo: cwd, host: verdict.host ?? '', head: opts.expectedHead!, main });
        },
        log: (category, event, data) => debug.log(category, event, { ...data, main, phase: 'initial' }),
        warn: (message) => out.error(`⚠ heavy-on-pod-shadow: ${message}`),
        onShadow: ({ pod, agree }) => {
          const shadow = pod && typeof pod === 'object' ? pod as LandingPodShadowVerdict : undefined;
          const warm = shadow?.warmEvidence;
          warmReuse.recordWarmReuseComparison({ consumer: 'land', pr: Number(opts.pr), head: opts.expectedHead!, main,
            ...(warm ? { lease: { ...warm, agree: warm.agree && agree } } : {}),
            comparison: { reason: warm ? (warm.agree && agree ? 'match' : 'mismatch')
              : shadow?.warmReason ?? 'warm-shadow-unmeasured' },
            finalized: !!warm, reason: shadow?.warmReason });
        },
      });
    }
  }
  // Call immediately before the first mergePrOutcome and again before every UNKNOWN retry.
  // A move during the wait is the same race as a move during the gate: rerun or fail closed.
  // gh merge pins the head only. A retargeted PR would land on a branch the heavy gate never measured.
  // Unreadable baseRefName is not "main". Normal pr land (no --heavy-remote) does not use this check.
  const confirmHeavyPrBase = async (): Promise<number | undefined> => {
    if (!opts.heavyRemote) return undefined;
    const baseRead = await readPrBaseNameWithRetry({
      pr: String(opts.pr), cwd, run,
      sleep: deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
      onUnreadable: (attempt, stderr) => {
        if (stderr?.trim()) out.error(`⚠ heavy-remote: gh pr view base read attempt ${attempt}/3 stderr: ${stderr.trim()}`);
      },
    });
    const baseName = baseRead.baseRefName;
    record('heavy-remote-pr-base-read', baseName !== null, {
      pr: Number(opts.pr), baseRefName: baseName, attempts: baseRead.attempts,
    });
    if (baseName === null) {
      record('heavy-remote-pr-base', false, { pr: Number(opts.pr), baseRefName: null, attempts: baseRead.attempts, reason: 'unreadable' });
      refuseDirect(`✗ heavy-remote: PR base 조회 불가 (${baseRead.attempts}회) — 통과한 head/main 쌍을 확인하지 못했다. 병합하지 않는다.`);
      return 1;
    }
    if (baseName !== expectedHeavyBase) {
      record('heavy-remote-pr-base', false, { pr: Number(opts.pr), baseRefName: baseName, attempts: baseRead.attempts, reason: 'non-main' });
      refuseDirect(`✗ heavy-remote: PR base=${baseName} ≠ ${expectedHeavyBase} — 재타기팅된 PR은 통과한 head/main 쌍이 아니다. 병합하지 않는다.`);
      return 1;
    }
    return undefined;
  };
  const recheckOverlapAtBase = async (currentBase: string): Promise<number | undefined> => {
    if (currentBase === overlapCheckedBase) return undefined;
    const refreshedPaths = currentChangePaths(run, cwd, staged, base, out, true);
    if (refreshedPaths === null) {
      out.error('✗ overlap-preflight: 움직인 base의 PR 변경 파일을 읽지 못했다. 재게이트하지 않는다.');
      return 1;
    }
    changedPaths = refreshedPaths;
    const refused = await checkOverlap();
    if (refused !== undefined) return refused;
    overlapCheckedBase = currentBase;
    return undefined;
  };
  const confirmHeavyBaseStable = async (): Promise<number | undefined> => {
    if (!opts.heavyRemote) return undefined;
    const retargeted = await confirmHeavyPrBase();
    if (retargeted !== undefined) return retargeted;
    let stable = false;
    for (let attempt = 0; attempt <= HEAVY_BASE_STABILITY_RETRIES; attempt += 1) {
      const main = currentMain();
      if (!main) { out.error('✗ heavy-remote: 병합 직전 origin/main SHA를 읽지 못했다.'); return 1; }
      if (main.toLowerCase() === verifiedHeavyBase?.toLowerCase()) { stable = true; break; }
      if (attempt === HEAVY_BASE_STABILITY_RETRIES) break;
      // A new overlap can deterministically refuse this head. Check the new base
      // before spending another remote gate on a pair that cannot land.
      const staleOverlap = await recheckOverlapAtBase(main);
      if (staleOverlap !== undefined) return staleOverlap;
      const verdict = await heavyGate(main, 'late-recheck');
      if (!verdict?.ok) {
        refuseDirect(`✗ heavy-remote: 병합 직전 원격 게이트 ${verdict?.reason ?? 'unmeasured'} — 로컬 게이트로 폴백하지 않는다.`);
        return 1;
      }
      verifiedHeavyBase = main;
      out.log(`✓ heavy-remote: merge-pair head=${opts.expectedHead!.slice(0, 12)} main=${main.slice(0, 12)} source=${verdict.source}`);
    }
    if (!stable) {
      out.error('✗ heavy-remote: origin/main 이 게이트 동안 계속 움직여 통과한 head/main 쌍으로 병합할 수 없다.');
      return 1;
    }
    // A late regate can take minutes. Re-read baseRefName after that wait and before success:
    // the pre-loop check is stale if the PR was retargeted while origin/main was being remeasured.
    const retargetedAfter = await confirmHeavyPrBase();
    if (retargetedAfter !== undefined) return retargetedAfter;
    return undefined;
  };
  const confirmPinnedOverlapFresh = async (): Promise<number | undefined> => {
    if (!pinned) return undefined;
    if (opts.heavyRemote) {
      const latestMain = currentMain();
      if (!latestMain) { out.error('✗ heavy-remote: 병합 직전 main SHA 재조회 실패.'); return 1; }
      if (latestMain.toLowerCase() !== verifiedHeavyBase?.toLowerCase()) {
        const remeasured = await confirmHeavyBaseStable();
        if (remeasured !== undefined) return remeasured;
      }
    }
    const currentBase = opts.heavyRemote ? verifiedHeavyBase : currentPinnedBase();
    if (!currentBase) {
      out.error(`✗ overlap-preflight: 병합 직전 ${base} 최신 SHA를 가져오지 못했다.`);
      return 1;
    }
    const measuredBase = overlapCheckedBase;
    const overlap = await recheckOverlapAtBase(currentBase);
    if (overlap !== undefined) return overlap;
    if (!opts.heavyRemote && measuredBase !== currentBase) {
      const recheckOut = { log: (message: string) => out.log(message), error: (message: string) => out.error(message) };
      const gate = () => deps.runTypecheckGate
        ? deps.runTypecheckGate(recheckOut)
        : runPrLandTypecheckGate(recheckOut, cwd, { host: deps.hostName?.() ?? hostname(), baseRef: currentBase });
      const result = opts.pr && opts.expectedHead && (!deps.runTypecheckGate || deps.typecheckReceiptDir)
        ? runPrLandTypecheckWithReceipt({ pr: Number(opts.pr), head: opts.expectedHead, base: currentBase,
          cwd, changedPaths, host: deps.hostName?.() ?? hostname(), receiptDir: deps.typecheckReceiptDir }, gate)
        : { ok: gate(), source: 'gate' as const };
      record('typecheck-base-recheck', result.ok, { head: opts.expectedHead, base: currentBase, source: result.source });
      if (!result.ok) {
        out.error('✗ typecheck: moved base requires a fresh changed-tsc, TSC and ratchet pass.');
        return 1;
      }
      out.log(`✓ typecheck: moved base ${currentBase.slice(0, 12)} ${result.source === 'receipt' ? 'exact receipt reused' : 'remeasured'}.`);
    }
    return undefined;
  };
  // The production gate must receive this land invocation's --cwd, never the launching shell's cwd.
  const typecheckOutput: string[] = [];
  const typecheckOut = {
    log: (message: string) => { typecheckOutput.push(message); out.log(message); },
    error: (message: string) => { typecheckOutput.push(message); out.error(message); },
  };
  const hostName = deps.hostName?.() ?? hostname();
  const measureTypecheck = (baseSha?: string) => deps.runTypecheckGate
    ? deps.runTypecheckGate(typecheckOut)
    : runPrLandTypecheckGate(typecheckOut, cwd, { host: hostName, baseRef: baseSha });
  const receiptInput = pinned && !opts.heavyRemote && opts.pr && opts.expectedHead && overlapCheckedBase
    && (!deps.runTypecheckGate || deps.typecheckReceiptDir)
    ? { pr: Number(opts.pr), head: opts.expectedHead, base: overlapCheckedBase, cwd,
      changedPaths, host: hostName, receiptDir: deps.typecheckReceiptDir }
    : undefined;
  const typecheck = opts.heavyRemote ? { ok: true, source: 'heavy-remote' as const }
    : receiptInput ? runPrLandTypecheckWithReceipt(receiptInput, () => measureTypecheck(receiptInput.base))
      : { ok: measureTypecheck(), source: 'gate' as const };
  const typecheckOk = typecheck.ok;
  record('typecheck', typecheckOk, { source: typecheck.source, ...(receiptInput ? { pr: receiptInput.pr, head: receiptInput.head, base: receiptInput.base } : {}) });
  if (!typecheckOk) {
    try {
      const main = currentMain();
      const driftDeps = deps.driftAutorepair?.deps ?? defaultDriftDeps();
      const receiptPath = join(getElanousConfigDir(), 'gate-receipts');
      const verdict = main && opts.expectedHead
        ? classifyTypecheckDrift({ repo: cwd, headCommit: opts.expectedHead, failBase: main, tscOutput: typecheckOutput.join('\n'), receiptPath }, driftDeps)
        : { verdict: 'drift-unmeasured' as const, failBase: main ?? '', errors: [], symbols: [], changedFiles: [], reason: 'head or main unavailable' };
      debug.log('pr.land', 'drift-classified', { pr: Number(opts.pr), head: opts.expectedHead, receiptBase: verdict.receiptBase, failBase: verdict.failBase, verdict: verdict.verdict, symbols: verdict.symbols });
      if (verdict.verdict === 'drift') {
        debug.log('pr.land', 'drift-culprit', { pr: Number(opts.pr), head: opts.expectedHead, base: main });
        observePrLandRefusal('✗ typecheck: scripts/ci-typecheck-changed.ts blocked pr land.', { typecheckDrift: verdict.verdict });
        const attempts = deps.driftAutorepair?.readAttempts?.(Number(opts.pr), opts.expectedHead!) ?? readDriftAttempts(Number(opts.pr), opts.expectedHead!);
        const repair = planDriftRepair({
          pr: Number(opts.pr), head: opts.expectedHead!, failedBase: main!, output: typecheckOutput.join('\n'), result: verdict,
          prFiles: changedPaths ?? [],
          attemptsByHead: attempts.byHead, attemptsByPr: attempts.byPr,
        });
        const mode = deps.driftAutorepair?.mode ?? configuredDriftMode();
        const launch = deps.driftAutorepair?.launch ?? ((goal: string, boundaryFiles: readonly string[]) =>
          launchDriftRepairThroughTaskCard({ pr: Number(opts.pr), head: opts.expectedHead!, repo: cwd,
            branch: pinnedBranch ?? '', goal: `${goal}\n\n경계 파일: ${boundaryFiles.join(', ')}` }));
        const liveLaunchAllowed = mayLaunchPrLandDriftRepair({ mode, verdict: verdict.verdict, action: repair.action });
        if (liveLaunchAllowed) (deps.driftAutorepair?.recordAttempt ?? recordDriftAttempt)(Number(opts.pr), opts.expectedHead!);
        await executeDriftPlan(repair, liveLaunchAllowed ? 'live' : mode === 'live' ? 'shadow' : mode, launch,
          deps.driftAutorepair?.escalate ?? (mail => debug.log('pr.land', 'drift-repair-escalated', { mail })));
      }
    } catch (error) { debug.log('pr.land', 'drift-repair-launch-failed', { pr: Number(opts.pr), head: opts.expectedHead,
      reason: error instanceof Error ? error.message : String(error) }); }
  }
  if (!typecheckOk) {
    // ⛔⭐ 「왜 막혔나」를 «단정하지 않는다» — 이 게이트는 불리언만 돌려주므로 여기서는 이유를 모른다.
    //   📏 실측(2026-09-05): 깨진 base 로 막혔을 때 이 줄이 「타입 에러 때문」이라고 «틀리게» 말했다.
    //     실제 이유는 `[tsc-gate] ⛔ 변경 파일 수집 실패` 였고 그것은 «바로 위에» 이미 찍혀 있었다.
    //   ⛔ 「위 출력을 보라」고도 «말하지 않는다** — `deps.runTypecheckGate` 는 불리언만 계약하므로
    //     주입된 게이트가 «아무것도 안 찍을» 수 있다(무인 리뷰 지적). 약속할 수 없는 것을 약속하지 않는다.
    //   ⇒ 이 줄이 말하는 것은 «무엇이 막았나» 하나뿐이다.
    //   ⚠️ `.github/workflows` 가 없어 `pr land` 가 «유일한» 강제점이다 — 여기서 이유를 틀리게 대면
    //     읽는 사람이 없는 타입 에러를 찾는다.
    out.error('✗ typecheck: scripts/ci-typecheck-changed.ts blocked pr land.');
    return 1;
  }
  out.log(opts.heavyRemote
    ? '✓ typecheck: msb1 exact-head heavy gate PASS — changed files have no new type errors.'
    : typecheck.source === 'receipt'
      ? `✓ typecheck: exact PR/head/base receipt reused — changed-tsc, TSC and ratchet PASS (${receiptInput!.base.slice(0, 12)}).`
      : '✓ typecheck: scripts/ci-typecheck-changed.ts PASS — changed files have no new type errors.');

  if (shouldRefusePrLandLocalHeavySteps(process.env, hostName, cwd, opts.heavyRemote === true)) {
    out.error(`✗ HQ-HEAVY-LOCAL-GUARD: pr land stopped before local test-suite/PWA heavy gates on HQ. Use pinned --heavy-remote; typecheck remote defaults to ${process.env.ELANOUS_TYPECHECK_REMOTE?.trim() || 'msb1'}.`);
    return 1;
  }

  const isolationChangedPaths = pinned ? changedPaths : currentChangePaths(run, cwd, staged, base, out);
  const isolation = gateVerdict('isolation-gate', deps.runIsolationGate ?? ((o) => runPrLandIsolationGate(o, cwd, runIsolationHardcodeGate, isolationChangedPaths)), out);
  // ⭐ 관측에 «잰 것»과 «못 잰 것»을 다른 값으로 남긴다 — 둘이 같은 모양이면 그 자는 거짓을 낸다.
  record('isolation-gate', isolation.ok, {
    measured: isolation.measured,
    scope: isolationChangedPaths.length > 0 ? 'changed-files' : 'whole-tree',
  });
  if (!isolation.ok) {
    out.error(prLandIsolationGateFailureMessage(isolationChangedPaths));
    return 1;
  }
  if (isolation.measured) {
    out.log(isolationChangedPaths.length > 0
      ? '✓ isolation-gate: scripts/ci-isolation-hardcode-gate.ts PASS — no new homedir+.elanous hardcoding in changed files.'
      : '✓ isolation-gate: scripts/ci-isolation-hardcode-gate.ts PASS — whole-tree scan matches scripts/isolation-hardcode-baseline.txt.');
  }

  const mockModuleRestore = gateVerdict('mock-module-restore-gate', deps.runMockModuleRestoreGate ?? ((o) => runPrLandMockModuleRestoreGate(o, cwd)), out);
  record('mock-module-restore-gate', mockModuleRestore.ok, { measured: mockModuleRestore.measured });
  if (!mockModuleRestore.ok) {
    out.error('✗ mock-module-restore-gate: scripts/ci-mock-module-restore-gate.ts blocked pr land because changed tests introduce mock.module without R-TST23 restoration.');
    return 1;
  }
  if (mockModuleRestore.measured) {
    out.log('✓ mock-module-restore-gate: scripts/ci-mock-module-restore-gate.ts PASS — no new un-restored mock.module.');
  }

  // ⛔⭐⭐ 모델 «이름» 하드코딩 — 🩸 2026-09-25 · 대표 이 «두 번» 같은 정정을 했다.
  //   근본은 훈계가 아니라 ***분포***였다: 스크립트에 박힌 이름 중 «가장 흔한» 것이 ***낡은 것***이라
  //   옆 파일을 베끼면 낡은 이름을 물려받는다. ⇒ 이 자가 «신규»만 막는다(ratchet).
  //   ⚠️ `.github/workflows` 가 없어 `pr land` 가 «유일한» 강제점이다.
  const modelChangedPaths = pinned ? changedPaths : currentChangePaths(run, cwd, staged, base, out, true);
  if (modelChangedPaths === null) {
    out.error('❌ model-hardcode-gate: changed-files 측정 실패 — 착지를 중단합니다.');
    return 1;
  }
  const modelHardcode = gateVerdict('model-hardcode-gate', deps.runModelHardcodeGate ?? ((o) => runModelHardcodeGate({ log: o.log, error: o.error, args: ['--changed-files', ...modelChangedPaths], cwd }) === 0), out);
  record('model-hardcode-gate', modelHardcode.ok, { measured: modelHardcode.measured });
  if (!modelHardcode.ok) {
    out.error('✗ model-hardcode-gate: scripts/ci-model-hardcode-gate.ts blocked pr land because changed files hardcode a model id — derive it from tierModel()/config instead.');
    return 1;
  }
  if (modelHardcode.measured) {
    out.log('✓ model-hardcode-gate: scripts/ci-model-hardcode-gate.ts PASS — no new hardcoded model id.');
  }
  const daemonPort = gateVerdict('daemon-port-gate', deps.runDaemonPortGate ?? ((o) => runDaemonPortGate({ log: o.log, error: o.error, cwd, args: [] }) === 0), out);
  record('daemon-port-gate', daemonPort.ok, { measured: daemonPort.measured });
  if (!daemonPort.ok) {
    out.error('✗ daemon-port-gate: scripts/ci-daemon-port-gate.ts blocked pr land because source hardcodes the daemon port — resolve it with resolveDaemonEndpoint (src/nexus/daemon-endpoint.ts).');
    return 1;
  }
  if (daemonPort.measured) {
    out.log('✓ daemon-port-gate: scripts/ci-daemon-port-gate.ts PASS — no new daemon port literals.');
  }

  if (!pinned) changedPaths = currentChangePaths(run, cwd, staged, base, out);
  nextMdWarning(body ?? '', changedPaths, out);
  if (!conflictMarkerBlock(changedPaths, cwd, out)) return 1;
  publicLeakWarning(changedPaths, deps.runPublicLeakGate ?? ((files, sink) => runPrLandPublicLeakGate(files, sink, cwd, base)), out);
  if (!exportLeakBlock(changedPaths, () => (deps.runExportLeakCheck ?? runPrLandExportLeakCheck)(changedPaths ?? [], cwd), opts.allowPublicLeak === true, out, cwd, observeDirect)) return 1;
  if (!await exportImportBlock(changedPaths, () => (deps.runExportImportCheck ?? runPrLandExportImportCheck)(changedPaths ?? [], cwd), out)) return 1;
  if (publicDocPaths(changedPaths, () => true).length > 0) {
    const top = run('git', ['rev-parse', '--show-toplevel'], { cwd });
    const docsRoot = top.ok && top.out.trim() ? top.out.trim() : cwd;
    docsCliWarning(publicDocPaths(changedPaths, (f) => existsSync(join(docsRoot, f))), deps.runDocsCliCheck ?? runPrLandDocsCliCheck(docsRoot), out);
  }
  const testInterference = opts.heavyRemote
    ? { measured: heavyInterferenceMeasured }
    : await testInterferenceGateVerdict(
      deps.runTestInterferenceGate ?? ((o, files) => runTestInterferenceGate({ args: ['--changed-files', ...files], log: o.log, cwd })),
      changedPaths,
      out,
    );
  record('test-interference-gate', true, { measured: testInterference.measured, ...(opts.heavyRemote ? { host: heavyGateHost ?? null } : {}) });
  // LAND-GLOBAL-CHECKS — 바뀐 파일의 경로 꼴이 부르는 «전역 검사»를 끌어와 돌린다(표 = scripts/land-global-checks.ts).
  //   --heavy-remote 는 같은 head/main 통합 트리에서 이미 측정했다. 원격의 실패·미측정은 heavyGate 가 막는다.
  const landGlobal = opts.heavyRemote ? { ok: true, measured: true } : gateVerdict(
    'land-global-checks',
    deps.runLandGlobalChecks
      ? (o) => deps.runLandGlobalChecks!(o, changedPaths)
      : (o) => runLandGlobalChecksGate({ changedFiles: changedPaths, cwd, log: o.log, error: o.error, prIdentity: { branch, title, base } }),
    out,
  );
  record('land-global-checks', landGlobal.ok, { measured: landGlobal.measured, ...(opts.heavyRemote ? { host: heavyGateHost ?? null } : {}) });
  if (!landGlobal.ok) {
    out.error('✗ land-global-checks: scripts/land-global-checks.ts blocked pr land — 바뀐 파일이 끌어온 전역 시험이 실패했다.');
    return 1;
  }
  if (!opts.heavyRemote && landGlobal.measured && landGlobalChecks(changedPaths).length > 0) {
    out.log(`✓ land-global-checks: scripts/land-global-checks.ts PASS — 끌려온 전역 시험 ${landGlobalChecks(changedPaths).join(' · ')} 실패 0.`);
  }

  const androidGate = gateVerdict(
    'android-gate',
    deps.runAndroidGate
      ? (o) => deps.runAndroidGate!(o, changedPaths)
      : (o) => runPrLandAndroidGate(o, changedPaths, cwd),
    out,
  );
  record('android-gate', androidGate.ok, { measured: androidGate.measured });
  if (!androidGate.ok) {
    out.error('✗ android-gate: scripts/ci-android-unit-tests.ts blocked pr land — 안드로이드 단위 시험이 «돌지 않았거나» 실패했다.');
    return 1;
  }
  // ⛔ 「안 돌았다」를 「돌았다」로 «말하지 않는다» — 이 게이트가 고치려는 병이 정확히 그것이다.
  //    안드로이드를 안 만진 PR 이면 게이트가 스스로 「해당 없음」을 냈으니 여기서 또 말하지 않는다.
  if (androidGate.measured && androidFilesIn(changedPaths).length > 0) {
    out.log('✓ android-gate: scripts/ci-android-unit-tests.ts PASS — 안드로이드 단위 시험이 «실제로 돌았고» 실패 0.');
  }

  const iosGate = gateVerdict(
    'ios-gate',
    deps.runIosGate
      ? (o) => deps.runIosGate!(o, changedPaths)
      : (o) => runIosUnitTestGate({ args: ['--changed-files', ...changedPaths], cwd, log: o.log, error: o.error }) === 0,
    out,
  );
  record('ios-gate', iosGate.ok, { measured: iosGate.measured });
  if (!iosGate.ok) {
    out.error('✗ ios-gate: scripts/ci-ios-unit-tests.ts blocked pr land — iOS 순수-로직 시험이 «돌지 않았거나» 실패했다.');
    return 1;
  }
  if (iosGate.measured && iosFilesIn(changedPaths).length > 0) {
    out.log('✓ ios-gate: scripts/ci-ios-unit-tests.ts PASS — iOS 순수-로직 시험이 «실제로 돌았고» 실패 0.');
  }

  // PWA 는 bun test/tsc 밖의 정적 번들이다. 측정 불가도 착지 불가로 판정한다.
  const pwaGate = gateVerdict('pwa-gate', opts.heavyRemote ? () => true : deps.runPwaGate
    ? (o) => deps.runPwaGate!(o, changedPaths)
    : (o) => runPwaBuildGate({ args: ['--changed-files', ...changedPaths], cwd, log: o.log, error: o.error }) === 0, out, true);
  record('pwa-gate', pwaGate.ok && pwaGate.measured, { measured: pwaGate.measured });
  if (!pwaGate.ok || !pwaGate.measured) {
    out.error('✗ pwa-gate: scripts/ci-pwa-build-gate.ts blocked pr land — PWA 빌드 실패 또는 측정 불가.');
    return 1;
  }


  if (!pinned && (await checkOverlap()) !== undefined) return 1;

  const manager = deps.manager ?? makePrManager(run);
  const existing = manager.findPrForBranchOutcome(branch, cwd);
  const lookupOk = existing.status !== 'FAILED';
  record('find', lookupOk, { found: !!existing.url, status: existing.status });
  out.log(existing.url
    ? `✓ find: ${existing.url} (${existing.status})`
    : `${lookupOk ? '✓' : '✗'} find: ${existing.status}`);

  if (!lookupOk) {
    record('plan', false, { reason: 'repository-read-failed', status: existing.status });
    out.error(`✗ plan: repository read failed (${existing.status}). PR creation/merge planning cannot continue.`);
    return 1;
  }

  const excludePaths = activeRunConflicts.map(({ path }) => path);
  const excludingActiveRunFiles = opts.excludeActiveRunFiles && excludePaths.length > 0;
  const otherFiles = excludingActiveRunFiles
    ? activeRunConflicts.filter(({ path }) => !isGoalDocumentFileName(basename(path)))
    : [];
  const abortSources = otherFiles.length > 0 && !opts.excludeActiveRunSources;

  if (excludingActiveRunFiles) {
    record('active-run-files-excluded', !abortSources, {
      conflicts: activeRunConflicts,
      excludePaths,
      policy: 'explicit-exclude',
      otherFileCount: otherFiles.length,
      aborted: abortSources,
    });
  }

  if (abortSources) {
    const omitted = otherFiles
      .map(({ path, runIds }) => `${path} (runId=${runIds.join(',')})`)
      .join('; ');
    const prefix = opts.dryRun ? '[dry-run] ' : '';
    out.error(
      `${prefix}✗ active-run-files: --exclude-active-run-files 가 골 문서가 아닌 파일을 이번 착지에서 빼므로 멈춥니다. ⛔ 아무것도 커밋하지 않았고 PR 도 만들지 않았습니다. 빠지는 파일: ${omitted}. 다시 치려면 --exclude-active-run-files 를 빼십시오. 소스를 빼고 강행하려면 위험한 선택 --exclude-active-run-sources 를 같이 주십시오.`,
    );
    return 1;
  }

  if (opts.dryRun) {
    if (excludePaths.length === 0) {
      out.log(`[dry-run] active-run-files: 겹침 파일이 없습니다${opts.excludeActiveRunFiles ? '; --exclude-active-run-files로 제외할 파일이 없습니다' : ''}.`);
    } else if (excludingActiveRunFiles) {
      out.log(`[dry-run] active-run-files: --exclude-active-run-files 명시로 이번 착지에서 제외합니다 — ${excludePaths.join(', ')}.`);
    } else {
      out.log(`[dry-run] active-run-files: 이번 착지에 포함됩니다 — ${excludePaths.join(', ')}.`);
    }
    if (commitMessage !== undefined) {
      out.log(`[dry-run] commit-message: ${commitMessage}`);
    }
    record('plan', true);
    if (opts.hold) {
      out.log(`[dry-run] ${existing.url ? '기존 PR을 갱신' : 'PR을 생성'}하고 --hold 로 병합하지 않고 멈춥니다.`);
    } else {
      out.log(`[dry-run] 머리 고정 없는 일반 착지: ${existing.url ? '기존 PR을 갱신하고 ready 상태를 보장' : 'PR을 생성하고 ready 상태를 보장'}한 뒤 squash merge 합니다.`);
    }
    return 0;
  }

  if (activeRunConflicts.length > 0 && excludingActiveRunFiles) {
    const detail = activeRunConflicts.map(({ path, runIds }) => `${path} (runId=${runIds.join(',')})`).join('; ');
    out.error(`⚠ active-run-files: --exclude-active-run-files 명시로 이번 착지에서 제외합니다 — ${detail}.`);
    if (otherFiles.length > 0) {
      const otherDetail = otherFiles.map(({ path, runIds }) => `${path} (runId=${runIds.join(',')})`).join('; ');
      out.error(`⚠ active-run-files: 골 문서가 아닌 파일 ${otherFiles.length}개가 이번 변경에서 빠집니다 — ${otherDetail}.`);
    }
  }

  // LAND-BASE-GUARD-ORDER — 재사용할 PR 의 base·라벨은 upsert «전에» 본다(10-11 #26150: upsert 가 base 를 main 으로
  //   바꾼 뒤에 읽어 #26117 base-guard 가 무력 · 거부돼도 PR 이 바뀌어 남았다). 거부는 PR 을 건드리지 않는다.
  // LAND-BASE-MAIN-GUARD — 재사용한 PR 의 base 가 기본 가지가 아니면 병합 «전에» 거부한다(10-11 #26022 가 bench/base-night-* 로 병합됨).
  //   명시 --base 를 준 경우만 통과한다. 못 읽은 base 는 종전 흐름대로 둔다(병합 뒤 되읽기).
  // BENCH-ISOLATED-ARMS — `elanous:bench` 라벨 PR 은 벤치 팔 산출이라 착지하지 않는다(승자는 주인이 main 위로 따로 수확).
  //   명시 --base 로도 통과하지 않는다. 못 읽은 라벨은 base-guard 와 같이 종전 흐름대로 둔다.
  const refuseReusedPr = (url: string): number | undefined => {
    const reusedNumber = /\/(\d+)$/.exec(url)?.[1] ?? url;
    if (!opts.base?.trim()) {
      const reusedBase = run('gh', ['pr', 'view', url, '--json', 'baseRefName', '--jq', '.baseRefName'], { cwd });
      const reusedBaseName = reusedBase.ok ? reusedBase.out.trim() : '';
      if (reusedBaseName && reusedBaseName !== baseBranchName) {
        record('base-guard', false, { url, prBase: reusedBaseName, expected: baseBranchName });
        out.error(`✗ base-guard: base=${reusedBaseName} ≠ ${baseBranchName} · gh pr edit ${reusedNumber} --base ${baseBranchName} 뒤 다시`);
        return 1;
      }
    }
    const reusedLabels = run('gh', ['pr', 'view', url, '--json', 'labels', '--jq', '.labels[].name'], { cwd });
    if (reusedLabels.ok && reusedLabels.out.split('\n').some((name) => name.trim() === BENCH_LABEL)) {
      record('bench-guard', false, { url, label: BENCH_LABEL });
      out.error(`✗ bench-guard: #${reusedNumber} 은 ${BENCH_LABEL} 벤치 팔 PR 이라 착지하지 않는다 · 승자 diff 를 main 위 새 가지로 옮겨 착지`);
      return 1;
    }
    return undefined;
  };
  const guardedBeforeUpsert = !hold && !!existing.url;
  if (guardedBeforeUpsert) {
    const refused = refuseReusedPr(existing.url!);
    if (refused !== undefined) return refused;
  }

  // A pinned, already-reviewed commit must not go through upsertPr (git add/commit/force-push/PR edit).
  const upsertStartedAt = Date.now();
  debug.log('pr.land', 'upsert.started', { branch, hold: opts.hold === true, pinned });
  let upsert: UpsertPrOutcome;
  try {
    upsert = pinned
      ? existing.status === 'ok OUTPUT' && existing.url === pinnedUrl
        ? { ok: true as const, url: pinnedUrl!, reused: true }
        : { ok: false as const, reason: 'gh' as const, detail: 'pinned PR is not the branch open PR' }
      : manager.upsertPr({
        branch,
        landCurrentHead: true,
        worktreePath: cwd,
        // 기존 PR 재사용이면 명시 --base 일 때만 넘긴다 — 추론한 base 는 PR 을 main 으로 재타기팅한다(#26150).
        ...(opts.base?.trim() || !existing.url ? { base } : {}),
        draft: hold,
        title: title ?? `Land ${branch}`,
        // ⛔⭐ 본문 기본값도 «내용이 있는» 쪽으로 — 종전 34자 플레이스홀더는 ***아무에게도 쓸모가 없었고***
        //   그래서 두 세션이 이틀간 「본문 없는 PR」을 156건 냈다. `--commit-message` 가 있으면 그것을 싣는다.
        //   ⚠️ 그래도 ***서사는 `--body`/`--body-file` 로 주는 것이 옳다*** — 이 기본값은 «바닥»이지 «목표»가 아니다.
        body: body ?? (commitMessage?.trim()
          ? `${commitMessage.trim()}\n\n---\n⚠️ 이 본문은 --commit-message 에서 자동 생성됐다. 서사는 --body-file 로 주는 것이 옳다.`
          : 'Human-requested atomic PR landing.'),
        commitMessage: commitMessage ?? `chore: land ${branch}`,
        ...(excludingActiveRunFiles ? { excludePaths } : {}),
      });
  } catch (error) {
    const detail = sanitizeCredentialText(error instanceof Error ? error.message : String(error)).slice(-400);
    debug.log('pr.land', 'upsert.threw', { branch, hold: opts.hold === true, pinned,
      elapsedMs: Date.now() - upsertStartedAt, error: detail }, { level: 'error' });
    throw error;
  }
  debug.log('pr.land', 'upsert.completed', {
    branch,
    hold: opts.hold === true,
    pinned,
    ok: upsert.ok,
    elapsedMs: Date.now() - upsertStartedAt,
    ...(!upsert.ok ? { reason: upsert.reason } : {}),
  });
  if (!upsert.ok) {
    if (upsert.reason === 'noop' && excludingActiveRunFiles && !pinned) {
      record('upsert-ready-noop', true, { excludePaths, detail: upsert.detail });
      out.log(`✓ upsert-ready: 제외 후 올릴 것이 없습니다 — ${upsert.detail}`);
      return 0;
    }
    record('upsert-ready', false);
    out.error(`✗ upsert-ready: ${upsert.reason}: ${upsert.detail}`);
    return 1;
  }
  record('upsert-ready', true);
  if (pinned) {
    const upsertHead = run('git', ['rev-parse', 'HEAD'], { cwd });
    if (!upsert.reused || upsert.url !== pinnedUrl || !upsertHead.ok || upsertHead.out.trim().toLowerCase() !== opts.expectedHead!.toLowerCase()) {
      out.error('✗ expected-head: pinned PR identity or reviewed HEAD changed');
      return 1;
    }
  }
  out.log(`✓ upsert-ready: ${upsert.url}${upsert.reused ? ' (기존 PR)' : ' (새 PR)'}`);

  if (hold) {
    record('hold', true, { url: upsert.url, reused: upsert.reused });
    out.log(`✓ hold: ${upsert.url} — 병합하지 않고 쌓아 둡니다. 같은 브랜치에서 다시 pr land --hold 하면 이 PR에 커밋이 더 쌓입니다.`);
    return 0;
  }

  // 착지 전 PR 을 못 찾았는데(조회 실패) upsert 가 기존 PR 을 재사용했다면 여기서 한 번 더 본다.
  if (upsert.reused && !guardedBeforeUpsert) {
    const refused = refuseReusedPr(upsert.url);
    if (refused !== undefined) return refused;
  }

  const prNumber = Number(/\/(\d+)$/.exec(upsert.url)?.[1]);
  const landedHead = run('git', ['rev-parse', 'HEAD'], { cwd });
  const headCommit = landedHead.ok && /^[a-f0-9]{40}$/i.test(landedHead.out.trim()) ? landedHead.out.trim() : undefined;
  const validPr = Number.isSafeInteger(prNumber) && prNumber > 0;
  const heldEntry = validPr && headCommit ? { prNumber, headCommit, repoRoot: cwd } : null;
  const { admitLandingMerge } = await import('../self-implement/frozen-merges.js');
  const admission = admitLandingMerge(heldEntry, undefined, {}, validPr ? { prNumber, repoRoot: cwd, ...(headCommit ? { headCommit } : {}) } : undefined,
    { prodFreezeRoot: deps.prodFreezeRoot, forceReason: opts.forceFreeze });
  if (admission.kind === 'held' && !heldEntry) {
    out.error(`✗ freeze: ready PR의 검증 HEAD/번호를 보존하지 못했습니다: ${upsert.url}`);
    return 1;
  }
  if (admission.kind === 'held') {
    const frozen = admission.freeze;
    debug.log('harness.merge', 'frozen', { prUrl: upsert.url, reason: frozen.reason, until: frozen.until });
    record('freeze', true, { url: upsert.url, reason: frozen.reason, until: frozen.until });
    out.log(`✓ ready: ${upsert.url} — ${landingFreezeMessage(frozen)} · 병합 연기`);
    return pinned ? 1 : 0;
  }
  if (admission.kind === 'taken') {
    record('freeze', true, { url: upsert.url, resumedElsewhere: true });
    out.log(`✓ ready: ${upsert.url} — 동결이 막 풀려 보류 병합 재개가 이 PR 을 맡았습니다`);
    return pinned ? 1 : 0;
  }
  const landing = admission;
  if (pinned) {
    const view = run('gh', ['pr', 'view', String(opts.pr), '--json', 'headRefOid,state,isDraft,baseRefName'], { cwd });
    let current: { headRefOid?: string; state?: string; isDraft?: boolean; baseRefName?: string } = {};
    try { if (view.ok) current = JSON.parse(view.out) as typeof current; } catch { /* fail closed */ }
    const finalHead = run('git', ['rev-parse', 'HEAD'], { cwd });
    if (current.headRefOid?.toLowerCase() !== opts.expectedHead!.toLowerCase() || current.state !== 'OPEN' || current.isDraft !== false
      || (opts.heavyRemote && current.baseRefName !== expectedHeavyBase)
      || !finalHead.ok || finalHead.out.trim().toLowerCase() !== opts.expectedHead!.toLowerCase()) {
      landing.end(false);
      out.error('✗ expected-head: PR head/state changed before merge');
      return 1;
    }
  }
  // gh pr merge pins only the PR head (--match-head-commit). It exposes no atomic base
  // precondition. Re-read origin/main as close as possible to every mergePrOutcome,
  // including UNKNOWN retries after the wait. The last read and the merge call are
  // still not one atomic pin; a move inside that gap is caught after merge.
  {
    const started = Date.now();
    const unstable = await confirmHeavyBaseStable();
    stage('pre-merge-base-check', started, unstable === undefined, { verifiedBase: verifiedHeavyBase ?? null });
    if (unstable !== undefined) { landing.end(false); return unstable; }
    const staleOverlap = await confirmPinnedOverlapFresh();
    if (staleOverlap !== undefined) { landing.end(false); return staleOverlap; }
  }
  let merged: ReturnType<typeof manager.mergePrOutcome> | undefined;
  let heavyRetryRefused = false;
  let mergeAttempt = 0;
  const mergeOnce = (): ReturnType<typeof manager.mergePrOutcome> => {
    const started = Date.now();
    const attempt = ++mergeAttempt;
    let outcome: ReturnType<typeof manager.mergePrOutcome> | undefined;
    try {
      outcome = manager.mergePrOutcome(upsert.url, pinned ? opts.expectedHead : undefined, pinned ? cwd : undefined);
      return outcome;
    } finally {
      stage('merge', started, outcome?.ok === true, { attempt, verifiedBase: verifiedHeavyBase ?? null });
    }
  };
  try {
  merged = mergeOnce();
  // `GIT-S14` — 병합이 «미완료(OPEN)»로 끝났고 GitHub 가 아직 `mergeable=UNKNOWN`(병합 가능 여부 계산 중)이면
  //   짧게 기다렸다 다시 병합한다. 표본 셋(08-25 · 09-24 🅢 #20233 등)이 모두 «같은 명령 재시도에 병합»이었다.
  //   ⛔ UNKNOWN 일 때만 재시도한다 — CONFLICTING 등 다른 값은 기다려도 안 풀린다(그대로 실패를 낸다).
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // pinned 도 재시도한다 — mergePrOutcome 이 머리를 다시 확인하고 --match-head-commit 으로 병합하므로 바뀐 머리로는 안 들어간다.
  // heavy-remote 는 대기 중 main 이 움직일 수 있으므로 재병합 직전에 같은 안정성 검사를 다시 탄다.
  // 그 검사가 실패하면 두 번째 병합을 하지 않고, 이미 찍힌 게이트 오류를 유지한 채 반환한다.
  for (let attempt = 1; !merged.ok && merged.kind === 'not-merged' && merged.state === 'OPEN' && attempt <= PR_LAND_MERGEABLE_UNKNOWN_RETRIES; attempt += 1) {
    const mergeable = run('gh', ['pr', 'view', upsert.url, '--json', 'mergeable', '--jq', '.mergeable'], { cwd });
    const value = mergeable.ok ? mergeable.out.trim() : '';
    if (value !== 'UNKNOWN') break;
    record('merge-retry', true, { attempt, mergeable: value, waitMs: PR_LAND_MERGEABLE_UNKNOWN_WAIT_MS });
    out.log(`⏳ merge: mergeable=UNKNOWN — GitHub 가 병합 가능 여부를 아직 계산 중입니다 · ${PR_LAND_MERGEABLE_UNKNOWN_WAIT_MS / 1000}초 뒤 다시 병합 (${attempt}/${PR_LAND_MERGEABLE_UNKNOWN_RETRIES})`);
    const waitStarted = Date.now();
    await sleep(PR_LAND_MERGEABLE_UNKNOWN_WAIT_MS);
    stage('merge-retry-wait', waitStarted, true, { attempt });
    const checkStarted = Date.now();
    const unstable = await confirmHeavyBaseStable();
    stage('pre-merge-base-check', checkStarted, unstable === undefined, { attempt, verifiedBase: verifiedHeavyBase ?? null });
    if (unstable !== undefined) { heavyRetryRefused = true; break; }
    const staleOverlap = await confirmPinnedOverlapFresh();
    if (staleOverlap !== undefined) { heavyRetryRefused = true; break; }
    merged = mergeOnce();
  }
  } finally {
    landing.end(!heavyRetryRefused && merged?.ok === true);
  }
  if (heavyRetryRefused || !merged) return 1;
  if (!merged.ok) {
    // `GIT-S76` — 「미완료(OPEN)」만으로는 «충돌»과 «아직 계산 중»이 안 갈린다. GitHub 의 병합 가능 상태를 같이 싣는다.
    //   되읽기에 실패하면 종전 문면 그대로다(못 읽은 것을 「충돌 아님」으로 적지 않는다).
    const mergeState = merged.kind === 'not-merged' && merged.state === 'OPEN'
      ? run('gh', ['pr', 'view', upsert.url, '--json', 'mergeable,mergeStateStatus', '--jq', '[.mergeable, .mergeStateStatus] | map(select(. != null)) | join(" ")'], { cwd })
      : undefined;
    const [rawMergeable, rawMergeState] = mergeState?.ok ? mergeState.out.trim().split(/\s+/) : [];
    // GitHub 가 정한 값만 싣는다 — 모르는 값을 «상태»로 옮겨 적지 않는다.
    const mergeable = rawMergeable && GITHUB_MERGEABLE.has(rawMergeable) ? rawMergeable : undefined;
    const mergeStateStatus = rawMergeState && GITHUB_MERGE_STATE.has(rawMergeState) ? rawMergeState : undefined;
    const stateNote = [mergeable ? `mergeable=${mergeable}` : '', mergeStateStatus ? `mergeState=${mergeStateStatus}` : ''].filter(Boolean).join(' · ');
    const detail = merged.kind === 'not-merged'
      ? `squash merge 미완료 (state: ${merged.state}${stateNote ? ` · ${stateNote}` : ''})`
      : merged.kind === 'unknown'
        ? 'squash merge 결과를 모름 (상태 미확정)'
        : 'squash merge 상태 되읽기 실패';
    record('merge', false, {
      result: merged.kind,
      ...(merged.kind === 'not-merged' ? { state: merged.state } : {}),
      ...(mergeable ? { mergeable } : {}),
      ...(mergeStateStatus ? { mergeStateStatus } : {}),
    });
    refuse(`✗ merge: ${detail}`);
    if (mergeable === 'CONFLICTING') {
      const shadowBase = verifiedHeavyBase ?? overlapCheckedBase ?? currentPinnedBase();
      const shadowHead = opts.expectedHead ?? headCommit;
      if (shadowBase && /^[a-f0-9]{40,64}$/i.test(shadowBase) && shadowHead && /^[a-f0-9]{40,64}$/i.test(shadowHead)) {
        try {
          const identity = run('gh', ['pr', 'view', upsert.url, '--json', 'title,body,headRefOid,headRefName,headRepositoryOwner,headRepository,author'], { cwd });
          let prIntent: { title?: string; body?: string; headRefOid?: string; headRefName?: string; headRepositoryOwner?: { login?: string }; headRepository?: { name?: string }; author?: { login?: string } } = {};
          try { if (identity.ok) prIntent = JSON.parse(identity.out) as typeof prIntent; } catch { /* missing intent stays explicit */ }
          const plan = integrateTrain(cwd, shadowBase, [{
            number: prNumber, head: shadowHead,
            title: prIntent.title ?? title ?? '', body: prIntent.body ?? body ?? '',
          }]);
          const conflict = plan.conflictPlans?.find((entry) => entry.number === prNumber);
          const repair = conflict?.repairPlan;
          if (conflict && repair?.decision === 'automerge' && repair.mergedFiles) {
            const live = pushLiveConflictMerge({ run, cwd, pr: prNumber, head: shadowHead, base: shadowBase, url: upsert.url, integration: plan, stateDir: deps.conflictAutomergeStateDir });
            if (live.pushed) {
              debug.log('pr.land', 'conflict-automerge-pushed', {
                pr: prNumber, head: shadowHead, base: shadowBase, files: conflict.files,
                branch: live.branch, commit: plan.commitSha, reason: live.reason,
              });
              record('conflict-automerge-pushed', true, { pr: prNumber, head: shadowHead, base: shadowBase, branch: live.branch, commit: plan.commitSha });
              out.log(`✓ conflict-automerge: append-only 문서 충돌을 양쪽 부모를 보존한 커밋으로 PR 가지 ${live.branch}에 push했습니다. 새 head의 시험·Terra 리뷰 뒤 다시 등록해야 합니다.`);
            } else {
              debug.log('pr.land', 'conflict-would-automerge', {
                pr: prNumber, head: shadowHead, base: shadowBase, files: conflict.files,
                decision: repair.decision, reason: repair.reason, live: live.reason,
              });
            }
          } else {
            debug.log('pr.land', 'conflict-classified', {
              pr: prNumber, head: shadowHead, base: shadowBase, files: conflict?.files ?? [],
              verdict: repair?.decision === 'launch' ? 'needs-repair' : 'unmeasured', reason: repair?.reason ?? 'conflict-analysis-unavailable',
            });
            const files = conflict?.files ?? [];
            if (repair?.decision === 'launch' && files.some((path) => !isAppendOnlyDocConflict([path]))) {
              const notice = notifyCodeConflictOwner({ cwd, pr: prNumber, head: shadowHead, files, reason: repair.reason, login: prIntent.author?.login, send: deps.sendCodeConflictNotice });
              debug.log('pr.land', 'conflict-owner-notice', { pr: prNumber, head: shadowHead, author: prIntent.author?.login ?? null, recipient: notice.recipient, sent: notice.sent });
              record('conflict-owner-notice', notice.sent, { pr: prNumber, head: shadowHead, recipient: notice.recipient, sent: notice.sent });
              if (!notice.sent) out.error(`  ↳ 코드 충돌 주인 우편 발송 실패 — 수신 후보 ${notice.recipient}; 자동으로 코드를 바꾸지 않았습니다.`);
            }
          }
        } catch (error) {
          try { debug.log('pr.land', 'conflict-classified', {
            pr: prNumber, head: shadowHead, base: shadowBase, files: [], verdict: 'unmeasured',
            reason: `shadow-analysis-failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`,
          }); } catch { /* shadow observation never replaces the landing refusal */ }
        }
      } else {
        try { debug.log('pr.land', 'conflict-classified', {
          pr: prNumber, head: shadowHead ?? null, base: shadowBase ?? null, files: [], verdict: 'unmeasured', reason: 'head-or-base-unavailable',
        }); } catch { /* shadow observation never replaces the landing refusal */ }
      }
      out.error('  ↳ 충돌 — 이 브랜치가 기준 브랜치의 최근 착지와 같은 줄을 고쳤다. `bun bin/elanous.mjs git fetch origin` → `bun bin/elanous.mjs git rebase origin/<기준>` 로 풀고 다시 pr land.');
    }
    return 1;
  }
  if (opts.forceFreeze) debug.log('release-loop.freeze', 'force-merge', { pr: prNumber, reason: opts.forceFreeze.trim() });
  record('merge', true, { pr: prNumber, head: opts.expectedHead ?? headCommit, result: merged.kind,
    ...(merged.remoteBranchDeletion ? { remoteBranchDeletion: merged.remoteBranchDeletion.detail } : {}) });
  {
    try {
      const landed = run('gh', ['pr', 'view', String(prNumber), '--json', 'title,body,labels,headRefOid,baseRefName,mergedAt,mergeCommit'], { cwd });
      const value = landed.ok ? JSON.parse(landed.out) as Record<string, unknown> : undefined;
      if (value && !branch.startsWith('release-docs/')) {
        try {
          const { pullRailForLanding } = await import('./rail-ledger-cli.js');
          if (await pullRailForLanding(prNumber, value, cwd)) debug.log('pr.land', 'rail-requested', { pr: prNumber });
        } catch (error) {
          out.error(`⚠ #${prNumber} merged; immediate rail request failed · ${String(error)}`);
          debug.log('pr.land', 'rail-request-failed', { pr: prNumber, error: String(error) }, { level: 'warn' });
        }
      }
      const mergeCommit = value?.mergeCommit && typeof value.mergeCommit === 'object'
        ? (value.mergeCommit as Record<string, unknown>).oid : undefined;
      if (typeof value?.headRefOid === 'string' && typeof mergeCommit === 'string' && typeof value.mergedAt === 'string') {
        const pinnedHead = opts.expectedHead ?? headCommit;
        const landingReceipt = { pr: prNumber, head: value.headRefOid,
          pinnedHead: pinnedHead ?? null, mergeSha: mergeCommit, mergedAt: value.mergedAt,
          headMatchesExpected: comparePinnedLandingHead(value.headRefOid, pinnedHead) };
        debug.log('pr.land', 'land-receipt', landingReceipt);
        const comparison = landingReceipt.headMatchesExpected === true
          ? readContractShadowLanding({ head: value.headRefOid, base: verifiedHeavyBase ?? overlapCheckedBase })
          : { comparison: 'unmeasured' as const, reason: landingReceipt.headMatchesExpected === false
            ? 'landed head differs from pinned head' : 'pinned head unavailable' };
        debug.log('gate.contract-select.shadow', 'landing', { ...landingReceipt,
          gateBase: verifiedHeavyBase ?? overlapCheckedBase ?? null, ...comparison });
      } else {
        debug.log('gate.contract-select.shadow', 'landing', { pr: prNumber, head: opts.expectedHead ?? headCommit ?? null,
          mergeSha: null, comparison: 'unmeasured', reason: 'post-merge GitHub receipt unavailable' });
      }
      const repairRunId = typeof value?.title === 'string' ? /^RLA-GATE-REPAIR ([^ ]+) /.exec(value.title)?.[1] : undefined;
      if (!branch.startsWith('release-docs/') && repairRunId && typeof value?.headRefOid === 'string' && typeof value.baseRefName === 'string' &&
        typeof mergeCommit === 'string' && typeof value.mergedAt === 'string') {
        const { publishRepairPrLanded } = await import('../../scripts/release-loop/repair-pr-landed.js');
        publishRepairPrLanded({ schema: 1, prNumber, repairRunId, head: value.headRefOid, mergeSha: mergeCommit,
          base: value.baseRefName, mergedAt: value.mergedAt });
      }
    } catch (error) {
      try { debug.log('gate.contract-select.shadow', 'landing', { pr: prNumber, head: opts.expectedHead ?? headCommit ?? null,
        mergeSha: null, comparison: 'unmeasured', reason: 'post-merge GitHub receipt read failed' }); } catch { /* observation cannot undo landing */ }
      try { debug.log('pr.land', 'graph-pr-land-event-unavailable', { pr: prNumber, error: String(error).slice(0, 240) }, { level: 'warn' }); }
      catch { /* event publication cannot undo a confirmed merge */ }
    }
  }
  if (Number.isSafeInteger(prNumber) && prNumber > 0 && needsConductorMapRefresh(changedPaths)) {
    try {
      const refreshPr = await (deps.onMergedConductorCellFragments ?? openConductorMapRefreshPr)(prNumber, cwd);
      if (refreshPr) out.log(`✓ conductor-map: fragment 착지 뒤 생성 전용 PR을 열었습니다 · ${refreshPr}`);
      else out.log('✓ conductor-map: fragment 착지 뒤 생성 결과가 이미 최신입니다.');
    } catch (error) {
      try { debug.log('pr.land', 'conductor-map-refresh-pr-unavailable', { pr: prNumber, error: String(error).slice(0, 240) }, { level: 'warn' }); }
      catch { /* post-land regeneration cannot undo a confirmed merge */ }
      out.error(`⚠ conductor-map: #${prNumber} 착지는 확인됐으나 생성 전용 후속 PR 생성 실패 · ${String(error).slice(0, 180)}`);
    }
  }
  if (Number.isSafeInteger(prNumber) && prNumber > 0 && deps.onMergedSupersede) {
    try { await deps.onMergedSupersede(prNumber, cwd); }
    catch (error) {
      try { debug.log('drafts.cleanup', 'same-cell-hook-failed', { merged: prNumber, error: String(error) }, { level: 'warn' }); }
      catch { /* a cleanup observation cannot undo a confirmed merge */ }
    }
  }
  // INFLIGHT-REGISTRY — 착지하면 비행 중 등록부의 그 런 줄을 지운다(색인 실패는 착지를 막지 않는다).
  try {
    const taskState = await import('../task-agent/task-card-state.js');
    const statePath = deps.taskStatePath ?? taskState.taskAgentStatePath();
    const cards = Object.values(taskState.readTaskAgentState<{ tasks?: Record<string, TaskCard> }>(statePath).tasks ?? {});
    removeInflightForPr(prNumber, cards, { path: join(dirname(statePath), INFLIGHT_REGISTRY_FILE) });
  } catch (error) {
    try { debug.log('pr-tool.inflight', 'remove-failed', { pr: prNumber, error: String((error as Error)?.message ?? error).slice(0, 200) }, { level: 'warn' }); } catch { /* fail-soft */ }
  }
  if (merged.remoteBranchDeletion) {
    out.log(`⚠ remote branch deletion: ${merged.remoteBranchDeletion.detail}`);
  }
  if (opts.heavyRemote && verifiedHeavyBase) {
    // Squash merge has one parent: the base GitHub actually merged onto. Compare it with the
    // base that passed the heavy gate. Do not revert a landed commit; a mismatch means the
    // non-atomic gap between the last re-read and gh merge moved main.
    const viewed = run('gh', ['pr', 'view', upsert.url, '--json', 'mergeCommit,state'], { cwd });
    let mergeOid = '';
    let state = '';
    try {
      if (viewed.ok) {
        const parsed = JSON.parse(viewed.out) as { state?: unknown; mergeCommit?: { oid?: unknown } | null };
        state = typeof parsed.state === 'string' ? parsed.state : '';
        mergeOid = typeof parsed.mergeCommit?.oid === 'string' ? parsed.mergeCommit.oid : '';
      }
    } catch { /* unreadable is not a match */ }
    let firstParent = '';
    if (/^[a-f0-9]{40}$/i.test(mergeOid)) {
      if (!deps.runHeavyRemote || deps.runRemoteGit) {
        const baseRepository = readPrBaseRepository();
        if (baseRepository) {
          const parent = run('gh', ['api', `repos/${baseRepository}/git/commits/${mergeOid}`, '--jq', '.parents[0].sha'], { cwd });
          if (parent.ok && /^[a-f0-9]{40}$/i.test(parent.out.trim())) firstParent = parent.out.trim();
        }
      } else {
        const fetched = run('git', ['fetch', '--quiet', 'origin', mergeOid], { cwd });
        if (fetched.ok) {
          const parent = run('git', ['rev-parse', '--verify', `${mergeOid}^1`], { cwd });
          if (parent.ok && /^[a-f0-9]{40}$/i.test(parent.out.trim())) firstParent = parent.out.trim();
        }
      }
    }
    if (state === 'MERGED' && firstParent.toLowerCase() === verifiedHeavyBase.toLowerCase()) {
      record('heavy-remote-base', true, { verifiedBase: verifiedHeavyBase, mergedOnto: firstParent, mergeCommit: mergeOid });
    } else {
      const reason = state !== 'MERGED' ? 'merge-state-unconfirmed'
        : !firstParent ? 'merge-parent-unreadable' : 'merged-base-mismatch';
      record('heavy-remote-base', false, {
        verifiedBase: verifiedHeavyBase, mergedOnto: firstParent || null, mergeCommit: mergeOid || null, state: state || null, reason,
      });
      debug.log('pr.land', 'post-merge-gate-required', {
        pr: Number(opts.pr), head: opts.expectedHead, verifiedBase: verifiedHeavyBase,
        mergedOnto: firstParent || null, mergeCommit: mergeOid || null, verifiedHost: heavyGateHost ?? null, reason,
      });
      out.log(`post-merge gate required: verified=${verifiedHeavyBase.slice(0, 12)} mergedOnto=${firstParent ? firstParent.slice(0, 12) : 'unreadable'} (${reason})`);
      // A missing first parent must not be gated against the stale verified base — that
      // would claim coverage of a pair that was never measured. Merge already happened.
      if (!firstParent) {
        record('heavy-remote', false, { host: heavyGateHost ?? null, phase: 'post-merge', reason: 'unmeasured', mergedOnto: null });
        out.error('✗ heavy-remote: post-merge 원격 게이트 unmeasured — squash 첫 부모를 읽지 못해 사후 게이트를 돌리지 않는다. 병합은 되돌리지 않는다.');
        out.log(`✓ merge: squash ${upsert.url} → ${base}`);
        return 1;
      }
      const post = await heavyGate(firstParent, 'post-merge');
      if (!post?.ok) {
        out.error(`✗ heavy-remote: post-merge 원격 게이트 ${post?.reason ?? 'unmeasured'} — 병합은 되돌리지 않는다.`);
        out.log(`✓ merge: squash ${upsert.url} → ${base}`);
        return 1;
      }
      out.log(`✓ heavy-remote: post-merge host=${post.host ?? 'unknown'} head=${opts.expectedHead!.slice(0, 12)} main=${firstParent.slice(0, 12)} source=${post.source}`);
    }
  }
  const finalBaseRead = upsert.reused && opts.heavyRemote
    ? await readPrBaseNameWithRetry({
      pr: upsert.url, cwd, run,
      sleep: deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
      onUnreadable: (attempt, stderr) => {
        if (stderr?.trim()) out.error(`⚠ heavy-remote: final gh pr view base read attempt ${attempt}/3 stderr: ${stderr.trim()}`);
      },
    })
    : undefined;
  const baseRef = upsert.reused && !opts.heavyRemote
    ? run('gh', ['pr', 'view', upsert.url, '--json', 'baseRefName', '--jq', '.baseRefName'], { cwd })
    : undefined;
  const landingBase = finalBaseRead
    ? finalBaseRead.baseRefName ?? '<base unavailable>'
    : baseRef
      ? (baseRef.ok && baseRef.out.trim() ? baseRef.out.trim() : '<base unavailable>')
      : base;
  if (finalBaseRead?.baseRefName && finalBaseRead.baseRefName !== expectedHeavyBase) {
    out.error(`✗ heavy-remote: PR base=${finalBaseRead.baseRefName} ≠ ${expectedHeavyBase} — 병합된 base를 확인했습니다.`);
    return 1;
  }
  if (finalBaseRead?.baseRefName === null) {
    out.log(`⚠ heavy-remote: final PR base 조회 불가 (${finalBaseRead.attempts}회) — 병합 결과를 실패 처리하지 않습니다.`);
  }
  out.log(`✓ merge: squash ${upsert.url} → ${landingBase}`);
  if (landingBase === 'main') {
    try {
      const mergedPr = run('gh', ['pr', 'view', upsert.url, '--json', 'mergeCommit']);
      const mergeCommit = mergedPr.ok
        ? (JSON.parse(mergedPr.out) as { mergeCommit?: { oid?: unknown } }).mergeCommit?.oid
        : undefined;
      if (typeof mergeCommit === 'string' && /^[a-f0-9]{40}$/i.test(mergeCommit)) {
        const radar = (deps.driftRadar ?? runTypeDriftRadarAfterLanding)({ cwd, mergeCommit });
        debug.log('pr.land', 'drift-radar-complete', { pr: prNumber, mergeCommit, ...radar });
      } else {
        debug.log('pr.land', 'drift-radar-skipped', { pr: prNumber, reason: 'merge-commit-unavailable' });
      }
    } catch (error) {
      try { debug.log('pr.land', 'drift-radar-skipped', { pr: prNumber, reason: String(error).slice(0, 160) }); } catch { /* radar never changes landing outcome */ }
    }
  }
  if (landingBase === '<base unavailable>') {
    out.log('⚠ local HEAD does not contain the landed result; the landed base is unavailable, so no branch command can be provided.');
  } else {
    const remoteRef = resolveRemoteBranchRef(run, cwd, landingBase);
    out.log(`⚠ local HEAD does not contain the landed result; create a new branch directly from remote ${remoteRef.remote} with: git branch <new-branch> ${remoteRef.remote}/${remoteRef.branch}`);
  }
  return 0;
}

type HqTrainIncident =
  | { kind: 'worker-start-failed'; workerPid: number; stage: string; reason: string }
  | { kind: 'worker-no-progress'; workerPid: number; stage: string; remainingMs: number; elapsedMs: number }
  | { kind: 'needs-solo-starvation'; readyBundle: number[]; blockingPr: number }
  | { kind: 'main-check-failed'; checks: ('tsc' | 'rules-contract')[]; baseSha: string };

function hqTrainIncident(kind: string, runId: string, eventId: string, rawData: string): HqTrainIncident {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId) || runId === '.' || runId === '..')
    throw new Error('train-event run id must be a stable alphanumeric id');
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(eventId))
    throw new Error('train-event event id must be a stable alphanumeric id');
  let parsed: unknown;
  try { parsed = JSON.parse(rawData); } catch { throw new Error('train-event data must be valid JSON'); }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('train-event data must be a JSON object');
  const data = parsed as Record<string, unknown>;
  const exactKeys = (expected: readonly string[]) => Object.keys(data).sort().join(',') === [...expected].sort().join(',');
  const positiveInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
  const nonNegativeInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  if (kind === 'worker-start-failed' && exactKeys(['workerPid', 'stage', 'reason'])
    && positiveInt(data.workerPid) && typeof data.stage === 'string' && data.stage.length > 0 && data.stage.length <= 64
    && typeof data.reason === 'string' && data.reason.length > 0 && data.reason.length <= 256)
    return { kind: 'worker-start-failed', workerPid: data.workerPid, stage: data.stage, reason: data.reason };
  if (kind === 'worker-no-progress' && exactKeys(['workerPid', 'stage', 'remainingMs', 'elapsedMs'])
    && positiveInt(data.workerPid) && typeof data.stage === 'string' && data.stage.length > 0 && data.stage.length <= 64
    && nonNegativeInt(data.remainingMs) && nonNegativeInt(data.elapsedMs))
    return { kind: 'worker-no-progress', workerPid: data.workerPid, stage: data.stage, remainingMs: data.remainingMs, elapsedMs: data.elapsedMs };
  if (kind === 'needs-solo-starvation' && exactKeys(['readyBundle', 'blockingPr'])
    && Array.isArray(data.readyBundle) && data.readyBundle.length > 0 && data.readyBundle.every(positiveInt)
    && positiveInt(data.blockingPr))
    return { kind: 'needs-solo-starvation', readyBundle: [...data.readyBundle], blockingPr: data.blockingPr };
  if (kind === 'main-check-failed' && exactKeys(['checks', 'baseSha'])
    && Array.isArray(data.checks) && data.checks.length > 0
    && data.checks.every((check) => check === 'tsc' || check === 'rules-contract')
    && typeof data.baseSha === 'string' && /^[0-9a-f]{40,64}$/i.test(data.baseSha))
    return { kind: 'main-check-failed', checks: [...data.checks], baseSha: data.baseSha };
  throw new Error(`unsupported or invalid HQ train incident: ${kind}`);
}

export function registerPrCommands(program: Command, deps: PrLandDeps = {}, queueDeps: L8ShadowQueueDeps = {}): void {
  const pr = program.command('pr').description('PR landing commands');
  const prToolRun = deps.run ?? defaultCmdRunner;
  const prToolOut = deps.out ?? liveOut;
  const prToolExit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const supersedeMerged = deps.onMergedSupersede ?? (async (number: number, cwd: string): Promise<void> => {
    const { supersedeMergedGoalDrafts } = await import('../harness/harness-cli-command.js');
    await supersedeMergedGoalDrafts(number, cwd, undefined, undefined, { onlyExplicitSameCell: true });
  });
  pr.command('card <pr>')
    .description('Read the compact PR lifecycle card and optionally expand its raw evidence')
    .option('--json', 'Print compact JSON')
    .option('--expand [part]', 'Expand all evidence, or goal, receipt, review, train or proof')
    .action(async (raw: string, opts: { json?: boolean; expand?: true | string }) => {
      const number = Number(raw);
      const expand = opts.expand;
      if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(number) || number < 1) {
        prToolOut.error('pr card: expected a positive PR number'); prToolExit(2); return;
      }
      if (typeof expand === 'string' && expand !== 'goal' && expand !== 'receipt' && expand !== 'review' && expand !== 'train' && expand !== 'proof') {
        prToolOut.error('pr card: unknown evidence part'); prToolExit(2); return;
      }
      try {
        const { readPrCard } = await import('../kit/pr-card/live.js');
        const card = readPrCard(number, { expand });
        prToolOut.log(JSON.stringify(card, null, opts.json ? undefined : 2));
      } catch (error) {
        prToolOut.error(`pr card: ${error instanceof Error ? error.message : String(error)}`); prToolExit(1);
      }
    });
  pr.command('supersede-drafts')
    .description('확인된 병합 PR의 명시 Supersedes 같은 칸 draft만 정리')
    .requiredOption('--pr <number>', '병합 PR 번호')
    .option('--cwd <path>', '저장소 경로')
    .action(async (opts: { pr: string; cwd?: string }) => {
      const number = Number(opts.pr);
      if (!Number.isSafeInteger(number) || number < 1) { prToolOut.error('✗ supersede-drafts: 올바른 --pr 번호 필요'); prToolExit(1); return; }
      try { await supersedeMerged(number, opts.cwd ?? process.cwd()); }
      catch (error) { prToolOut.error(`✗ supersede-drafts: ${String(error)}`); prToolExit(1); }
    });
  pr.command('lineage <pr>')
    .description('PR 계보의 관측 사실만 JSON으로 읽기 (첫 조각 · 닫기 판정 없음)')
    .requiredOption('--json', 'JSON 관측 결과 출력')
    .option('--cwd <path>', '저장소 경로')
    .action((rawPr: string, opts: { cwd?: string }) => {
      const result = observePrLineage({ pr: Number(rawPr), run: prToolRun, cwd: opts.cwd });
      prToolOut.log(JSON.stringify(result));
      if (result.status === 'unknown') prToolExit(1);
    });
  pr.command('census')
    .description('열린 PR 전체·골 문서만·2일 무커밋 draft·미닫힌 superseded 집계')
    .option('--cwd <path>', '저장소 경로')
    .action((opts: { cwd?: string }) => {
      const result = censusOpenPrs(readOpenPrs(prToolRun, { cwd: opts.cwd, includeDraftCommitDates: true }));
      prToolOut.log(JSON.stringify(result));
      if (result.status === 'unknown') prToolExit(1);
    });
  registerRestackPlanCommand(pr, { out: prToolOut, setExitCode: prToolExit });
  pr.command('open-guard')
    .description('착수·새 PR 전에 같은 파일 OPEN PR·골 문서만·자리별 상한 검사')
    .option('--cwd <path>', '작업 트리 경로')
    .option('--base <ref>', '비교 base ref', 'origin/main')
    .option('--seat <seat>', 'PR 소유 자리(OP|TC|MK|UX)')
    .option('--cell <id>', '릴리스 칸 id (같은 칸 OPEN PR 검사)')
    .option('--planned-file <path>', '착수 예정 파일 (반복 가능)', (path: string, files: string[]) => [...files, path], [] as string[])
    .option('--op-approval-file <path>', '핫스팟 OP 승인 JSON (현재 열린 PR head에 묶음)')
    .option('--seat-cap <number>', '자리별 열린 PR 경고 상한', '30')
    .action((opts: { cwd?: string; base: string; seat?: string; cell?: string; seatCap: string; plannedFile: string[]; opApprovalFile?: string }) => {
      const cwd = opts.cwd ?? process.cwd();
      const diff = prToolRun('git', ['-C', cwd, 'diff', '--name-only', '-z', `${opts.base}...HEAD`]);
      const actualFiles = diff.ok ? diff.out.split('\0').filter(Boolean) : null;
      const plannedFiles = opts.plannedFile.length ? opts.plannedFile : null;
      const patch = prToolRun('git', ['-C', cwd, 'diff', '--unified=0', `${opts.base}...HEAD`]);
      // PR-CENSUS-PARALLEL: the real runner fans `gh pr diff` out (cap 6); an injected runner stays one by one.
      const inventory = readOpenPrs(prToolRun, { cwd, ...(patch.ok && actualFiles ? { candidateFiles: actualFiles } : {}),
        ...(deps.run ? {} : { runParallel: defaultCensusParallelRunner, diffCache: sharedCensusDiffCache, sharedOpenPrs: snapshotOpenPrSource, localPatch: gitLocalPatch }) });
      // A clean tree with --planned-file is a work-start check, not a new-PR candidate.
      // If there are actual branch changes, keep the existing guard bound to those actual files.
      const result = plannedFiles && actualFiles?.length === 0 ? undefined : guardNewPr({
        files: patch.ok ? actualFiles : null, seat: opts.seat as Seat | undefined, seatCap: Number(opts.seatCap), cellId: opts.cell,
        hunks: patch.ok ? parseDiffHunks(patch.out) : undefined,
      }, inventory);
      let approval: HotspotApproval | null = null;
      let approvalSource: HotspotApprovalSource | null = null;
      if (opts.opApprovalFile) {
        try {
          const candidate = JSON.parse(readFileSync(opts.opApprovalFile, 'utf8')) as HotspotApproval;
          const commentId = hotspotApprovalCommentId(candidate.commentUrl);
          if (commentId !== null) {
            const fetched = prToolRun('gh', ['api', `repos/joosung80/elanous-agent/issues/comments/${commentId}`]);
            if (fetched.ok) {
              const comment = JSON.parse(fetched.out) as { id?: unknown; user?: { login?: unknown }; body?: unknown };
              if (typeof comment.id === 'number' && typeof comment.user?.login === 'string' && typeof comment.body === 'string') {
                approval = candidate;
                approvalSource = { commentId: comment.id, author: comment.user.login, body: comment.body };
              }
            }
          }
        }
        catch { /* an unreadable approval cannot authorize a hotspot */ }
      }
      const hotspot = plannedFiles ? guardHotspotStart(plannedFiles, inventory, approval, approvalSource) : undefined;
      let forecastError: string | undefined;
      if (hotspot) {
        const resolved = prToolRun('git', ['-C', cwd, 'rev-parse', '--verify', opts.base]);
        // Source: conflict-forecast.v1 base is an exact SHA (RFC-train-manager-loop-agent.md §3c).
        if (!resolved.ok || !/^[a-f0-9]{40}$/i.test(resolved.out.trim())) forecastError = 'forecast-base-unavailable';
        else {
          try {
            recordHotspotStartForecast({ base: resolved.out.trim(), owner: opts.seat ?? null, verdict: hotspot,
              ...(deps.appendHotspotStartForecast ? { append: deps.appendHotspotStartForecast } : {}) });
          } catch (error) { forecastError = `forecast-write-failed: ${String(error)}`; }
        }
      }
      // Inspection never spends the three-creation unmeasured allowance.
      // Only pr-manager records an actual new-PR attempt in that ledger.
      const status = forecastError || result?.status === 'unknown' || hotspot?.status === 'unknown' ? 'unknown'
        : result?.status === 'refuse' || hotspot?.status === 'refuse' ? 'refuse' : 'allow';
      prToolOut.log(JSON.stringify({ ...(result ?? { reasons: [], warnings: [] }), status, ...(hotspot ? { hotspot } : {}),
        ...(forecastError ? { forecastError } : {}) }));
      if (status !== 'allow') prToolExit(1);
    });
  const queue = pr.command('queue').description('Shadow merge queue (never lands PRs)');
  const queueAction = async (action: () => Promise<unknown>) => {
    try {
      (deps.out ?? liveOut).log(JSON.stringify(await action()));
    } catch (error) {
      (deps.out ?? liveOut).error(`✗ merge-queue: ${String(error)}`);
      (deps.setExitCode ?? ((code: number) => { process.exitCode = code; }))(1);
    }
  };
  queue.command('status').description('Show pending PRs and shadow verdicts').action(() => queueAction(async () => (await import('../self-implement/l8-merge-queue.js')).statusL8ShadowQueue(process.cwd(), queueDeps)));
  queue.command('enqueue <pr>').description('Pin a ready PR at the tail of the shadow queue').action(async (prNumber: string) => queueAction(async () => { const queueMod = await import('../self-implement/l8-merge-queue.js'); return queueMod.enqueueL8ShadowQueue(process.cwd(), queueMod.shadowPrNumber(prNumber), queueDeps); }));
  queue.command('train-event <kind>').description('Publish a validated live HQ train incident to the release macrophage')
    .requiredOption('--run-id <id>', 'Stable train run id')
    .requiredOption('--event-id <id>', 'Stable idempotency id for this incident')
    .requiredOption('--data-json <json>', 'Incident evidence JSON')
    .action(async (kind: string, opts: { runId: string; eventId: string; dataJson: string }) => queueAction(async () => {
      const incident = hqTrainIncident(kind, opts.runId, opts.eventId, opts.dataJson);
      debug.log('self-implement.merge-train', 'hq-incident-received', {
        runId: opts.runId, eventId: opts.eventId, kind: incident.kind, source: 'hq-train-manager',
      });
      const macrophage = createMacrophageRuntime({ runId: opts.runId, mode: 'live' });
      try {
        await macrophage.eventBus.publish({ graphId: 'release-loop', runId: opts.runId, eventId: opts.eventId,
          type: 'merge-train.incident', source: { kind: 'runner' },
          data: incident as unknown as Record<string, unknown> });
        return { accepted: true, duplicate: macrophage.decisions.length === 0,
          eventId: opts.eventId, runId: opts.runId, type: 'merge-train.incident', decisions: macrophage.decisions.length };
      } finally { macrophage.dispose(); }
    }));
  queue.command('run').description('Evaluate the first PR without merging').requiredOption('--shadow', 'Only evaluate; never land').action(() => queueAction(async () => {
    const runId = `merge-train-${randomUUID()}`;
    const macrophage = createMacrophageRuntime({ runId, mode: 'live' });
    try {
      return await (await import('../self-implement/l8-merge-queue.js')).runL8ShadowQueue(process.cwd(), {
        ...queueDeps,
        emitTrainProgress: async (event) => {
          await queueDeps.emitTrainProgress?.(event);
          await macrophage.eventBus.publish({ graphId: 'release-loop', runId, eventId: event.eventId,
            type: event.type, source: { kind: 'runner', nodeId: 'pr-queue-run' },
            data: event as unknown as Record<string, unknown> });
        },
      });
    } finally { macrophage.dispose(); }
  }));

  const land = pr.command('land');
  registerPrLandOptions(land);
  land.action(async (opts: PrLandOpts) => {
      // ⛔⭐⭐⭐ **관측 sink 를 먼저 건다** — 라이브 도그푸드가 잡은 결함(2026-08-03).
      //   단위 테스트는 `debug.log` 가 **불렸다**를 단언하지만, standalone CLI 는 sink 를 등록하지
      //   않으면 그 로그가 **`logs.db` 에 안 닿는다** ⇒ `elanous logs --category pr.land` 가 0건이었다.
      //   ⇒ 수용기준 「단계별 관측」이 테스트는 통과하고 실물에서는 성립하지 않았다.
      //   ***호출을 재는 것과 도착을 재는 것은 다른 축이다*** (`#6701`·`I-T8` 과 같은 계열).
      //   fail-open — 관측 배선 실패가 착지를 막지 않는다.
      try {
        const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
        await registerStandaloneLogSink('pr-land');
      } catch { /* fail-open */ }
      // REVIEW-ONE-READER-PR-LAND: the CLI composition root wires the live train review reader (tests inject or leave it out).
      const code = await runPrLand(opts, { ...deps, onMergedSupersede: supersedeMerged, trainReviewAdmission: deps.trainReviewAdmission ?? liveTrainReviewAdmission });
      // fed-state: a successful `pr land` is one land fact (fail-open · dry runs excluded).
      if (code === 0 && !(opts as { dryRun?: boolean }).dryRun) {
        try { (await import('../fed-state/ledger.js')).recordFact({ type: 'land', ...(opts.pr ? { ref: String(opts.pr) } : {}), seat: process.env.ELANOUS_TRACK?.toUpperCase(), source: 'pr-land' }); } catch { /* fail-open */ }
      }
      if (code !== 0) (deps.setExitCode ?? ((exitCode: number) => { process.exitCode = exitCode; }))(code);
    });
  pr.command('granularity')
    .description('로컬 git log 로 최근 착지 단위(파일 중복·단일 파일 비율)를 센다')
    .option('--since <window>', 'git log --since 창', DEFAULT_GRANULARITY_SINCE)
    .option('--cwd <path>', '작업 트리 경로')
    .option('--base <branch>', '착지 집계에 쓸 base 브랜치')
    .option('--with-source', 'PR 번호로 브랜치를 조회해 하니스↔사람 갈래를 함께 낸다 (gh 필요)')
    .action((opts: PrGranularityOpts) => {
      const code = runPrGranularity(opts, deps);
      if (code !== 0) (deps.setExitCode ?? ((exitCode: number) => { process.exitCode = exitCode; }))(code);
    });
}
