import { GREEN_EVIDENCE_PERMISSION } from './green-permission.js';
export { GREEN_EVIDENCE_PERMISSION } from './green-permission.js';
import { reapRecoveryGoals, LedgerBusyError } from './recovery-goals.js';
import { closeQueueFiles, queueCloseRequest, takeCloseQueue, type CloseRequest } from '../fleet-conductor/close-queue.js';
import { plainTest } from './test-name.js';
import { CloseEvidenceUnknown, cleanupEvidence, closePolicy, verifyCleanup, verifyHostReady, verifyMergedPr, type CloseDeps, coversOf, mergedInto, repairScope, failingFile } from './close-evidence.js';
import { withoutCause } from '../fleet-conductor/known-failure.js';
import { gitAt as smartGitAt, type GitRun as SmartGitRun } from '../../git-fs/smart-run.js';
import { debug } from '../../debug/log.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { HQ_REPO_DIR } from '../../release-loop/green-triage.js';
import { inboxSnapshot } from './snapshot.js';
import { inboxFile as path, readInbox, trimInbox } from './working-file.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { leadName, resolveOrganAlias } from '../../loop-agent/organ-id.js';
import { patrolRepairHandoff } from '../immune/mission-handoff.js';
import { accountableOf, loadLiaisonMap } from '../liaison/index.js';
import { repairKey } from '../../land-graph/train/repair-pr.js';
import { waitingWhy } from '../../land-graph/train/system-share.js';
import { addItem, completeRecoveryRepair, listChecklist, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { remedy } from './remedy.js';
import { hasFailureDetail, isWait, NO_DETAIL, opensNoRepair } from './detail.js';
import { isReminder, remindOwners } from './reminders.js';
import { repeatPromise } from './repeat-promise.js';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { tickHasTime } from '../tick-clock/index.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { opsNumber, policiesDir } from '../ops-values/reader.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../steward/space/sources.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { ledgerReadState, liveMergedPrs, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { elanGoalContract, mainRedGoalContract, withConductorLock, type OwnRows } from '../fleet-conductor/external-goal.js';
import { applyGoalWrite, goalQueueFiles, goalQueueState, queueGoalWrite, takeGoalQueue, waitingGoals, type GoalWrite } from '../fleet-conductor/goal-queue.js';
import { salvageRepairOf, verifyGoal, writeGoal } from '../fleet-conductor/index.js';
import { mainRepairPolicy } from '../../land-graph/train/main-red-state.js';
import { releaseLine } from '../../release-loop/release-line.js';
import { gitAt, type GitRun } from '../../land-graph/landed-local.js';
import { projectRail, readRailRows, shortTarget } from '../stage-ledger/rail.js';
import { draftRows } from '../goal-contract/copied-rows.js';
import { contractFromDocument } from '../goal-contract/index.js';
import { withWord, wordOfRecords } from '../goal-contract/word-of-source.js';
type Kind = 'test' | 'main-red' | 'pr' | 'host' | 'disk' | 'vm' | 'spot' | 'brain-login' | 'loop' | 'other';
export interface Report {
  /** Stable fault key within a recovery kind and ref. Keep per-run details in evidence. */
  signature?: string;
  kind?: Kind; ref?: string; evidence?: string; by?: string;
  /** Key of the source record this report hands over. The row keeps the last one, so its reporter can tell after a cut that it arrived. */
  source?: string;
  repairKey?: string; goalId?: string; head?: string; cls?: string; done?: string; priority?: 'P0' | 'P1';
  handoff?: 'cell-supply' | 'hand-assignment' | 'resource-lease';
  irreversible?: boolean; // Explicit action fact; never inferred from failure text or age.
  /** Source observation time, when known independently of inbox intake. */
  observedAt?: number;
  /** Stable harvested outcome receipts, retained to make replay after a cut idempotent. */
  fleetSources?: string[];
  /** Fleet-wide measurements used to classify a case in the same harvest tick. */
  fleetTotal?: number; fleetShare?: number; hoursLost?: number;
  fleetServer?: string; fleetHarvest?: string; fleetStage?: string; fleetBodyKind?: string;
  fleetBuild?: string;
  /** Structured measurements, when a detector can say what command reads a number and its target. */
  command?: string; answer?: string; goodAnswer?: string; actual?: number; target?: number; value?: number;
}
export interface Failure extends Report {
  id: string; kind: Kind; line: string; count: number; submitted: number;
  lastSeen?: number; summary?: boolean;
  /** Mass status is latched at the first threshold crossing. */
  mass?: 'count' | 'share' | 'hours-lost'; massAt?: number;
  fleetServers?: string[]; fleetBuilds?: string[]; fleetServerBuilds?: Record<string, string>;
  suspect?: string; suspectAt?: number; suspectReason?: string;
  status: 'new' | 'mass' | 'routed' | 'fixing' | 'closed';
  /** Changed periodic evidence, independent of the incident occurrence count. Legacy rows start at zero. */
  observationRevision?: number;
  /** Source receipts folded into this row, retained across retries and closure. */
  sources?: string[];
  transportDownAt?: number;
  /** An informational binding canary measured clean after this row's last observation (gate-desk placement). */
  bindingClearedAt?: number;
  escalationStep?: number; escalationTo?: string;
  closureSource?: 'automatic' | 'explicit';
  retryJob?: string; verdict?: string; ladder?: string; door?: string; decision?: string; quick?: number; receipt?: string;
  handoffTo?: string; handoffAt?: number; handoffAttempt?: number;
  launched?: number; cell?: string; structCell?: string; priority?: 'P0' | 'P1'; helper?: string;
  /** A verified close waiting for a conductor ledger turn; the fingerprint fences later observations. */
  pendingClose?: { proof: string; requestedAt: number; fingerprint: string; reason: string };
  /** when its goal was left for the conductor to write (goal-queue.ts) */
  queued?: number;
  /** The sweep that ended it because its matter was over, and when and how the pull request ended (SWEEP-ENDS-WHAT-IS-OVER). */
  over?: { sweep: string; at?: string; commit?: string; takenBack?: boolean; /** reported again since it was taken back */ again?: boolean; /** the one try behind it ended with this landing: the same failure opens it again */ once?: number };
  /** the pull request of its one try, asked for and found not landed after it */ askedPr?: number;
  /** Link ledger: repair PRs attributed to this failure, oldest first (a re-issued repair appends). */
  repairPrs?: number[];
  /** Latest confirmed post-landing red, retained across retries to fence replay. */
  stillRed?: { reading: string; at: string; main: string; hosts: string[]; test: string; line: string; pr: number; commit: string };
  /** What RECOVERY's repair captain found out about this case (captain.ts). */
  captain?: import('./captain.js').CaseRepair;
  routed?: number; closed?: number; proof?: string; pendingProof?: string; owner?: string; escalated?: number; error?: string;
}
const policy = 'failure-inbox.yaml';
const config = parse(readFileSync(join(policiesDir(), policy), 'utf8'));
const bodyCaptains: { kind: string; owner: string; source: 'conductor' | 'census' }[] =
  parse(readFileSync(join(policiesDir(), 'immune-body.yaml'), 'utf8')).field_captains ?? [];
function bodyCaptainOwner(row: Pick<Failure, 'ref' | 'line'>): string | undefined {
  return bodyCaptains.find(c =>
    row.ref?.startsWith(c.source === 'conductor' ? 'batch:' : 'worker:') && row.line.startsWith(`Body ${c.kind}: `))?.owner;
}
// Reuse the inbox/HEAL vocabulary. Ambiguous signals and missing targets stay unknown.
const kindRules: { kind: Kind; pattern: RegExp }[] = (config.kind_rules ?? []).map((rule: { kind: Kind; match: string }) => {
  if (!config.heal_kinds.includes(rule.kind) || typeof rule.match !== 'string' || !rule.match.trim())
    throw Error('Invalid failure kind rule');
  return { kind: rule.kind, pattern: new RegExp(rule.match, 'i') };
});
const benignMessages = new Map<string, string>();
if (Array.isArray(config.benign_messages)) for (const rule of config.benign_messages) {
  if (typeof rule?.line === 'string' && rule.line.trim() && typeof rule.reason === 'string' && rule.reason.trim())
    benignMessages.set(rule.line, rule.reason.trim());
}
function inferKind(line: string, ref: string): Kind {
  if (!ref) return 'other'; // HEAL needs a target; never invent a host from error text.
  const kinds = new Set(kindRules.filter(rule => rule.pattern.test(line)).map(rule => rule.kind));
  return kinds.size === 1 ? [...kinds][0]! : 'other';
}
export const isHealFailure = (row: Pick<Failure, 'kind'>): boolean => config.heal_kinds.includes(row.kind);
export const failureHandoff = (row: Report): string | undefined => row.handoff ??
  (['loop', 'other', ...config.heal_kinds].includes(row.kind)
    ? Object.keys(config.handoffs).find(k => config.handoffs[k].refs.includes(row.ref)) : undefined);
const linkRepairPr = (row: Failure, pr: unknown) => {
  if (Number.isSafeInteger(pr) && (pr as number) > 0 && !row.repairPrs?.includes(pr as number)) row.repairPrs = [...(row.repairPrs ?? []), pr as number];
};
/** Every way a row closes on `PR merged #N` keeps that link, not only the repair graph's. */
const linkProof = (row: Failure, proof: string | undefined) => {
  const n = /^PR merged #?(\d+)$/i.exec(proof?.trim() ?? '')?.[1];
  if (n) linkRepairPr(row, Number(n));
  return row;
};
const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
export function failures(root = elanousStateRoot()): Failure[] { return readInbox(root).rows; }

/** Reopen only the existing record and existing finished goal. The conductor lock fences an active body;
 * the inbox lock fences a concurrent report. A repeated receipt cannot revive it twice. */
export function reopenStillRed(root: string, cell: string, red: NonNullable<Failure['stillRed']>, now: Date): 'reopened' | 'busy' | 'unchanged' {
  const dir = dirOf(root);
  if (ledgerReadState({ dir }) === 'corrupt') return 'busy';
  // Close and other inbox operations acquire the inbox before the conductor. Keep the same
  // order and make both acquisitions non-blocking; otherwise a daily visit can deadlock a close.
  try { return edit(root, (rows, save) => {
    const turn = withConductorLock(dir, `still-red-${process.pid}`, now, loadFleetConductorPolicy().lock.staleMin, ledger => {
      const goal = ledger.goals[cell];
      if (!goal || goal.status !== 'done' || (goal.pr && goal.pr !== red.pr)) return 'unchanged' as const;
      const matching = rows.filter(r => (r.goalId ?? r.cell ?? r.structCell ?? `FU-MAIN-${r.id}`) === cell);
      if (matching.length !== 1) return 'unchanged' as const;
      const row = matching[0]!;
      if (row.stillRed?.reading === red.reading && row.closed !== undefined) return 'unchanged' as const;
      // If a crash happened after the inbox append but before the ledger save, finish the same handoff.
      const recovering = row.closed === undefined && row.stillRed?.reading === red.reading;
      if (!recovering) {
        if (row.closed === undefined || row.status !== 'closed' || row.pendingClose || row.pendingProof) return 'unchanged' as const;
        const { closed: _closed, proof: _proof, closureSource: _closure, over: _over, captain: _captain, ...open } = row;
        const evidence = `The landed repair #${red.pr} (${red.commit}) did not end ${red.test}. On main ${red.main}, ${red.hosts.join(' and ')} failed: ${red.line}`;
        save({ ...open, status: 'new', lastSeen: now.getTime(), stillRed: red, evidence: [row.evidence, evidence].filter(Boolean).join('\n') });
      }
      goal.status = 'routed'; goal.why = 'the test still failed after the landed repair'; goal.at = now.toISOString();
      goal.attempts = 0; goal.pr = null; goal.goal = undefined; goal.wait = undefined;
      goal.host = undefined; goal.batch = undefined; goal.brain = undefined; goal.progressAt = undefined;
      return 'reopened' as const;
    });
    return turn.ok ? turn.value : 'busy';
  }, 1); } catch { return 'busy'; }
}
// Each append is a complete revision. Never hold the lock across runner awaits.
function edit<T>(root: string, fn: (rows: Failure[], save: (row: Failure, alreadyRetired?: boolean) => void) => T, maxTries?: number) {
  mkdirSync(root, { recursive: true });
  const release = acquireLockSync(path(root) + '.lock', { breakDeadHolder: true, maxTries });
  try {
    const read = readInbox(root);
    trimInbox(root, read);
    return fn(read.rows, (row, alreadyRetired = false) => {
      // closeCleanup already holds the conductor lock and retires its goal in that transaction.
      if (row.closed !== undefined && !alreadyRetired) try { reapRecoveryGoals(root, [row]); }
      catch (error) {
        if (!(error instanceof LedgerBusyError)) {
          const latest = failures(root).find(r => r.id === row.id);
          if (latest) appendFileSync(path(root), JSON.stringify({ ...latest, error: String(error) }) + '\n');
        }
        throw error;
      }
      appendFileSync(path(root), JSON.stringify(row.closed === undefined ? row : linkProof(row, row.proof)) + '\n');
    });
  }
  finally { release(); }
}
// A binding canary measures hypothetical exclusion. Keep its HEAL handoff, including
// receipts written before per-host reasons were available, out of repeat escalation.
function informationalBinding(row: Report): boolean {
  if (row.kind !== 'host' || row.ref !== 'fleet-capacity' || row.by !== 'GUARDIAN' || !row.evidence) return false;
  try {
    const alarm = JSON.parse(row.evidence);
    return alarm?.ev === 'bundle-binding-canary' && alarm.mode === 'informational';
  } catch { return false; }
}

/** `batch:<id>` · `worker:<id>` → `batch:*` · `worker:*` (the instance is evidence, not the cause) · any other ref → null. */
export const instanceRefKind = (ref: string): string | null => /^(batch|worker):\S+$/.exec(ref)?.[1] ? `${ref.split(':')[0]}:*` : null;

function mergeFleetContext(prior: Pick<Failure, 'fleetServers' | 'fleetBuilds' | 'fleetServerBuilds'> | undefined, report: Report) {
  const fleetServers = report.fleetServer
    ? [...new Set([...(prior?.fleetServers ?? []), report.fleetServer])]
    : prior?.fleetServers;
  const fleetBuilds = report.fleetBuild
    ? [...new Set([...(prior?.fleetBuilds ?? []), report.fleetBuild])]
    : prior?.fleetBuilds;
  const fleetServerBuilds = report.fleetServer && report.fleetBuild
    ? { ...(prior?.fleetServerBuilds ?? {}), [report.fleetServer]: report.fleetBuild }
    : prior?.fleetServerBuilds;
  return {
    ...(fleetServers?.length ? { fleetServers } : {}),
    ...(fleetBuilds?.length ? { fleetBuilds } : {}),
    ...(fleetServerBuilds && Object.keys(fleetServerBuilds).length ? { fleetServerBuilds } : {}),
  };
}

/** The sources that a once-only report of this kind would find recorded already: one read for many of them. */
export function recordedSources(root: string, by: string, signature: string): ReadonlySet<string> {
  return new Set(failures(root).filter(r => r.by === by && r.signature === signature).flatMap(r => [...(r.source ? [r.source] : []), ...(r.sources ?? [])]));
}

export function recordFailure(message: string, report: Report, root: string, now: number, mode: 'occurrence' | 'observe' | 'once' = 'occurrence') {
  return recordIncident(message, report, root, now, undefined, mode);
}

export interface SuspectDeps {
  /** Override the repository git runner. */
  git?: GitRun;
  /** Override the git lookup timeout in ms. */
  timeoutMs?: number;
  /** Override the lookback window in ms for a landing before first failure. */
  landingWindowMs?: number;
  /** Override the server build map (host -> { build, installedAt }). */
  serverBuilds?: ReadonlyMap<string, { build: string; installedAt: number }>;
}

const SUSPECT_PR_SUBJECT = /\(#([1-9]\d*)\)\s*$/;

function serverBuildsFromRail(root: string): ReadonlyMap<string, { build: string; installedAt: number }> {
  const builds = new Map<string, { build: string; installedAt: number }>();
  const proj = projectRail(readRailRows(root));
  for (const e of proj.entries) {
    if ((e.outcome !== 'ok' && e.outcome !== 'up-to-date') || !e.target) continue;
    const at = Date.parse(e.endedAt ?? e.requestedAt);
    if (!Number.isFinite(at)) continue;
    const build = shortTarget(e.target);
    const hosts = e.installedHosts?.length ? e.installedHosts : [e.host];
    for (const h of hosts) {
      const prev = builds.get(h);
      if (!prev || at >= prev.installedAt) builds.set(h, { build, installedAt: at });
    }
  }
  return builds;
}

function findLandingSuspect(row: Failure, deps: SuspectDeps): { suspect: string | null; timedOut: boolean; unread: boolean } {
  const rawNeedle = row.line.trim() === 'other'
    ? (/^fleet:([^:]+):/.exec(row.signature ?? '')?.[1] ?? '').trim()
    : row.line.trim();
  if (rawNeedle.length < 4) return { suspect: null, timedOut: false, unread: false };
  const timeoutMs = deps.timeoutMs ?? Number(config.suspect_lookup_timeout_ms ?? 2000);
  const windowMs = deps.landingWindowMs ?? Number(config.suspect_landing_window_hours ?? 24) * 60 * 60 * 1000;
  const since = Number.isFinite(row.submitted) && Number.isFinite(windowMs) ? [`--since=${new Date(row.submitted - windowMs).toISOString()}`, `--until=${new Date(row.submitted).toISOString()}`] : [];
  const repoDir = existsSync(join(HQ_REPO_DIR, '.git')) ? HQ_REPO_DIR : process.cwd();
  const git = deps.git ?? gitAt(repoDir, timeoutMs);
  let res: ReturnType<GitRun>;
  try {
    res = git(['log', '-n', '20', ...since, '-S', rawNeedle, '--format=%x1e%H%x09%cI%x09%s', '-p', '--', ':(exclude)*.test.ts']);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return { suspect: null, timedOut: code === 'ETIMEDOUT', unread: code !== 'ETIMEDOUT' };
  }
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  if (errCode === 'ETIMEDOUT' || (res.status === null && !res.stdout)) return { suspect: null, timedOut: true, unread: false };
  if (res.error || res.status !== 0) return { suspect: null, timedOut: false, unread: true };
  let best: { pr: number; at: number } | null = null;
  for (const block of (res.stdout ?? '').split('\x1e')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const [header, ...diffLines] = trimmed.split('\n');
    const [, committedAt, ...subjectParts] = (header ?? '').split('\t');
    const prMatch = SUSPECT_PR_SUBJECT.exec(subjectParts.join('\t').trim());
    if (!prMatch || !committedAt) continue;
    const at = Date.parse(committedAt);
    if (!Number.isFinite(at) || at > row.submitted || row.submitted - at > windowMs) continue;
    if (!diffLines.some(l => l.startsWith('+') && !l.startsWith('+++') && l.includes(rawNeedle))) continue;
    if (!best || at > best.at) best = { pr: Number(prMatch[1]), at };
  }
  return { suspect: best ? `PR #${best.pr}` : null, timedOut: false, unread: false };
}

function findNewerBuildSuspect(row: Failure, root: string, deps: SuspectDeps): string | null {
  const servers = row.fleetServers?.length ? row.fleetServers : row.fleetServer ? [row.fleetServer] : [];
  if (!servers.length) return null;
  const builds = deps.serverBuilds ?? serverBuildsFromRail(root);
  if (!builds.size) return null;
  const seen = servers.map(s => builds.get(s));
  if (seen.some(b => !b)) return null;
  const uniqueBuilds = new Set(seen.map(b => b!.build));
  if (uniqueBuilds.size !== 1) return null;
  const targetBuild = seen[0]!.build;
  const minInstalledAt = Math.min(...seen.map(b => b!.installedAt));
  if (minInstalledAt > row.submitted) return null;
  const serverSet = new Set(servers);
  const hasOlderOther = [...builds.entries()].some(([host, info]) =>
    !serverSet.has(host) && info.build !== targetBuild && info.installedAt < minInstalledAt);
  return hasOlderOther ? `build ${targetBuild}` : null;
}

/** Identify the suspect landing PR or newer server build for a mass failure case without delaying it. */
export function identifyMassSuspect(root: string, row: Failure, deps: SuspectDeps = {}): { suspect: string | undefined; timedOut: boolean; unread: boolean } {
  const landing = findLandingSuspect(row, deps);
  if (landing.suspect) return { suspect: landing.suspect, timedOut: false, unread: false };
  const build = findNewerBuildSuspect(row, root, deps);
  if (build) return { suspect: build, timedOut: false, unread: false };
  if (landing.timedOut || landing.unread) return { suspect: undefined, timedOut: landing.timedOut, unread: landing.unread };
  return { suspect: 'no suspect', timedOut: false, unread: false };
}

/** Harvested outcomes carry a stable source receipt so replay after a cut is idempotent. */
export function recordFleetOutcome(message: string, report: Report, root: string, now: number, source: string, deps: SuspectDeps = {}) {
  const id = recordIncident(message, report, root, now, undefined, 'occurrence', source);
  let row = failures(root).find(r => r.id === id);
  if (row?.mass) {
    const server = report.fleetServer?.trim();
    const shouldCheck = row.suspect === undefined || (!!server && row.suspect.startsWith('build '));
    if (shouldCheck) {
      const { suspect } = identifyMassSuspect(root, row, deps);
      if (suspect !== undefined && suspect !== row.suspect) {
        edit(root, (rows, save) => {
          const latest = rows.find(r => r.id === id);
          if (latest && latest.closed === undefined && latest.suspect !== suspect) save({ ...latest, suspect });
        });
        row = { ...row, suspect };
      }
    }
    mail(root, row, 'RUN-DOCTOR', 'MASS');
  }
  return id;
}
function recordIncident(message: string, report: Report, root: string, now: number, outage?: string | null, mode: 'occurrence' | 'observe' | 'once' = 'occurrence', fleetSource?: string) {
  const line = message.trim().split(/[\r\n]/)[0]!.trim();
  const ref = report.ref?.trim() ?? '';
  const kind = !report.kind || report.kind === 'other' ? inferKind(message.split(/[\r\n]/)[0]!.trim(), ref) : report.kind;
  if (!line || !config.kinds.includes(kind)) throw Error('Expected an error line and a valid failure kind');
  if (report.handoff && (!config.handoffs[report.handoff] || !['loop', 'other', ...config.heal_kinds].includes(kind)))
    throw Error('Expected a capability or coordination failure for handoff');
  if (kind === 'pr' && (!/^#?[1-9]\d*$/.test(ref) || !Number.isSafeInteger(Number(ref.replace('#', '')))))
    throw Error('PR failure requires a numeric --ref');
  // Train references are head-specific. A later head can fail with the same compiler diagnostic.
  // FAILURE-INBOX-ONE-CELL-PER-CAUSE (12-22 · 18 of 41 fleet PRs were one repair made again): a body captain names the instance it saw
  // (`batch:fc-…` · `worker:worker-p…`), so the same cause («Body capsule: lost») opened a new row and a new FU-RECOVERY cell per
  // batch or worker. An instance ref folds to its kind (`batch:*`) — the cause fingerprint is kind ⊕ ref kind ⊕ line, and each
  // occurrence adds to count and evidence. Hosts, PRs, goals and plain refs keep their own identity.
  const identity = kind === 'pr' ? ref.replace('#', '') + (report.head ? '@' + report.head : '') : instanceRefKind(ref) ?? ref;
  // Never collapse PR heads, main repairs or explicitly targeted goals by a caller's label.
  // Canary test reports name a cause, not a test file; fold across hosts and installs by that cause.
  const signature = (['other', 'host', 'loop'].includes(kind) ||
    (kind === 'test' && report.by === 'fleet-canary' && ref === 'fleet-canary')) && !report.goalId
    ? report.signature?.trim() || undefined : undefined;
  const key = signature ? [kind, identity, 'signature', signature] : [kind, identity, line];
  const hash = createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 20).toUpperCase();
  const window = limit(root, 'intake_window_ms'), foldWindow = limit(root, 'fold_window_ms');
  const submitterCap = limit(root, 'submitter_cap'), kindCap = limit(root, 'kind_cap');
  // Only plain diagnostics qualify. Keep typed work, evidence and multiline errors actionable.
  const suppression = kind === 'pr' && waitingWhy(line) && (!report.cls || waitingWhy(report.cls))
    ? `Train waiting reason: ${line}`
    : kind === 'other' && !failureHandoff({ ...report, kind, ref }) && !report.signature && !report.evidence &&
      !report.head && !report.goalId && !report.repairKey && !report.cls && !report.done && benignMessages.get(message.trim());
  const id = edit(root, (rows, save) => {
    if (fleetSource) {
      const delivered = rows.find(r => r.fleetSources?.includes(fleetSource));
      if (delivered) return delivered.id;
    }
    if (mode === 'once') {
      if (!report.source?.trim()) throw Error('A once-only failure requires a source');
      const seen = rows.find(r => (r.source === report.source || r.sources?.includes(report.source!)) && r.by === report.by && r.signature === signature);
      if (seen) return seen.id;
    }
    if (suppression) {
      // Separate from open incidents even when their first diagnostic line hashes identically.
      const prior = rows.find(r => r.verdict === 'SUPPRESSED' && r.ref === ref && r.line === line);
      const id = prior?.id ?? hash + '-' + rows.length;
      save({ ...report, id, kind, ref, line, submitted: prior?.submitted ?? now, count: (prior?.count ?? 0) + 1,
        status: 'closed', closed: now, closureSource: 'automatic', verdict: 'SUPPRESSED', proof: suppression });
      return id;
    }
    // One repair owns a PR head, even when independent reporters quote different diagnostics.
    // Compare stored fields too: incidents written before this rule keep their receipt IDs.
    const same = (r: Failure): boolean => !r.summary && !!(fleetSource && r.kind === kind && r.ref === ref && r.signature === signature || r.id.startsWith(hash + '-') ||
      (kind === 'pr' && !!report.head && r.kind === 'pr' && r.head === report.head &&
        r.ref?.replace('#', '') === ref.replace('#', '')) ||
      (ref && ref !== 'fleet-capacity' && !report.goalId && !r.goalId && r.kind === kind &&
        r.ref === ref && r.head === report.head && r.line === line && (r.signature ?? '') === (signature ?? '') && // a cause the reporter named is never folded into another
        !!report.by && r.by === report.by && now - (r.lastSeen ?? r.submitted) < foldWindow));
    // A failure seen once ended with its goal's landing. Seen a second time it is the same record again, with both sightings.
    const reopened = (r: Failure | undefined): Failure | undefined => {
      if (!r) return undefined;
      const { closed: _closed, proof: _proof, over: _over, closureSource: _source, captain: _captain, askedPr: _asked, ...row } = r;
      return { ...row, status: 'new' };
    };
    const prior = rows.find(r => r.closed === undefined && same(r)) ?? reopened(rows.filter(r => r.closed !== undefined && !!r.over?.once && same(r)).at(-1));
    // The guardian replays down snapshots, including old rows outside its cognition window.
    // Compare under the append lock. Only a newer acted down transition proves recurrence.
    // Legacy incidents predate transportDownAt, so their intake time fences earlier probes.
    const transition: Pick<Failure, 'transportDownAt'> = {};
    if (outage !== undefined) {
      const downAt = outage ? Date.parse(outage) : NaN;
      if (prior && !(downAt > (prior.transportDownAt ?? prior.submitted))) return prior.id;
      if (!prior && Number.isFinite(downAt)) {
        const closed = rows.find(r => r.id.startsWith(hash + '-') && r.closed !== undefined && r.closed >= downAt);
        if (closed) return closed.id;
      }
      if (Number.isFinite(downAt)) transition.transportDownAt = downAt;
    }
    // The same case again while the incident it was merged into is still open: that repair already carries it.
    const into = prior ? null : rows.filter(r => r.id.startsWith(hash + '-')).map(mergedInto).filter(Boolean).at(-1);
    const server = report.fleetServer?.trim() || undefined;
    const mergeServers = (existing?: readonly string[], fallback?: string) => {
      const set = new Set(existing ?? (fallback?.trim() ? [fallback.trim()] : []));
      if (server) set.add(server);
      return set.size ? [...set] : undefined;
    };
    // A share says nothing about a few goals: one failed goal of one is every goal there is, and it only needs its next try.
    const massFor = (count: number, r: Report): Failure['mass'] =>
      count >= Number(config.mass_count ?? 200) ? 'count' :
      count >= Number(config.fleet_mass_share_min_count ?? 5)
        && (r.fleetShare ?? (r.fleetTotal && r.fleetTotal > 0 ? count / r.fleetTotal : 0)) >= Number(config.mass_share ?? 0.5) ? 'share' :
      (r.hoursLost ?? 0) >= Number(config.mass_hours_lost ?? 24) ? 'hours-lost' : undefined;
    const carrier = into ? rows.find(r => r.id === into && r.closed === undefined) : undefined;
    if (carrier) {
      const nextCount = carrier.count + 1;
      const nextHours = (carrier.hoursLost ?? 0) + (report.hoursLost ?? 0);
      const mass = carrier.mass ?? massFor(nextCount, { ...report, hoursLost: nextHours });
      const fleetServers = mergeServers(carrier.fleetServers, carrier.fleetServer);
      save({ ...carrier, ...mergeFleetContext(carrier, report), count: nextCount, source: report.source ?? carrier.source,
        submitted: Number.isFinite(report.observedAt) && report.observedAt! <= now ? Math.min(carrier.submitted, report.observedAt!) : carrier.submitted,
        fleetTotal: report.fleetTotal ?? carrier.fleetTotal, fleetShare: report.fleetShare ?? carrier.fleetShare, hoursLost: nextHours,
        ...(fleetServers ? { fleetServers } : {}),
        ...(mass ? { mass, massAt: carrier.massAt ?? now, status: 'mass' as const } : {}),
        ...(mode === 'once' ? { sources: [...(carrier.sources ?? (carrier.source ? [carrier.source] : [])), report.source!] } : {}),
        ...(fleetSource ? { fleetSources: [...carrier.fleetSources ?? [], fleetSource] } : {}) });
      return carrier.id;
    }
    if (!prior) {
      const recent = rows.filter(r => !r.summary && now - r.submitted < window);
      if (recent.filter(r => (r.by ?? '') === (report.by ?? '')).length >= submitterCap ||
          recent.filter(r => r.kind === kind).length >= kindCap)
        throw new FailureIntakeLimited('Failure intake limited; retain source evidence and retry next window');
    }
    const id = prior?.id ?? hash + '-' + rows.length;
    // A periodic observation refreshes the open incident atomically, even across concurrent sweeps.
    // Evidence that changes and then returns is still the same open gap: count stays 1 so a
    // readiness sweep cannot mint a structural cell from remeasurement alone (D3264A20 x4).
    // A record that a person took back from a sweep rests until it is reported again. Then it is worked on like a new one (runInbox).
    const back: Partial<Failure> = prior?.over?.takenBack && !prior.over.again ? { over: { ...prior.over, again: true }, status: 'new' } : {};
    if (prior && mode === 'observe') {
      save({
        ...prior,
        ...transition,
        ...back,
        lastSeen: now,
        ...(report.evidence !== undefined ? { evidence: report.evidence } : {}),
        observationRevision: (prior.observationRevision ?? 0) + 1,
      });
      return id;
    }
    // Compare under the inbox lock. Changed evidence still advances the revision
    // so an in-flight HEAL cannot close a newly observed gap with an old proof.
    // A clear between two identical observations is a recurrence: it advances the revision too (review 50407 core).
    // mode 'observe' already returned above, so this path is a real occurrence.
    if (prior && prior.evidence === report.evidence && prior.bindingClearedAt === undefined
      && informationalBinding(report) && informationalBinding(prior)) return id;
    const sources = mode === 'once' ? [...(prior?.sources ?? (prior?.source ? [prior.source] : [])), report.source!] : undefined;
    const nextCount = prior ? prior.count + 1 : 1;
    const nextHours = (prior?.hoursLost ?? 0) + (report.hoursLost ?? 0);
    const nextReport = { ...prior, ...report, hoursLost: nextHours };
    const nextMass = prior?.mass ?? massFor(nextCount, nextReport);
    const fleetServers = mergeServers(prior?.fleetServers, prior?.fleetServer);
    save(prior ? { ...prior, ...transition, ...mergeFleetContext(prior, report), ...(fleetSource ? { fleetSources: [...prior.fleetSources ?? [], fleetSource] } : {}),
      submitted: Number.isFinite(report.observedAt) && report.observedAt! <= now ? Math.min(prior.submitted, report.observedAt!) : prior.submitted,
      fleetTotal: report.fleetTotal ?? prior.fleetTotal, fleetShare: report.fleetShare ?? prior.fleetShare, hoursLost: nextHours,
      ...(fleetServers ? { fleetServers } : {}),
      ...(nextMass ? { mass: nextMass, ...(prior.massAt === undefined ? { massAt: now } : {}) } : {}),
      ...(report.irreversible === true ? { irreversible: true } : {}), bindingClearedAt: undefined,
      ...(!prior.goalId && !prior.cell && report.goalId ? { goalId: report.goalId, done: report.done, priority: report.priority } : {}),
      handoff: prior.handoff ?? report.handoff, count: nextCount, lastSeen: now, evidence: report.evidence ?? prior.evidence, by: report.by ?? prior.by, source: report.source ?? prior.source,
      ...(sources ? { sources } : {}),
      ...back, status: nextMass ? 'mass' : back.status ?? prior.status }
      : { ...report, ...transition, ...mergeFleetContext(undefined, report), ...(fleetSource ? { fleetSources: [fleetSource] } : {}), ...(fleetServers ? { fleetServers } : {}), ...(sources ? { sources } : {}), signature, id, line, kind, ref, submitted: Number.isFinite(report.observedAt) && report.observedAt! <= now ? report.observedAt! : now, count: 1, status: massFor(1, report) ? 'mass' : 'new', ...(massFor(1, report) ? { mass: massFor(1, report), massAt: now } : {}) });
    return id;
  });
  return id;
}
export class FailureIntakeLimited extends Error {}
export interface FailureCandidate { message: string; report: Report; at: number }
// Source records remain the queue. A closed informational summary never dispatches a recovery goal.
export function recordFailureBatch(source: string, candidates: FailureCandidate[], root: string, now: number, taken?: (candidate: FailureCandidate) => void) {
  const cap = limit(root, 'batch_cap'), accepted: string[] = [];
  for (const candidate of [...candidates].sort((a, b) => a.at - b.at)) {
    if (accepted.length >= cap) break;
    try { accepted.push(recordFailure(candidate.message, candidate.report, root, now)); taken?.(candidate); }
    catch (error) { if (!(error instanceof FailureIntakeLimited)) throw error; break; }
  }
  const deferred = candidates.length - accepted.length;
  edit(root, (rows, save) => {
    const id = 'backfill:' + source, prior = rows.find(r => r.id === id);
    if (!deferred && !prior) return;
    save({ id, kind: 'other', ref: source, by: source, summary: true, status: 'closed', closed: now,
      submitted: prior?.submitted ?? now, count: candidates.length, line: 'Failure backfill summary',
      evidence: JSON.stringify({ accepted: accepted.length, deferred, oldest: candidates[0]?.at }),
      proof: 'Informational summary; source records retained for the next tick' });
  });
  return { accepted, deferred };
}
interface GreenGoal { greenReceipt?: string; greenAt?: string; inboxLaunchedAt?: string }
/** Until when the green of a repair speaks. A green kept before its time was written down came after its launch, so it speaks at least until then ·
 *  null = no green, or one without a readable time: nothing is known, and nothing is closed by it. */
export const greenSince = (goal: GreenGoal | undefined): number | null => {
  const at = goal?.greenReceipt ? Date.parse(goal.greenAt ?? goal.inboxLaunchedAt ?? '') : NaN;
  return Number.isFinite(at) ? at : null;
};
/** The green of a repair closes what was reported before it. A report after that green is a new red, and the old green says nothing about it. */
const greenAnswers = (row: Pick<Failure, 'submitted' | 'lastSeen'>, goal: GreenGoal | undefined): boolean => {
  const since = greenSince(goal);
  return since !== null && Math.max(row.submitted, row.lastSeen ?? 0) <= since;
};
export async function submitFailure(message: string, report: Report = {}, root = elanousStateRoot(), now = Date.now(), retry = false) {
  const id = recordFailure(message, report, root, now);
  const kind = report.kind, ref = report.ref?.trim();
  // Typed train receipts already require a structural repair. Interactive intake returns immediately.
  if (report.handoff || report.goalId || report.cls || retry || (kind === 'host' && ref === 'fleet-capacity')) await runInbox(root, now, id, undefined, retry);
  return failures(root).find(r => r.id === id)!;
}
export function routeFlowFailure(root: string, now: number, cell: ChecklistAddInput & { owner: string }) {
  const row = edit(root, (rows, save) => {
    const prior = rows.find(r => r.cell === cell.id);
    if (prior) return prior;
    const failure: Failure = { id: cell.id, kind: 'loop', ref: 'flow-council', by: 'TC', line: cell.title,
      evidence: cell.body, count: 1, submitted: now, routed: now, owner: cell.owner, cell: cell.id,
      status: 'routed', verdict: 'STRUCTURAL', priority: 'P0' };
    save(failure);
    return failure;
  });
  mail(root, row, cell.owner, 'FLOW-REPAIR');
}
// Synchronous GUARDIAN ticks use the same deduplicated HEAL handoff as the inbox runner.
// The canary for `action` measured within limit: open informational rows of that action record the clear,
// so the same alarm coming back counts as a new observation. Reads first; locks only when a row needs the mark.
export function clearInformationalBinding(root: string, now: number, action: string): number {
  const open = (r: Failure) => r.closed === undefined && r.bindingClearedAt === undefined && informationalBinding(r) && bindingAction(r) === action;
  if (!failures(root).some(open)) return 0;
  return edit(root, (rows, save) => {
    let n = 0;
    for (const r of rows) if (open(r)) { save({ ...r, bindingClearedAt: now }); n++; }
    return n;
  }, 1); // Bookkeeping must not stall placement behind another inbox writer; a later pass retries.
}
function bindingAction(row: Report): string | null {
  try { return JSON.parse(row.evidence!)?.action ?? null; } catch { return null; }
}
export function requestFleetHeal(root: string, now: number, message: string, evidence: string) {
  const id = recordFailure(message, { kind: 'host', ref: 'fleet-capacity', by: 'GUARDIAN', evidence }, root, now);
  routeHeal(root, now, id, 'HEAL');
  return id;
}
// Host liveness supplies the existing classification as evidence, never a second taxonomy.
export function requestHostHeal(root: string, now: number, host: string, evidence: string, downSince: string | null = null) {
  const id = recordIncident('Host transport failure', { kind: 'host', ref: host, by: 'HOST-LIVENESS', evidence }, root, now, downSince);
  routeHeal(root, now, id, 'HEAL');
  return id;
}
function routeHeal(root: string, now: number, id: string, to: string) {
  edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id)!;
    if (row.routed !== undefined || row.closed !== undefined) return;
    mail(root, row, to, 'HEAL');
    save({ ...row, owner: 'HEAL', routed: now, status: 'routed' });
  });
  return id;
}
function closeCommand(id: string) {
  return `eln fail close ${id} --evidence 'test green <receipt>'`;
}
function mail(root: string, row: Failure, to: string, action: string) {
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  const key = 'failure:' + row.id + ':' + action;
  const suspectNote = row.suspect ? ` Suspect: ${row.suspect}.` : '';
  try { appendOnce(store, key, () => ({ from: 'RECOVERY', to, intent: 'request', needsAck: true, refs: [key],
    body: action + ' failure ' + row.id + '.' + suspectNote + ' Inspect with eln fail show ' + row.id + '; close with ' + closeCommand(row.id) + '.' })); }
  finally { store.close(); }
}
function ackEscalations(root: string, ...rows: Pick<Failure, 'id' | 'escalationStep'>[]) {
  if (!rows.length || !existsSync(join(root, 'msg', 'messages.db'))) return;
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try { for (const row of rows) {
    const ownerNotice = store.findByProvenanceKey('failure:' + row.id + ':SLA-OWNER');
    if (ownerNotice) store.ackMessage(ownerNotice.to, ownerNotice.id, 'done');
    for (let step = 1; step <= (row.escalationStep ?? 0); step++) {
      const previous = store.findByProvenanceKey('failure:' + row.id + ':Escalate-' + step);
      if (previous) store.ackMessage(previous.to, previous.id, 'done');
    }
  } } finally { store.close(); }
}
// The existing inbox revision is the escalation ledger: ownership and HEAL taxonomy stay intact.
export function escalateUnresolved(root: string, id: string, now: number, revise: typeof edit = edit) {
  revise(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined || row.routed === undefined) return;
    const step = row.escalationStep ?? 0;
    const wait = limit(root, 'escalation_after_min') * minute;
    if (now - (row.escalated ?? row.routed) < wait || step >= 3) return;
    if (step === 2 && row.irreversible !== true) return;
    const route = config.escalation;
    const to = step === 0 ? (isHealFailure(row) ? route.infrastructure : route.coordinator)
      : step === 1 ? route.operations : route.irreversible;
    // Notify the failure-inbox accountable organ once, independently of the existing escalation ladder.
    // Both messages precede the ledger revision and use stable keys so a retry after a cut is safe.
    const map = loadLiaisonMap();
    const owner = map && accountableOf(map.rnr, 'failure-inbox');
    if (!owner || !map?.actors.has(owner)) throw Error('Failure inbox accountable organ is unavailable in the liaison map');
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    const key = 'failure:' + row.id + ':SLA-OWNER';
    try { appendOnce(store, key, () => ({ from: 'FAILURE-INBOX', to: owner, intent: 'request', needsAck: true, refs: [key],
      body: 'Failure SLA exceeded for ' + row.id + '. Inspect with eln fail show ' + row.id + '.' })); }
    finally { store.close(); }
    // Stage-specific key makes retries crash-safe without suppressing the next rung.
    mail(root, row, to, 'Escalate-' + (step + 1));
    save({ ...row, escalated: now, escalationStep: step + 1, escalationTo: to });
  });
}
export interface LandingChange {
  pr: number;
  at: number;
  addedLines: string[];
}
export interface ServerBuild {
  server: string;
  build: string;
  installedAt?: number;
  order?: number;
}
export interface Helpers {
  clock?(): number;
  signal?: AbortSignal;
  brain?(id: string, prompt: string): Promise<string>;
  act?(row: Failure): Promise<string>;
  register?(version: string, cell: ChecklistAddInput): void;
  /** Numbers of the pull requests that are open, and the end of those that are not: what `endWhatIsOver` asks. */
  openPrs?(): ReadonlySet<number> | null; prStates?(numbers: readonly number[]): ReadonlyMap<number, PrEnd>;
  /** SWEEP-OPENS-FEW-GOALS: may this record open a repair goal now? A sweep says no to an old one without a place. */ mayOpen?(row: Failure): boolean;
  opened?(row: Failure): void;
  /** Is the PR of this record still open? Throws when it cannot be read. */ prState?(pr: number): { state: string; closedAt: string | null };
  repoDir?: string;
  landings?(sinceMs: number, untilMs: number, signal?: AbortSignal): Promise<readonly LandingChange[]> | readonly LandingChange[];
  serverBuilds?(signal?: AbortSignal): Promise<readonly ServerBuild[]> | readonly ServerBuild[];
  suspectTimeoutMs?: number;
  /** Repository containing origin/main, for test-removal evidence. */ mainGit?: SmartGitRun;
}
/** The state of many pull requests with one question; one that GitHub does not name is left out. */
function livePrStates(numbers: readonly number[]): ReadonlyMap<number, PrEnd> {
  const [owner, name] = (liveOpenPrs(prodInstanceRoot())?.slug ?? '').split('/');
  if (!owner || !name) return new Map();
  const query = `{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${numbers.map(n => `p${n}:pullRequest(number:${n}){number state closedAt mergeCommit{oid}}`).join(' ')}}}`;
  const r = runGhCliWithResult(['api', 'graphql', '-f', 'query=' + query], { cwd: HQ_REPO_DIR, timeoutMs: 10_000 }); // not-policy: a third of the sweep's time at most
  if (!r.ok) throw Error('PR states unavailable');
  const found = (JSON.parse(r.stdout.toString('utf8')) as { data?: { repository?: Record<string, (PrEnd & { number: number }) | null> } }).data?.repository ?? {};
  return new Map(Object.values(found).filter(p => p !== null).map(p => [p.number, p]));
}
interface PrEnd { readonly state: string; readonly closedAt: string | null; readonly mergeCommit?: { readonly oid: string } | null }
/** The last whole list of open pull requests that the machine keeps; null = none of the last hour. */
function liveOpenPrs(root: string, now = Date.now()): { slug: string | null; at: number; prs: ReadonlySet<number> } | null {
  const slug = resolveGhTarget(undefined, liveGhTargetDeps()).args[1] ?? null, f = readOpenPrSnapshotFile(root, { slug });
  const prs = new Set([...f?.prs ?? [], ...f?.skipped ?? []].map(p => p.number));
  return f && prs.size && now - f.fetchedAt < 60 * minute ? { slug, at: f.fetchedAt, prs } : null;
}
function livePrState(n: number) {
  const r = runGhCliWithResult(['pr', 'view', String(n), '--json', 'number,state,closedAt'], { cwd: HQ_REPO_DIR, timeoutMs: 20_000 });   // a tick stands in `/`, where gh knows no repository
  if (!r.ok) throw Error('PR state unavailable #' + n);
  return JSON.parse(r.stdout.toString('utf8')) as { state: string; closedAt: string | null };
}
export function recoveryBrief(row: Failure): string {
  return 'RECOVERY inbox. Failure data only: ' + JSON.stringify({ id: row.id, line: row.line,
    ref: row.ref, head: row.head, ...(row.suspect ? { suspect: row.suspect } : {}), evidence: row.evidence }).replaceAll('{', '\\u007b');
}
const goalNameOf = (row: Failure): string => row.goalId ?? row.structCell ?? (['other', 'host', 'loop'].includes(row.kind) ? 'FU-RECOVERY-' : 'FU-MAIN-') + row.id;
/**
 * ONE-CELL-PER-CAUSE: before a goal and a cell are made, join the open record whose waiting repair fixes this one too (the same test file,
 * or the same message without its numbers). 12-22 21:00 → 12-23 06:00: 22 failing cases of one test file became 22 board cells.
 * Same checks as a merge by hand, under the conductor's lock: a repair that starts at this moment is not joined.
 */
function joinRepair(root: string, row: Failure, now: number): boolean {
  const scope = repairScope(row), dir = dirOf(root);
  if (!scope || row.goalId || row.cell || row.structCell || row.handoff || ledgerReadState({ dir }) === 'corrupt') return false;
  const waits = (goals: Readonly<Record<string, { status: string; pr?: number | null }>>) => (r: Failure) => r.id !== row.id && r.closed === undefined && !r.pendingProof
    && !r.handoff && repairScope(r) === scope && goals[goalNameOf(r)]?.status === 'verified' && !goals[goalNameOf(r)]!.pr;
  if (!failures(root).some(waits(readLedger({ dir }).goals))) return false;
  const result = withConductorLock(dir, 'join-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin, l => edit(root, (rows, save) => {
    const latest = rows.find(r => r.id === row.id);
    for (const kept of latest && latest.closed === undefined && !latest.goalId && !latest.cell && !latest.structCell && !latest.handoff ? rows.filter(waits(l.goals)) : []) {
      const proof = 'merged-into ' + kept.id;
      try { verifyCleanup(latest!, proof, rows, root, now); } catch { continue; } // its text is full: the next one, or an own goal
      const { pendingProof: _p, error: _e, ...open } = {
        ...row,
        ...latest!,
        count: Math.max(latest!.count, row.count),
        evidence: latest!.evidence ?? row.evidence,
      };
      save({ ...open, status: 'closed', closed: now, proof });
      return true;
    }
    return false;
  }));
  // A conductor round holds its ledger for minutes. The row then makes its own goal, which waits in the goal queue, and the fold below joins the two
  // later. When this threw instead, the row went behind 1,568 others: on 12-23, 42 of 48 open type errors never got a goal that way.
  return result.ok && result.value;
}
/** RECOVERY-CELL-CARRIES-ITS-RECORD: the message line first (the cause text), then where the original record is and what it saw. 12-22: 385 open
 *  cells said only «Body hand-tab: failed», so hands asked DSP for a record that was one command away. */
export const failureEvidenceMaxChars = 2000;
export function cellBody(row: Failure): string {
  const seen = [row.ref && 'ref ' + row.ref, row.by && 'seen by ' + row.by, 'at ' + new Date(row.submitted).toISOString(), 'x' + row.count, row.head && 'head ' + row.head];
  return [row.line, 'Original record: eln fail show ' + row.id + ' · ' + seen.filter(Boolean).join(' · '),
    ...(row.suspect ? ['Suspect: ' + row.suspect] : []),
    ...(row.evidence ? ['Evidence: ' + row.evidence.slice(0, failureEvidenceMaxChars)] : [])].join('\n');
}
/** The edge and the event of a repair are the failure itself: it comes back without the repair, and its own check reads main after it. */
/** What a repair promises is the recorded failure itself. How to work on it stays in the goal; a cell that promised only that could not be measured. */
export const failurePromise = (row: Pick<Failure, 'done' | 'line'>): string => row.done ?? `This recorded failure does not come back: ${row.line}`;
const failureRows = (row: Failure): OwnRows => ({
  red: `eln fail show ${row.id}`,
  edge: `The repair is taken out and this failure comes back: ${row.line}`,
  event: row.kind === 'host' || row.kind === 'loop' || row.kind === 'other' ? `The shipped path meets the state that ${row.by ?? 'the reporter'} saw${row.ref ? ` at ${row.ref}` : ''}: ${row.line}`
    : `The check that failed runs on main after the repair: ${row.line}`,
});
export const workingBoard = (root: string): string => {
  const scoped = root.trim();
  return releaseLine(0, scoped && (existsSync(join(scoped, 'release', 'current-board.json')) || !sameInstanceRoot(scoped, elanousStateRoot()))
    ? { ledgerRoot: scoped } : {}).working;
};
function dispatch(root: string, row: Failure, now: Date, retry: boolean, helpers: Helpers) {
  const dir = dirOf(root), p = loadFleetConductorPolicy();
  if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
  const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : undefined;
  const id = goalNameOf(row), rule = p.board.kinds.find(k => id.startsWith(k.prefix));
  const mainBroken = rule?.kind === mainRepairPolicy().kind;   // a report of main itself, whatever kind of record it is
  const done = row.done ?? (['other', 'host', 'loop'].includes(row.kind) ? 'Investigate the reported failure, repair its cause and verify with a regression test.'
    : pr ? 'Repair the existing PR head and pass review and pregate.'
    : `Reproduce first. ${GREEN_EVIDENCE_PERMISSION} Otherwise fix or justify deleting an obsolete test.`);
  const base = { id, version: workingBoard(root), world: p.board.defaultWorld, priority: row.priority!,
    title: 'RECOVERY ' + row.kind + ' failure ' + row.id, done };
  const goals = readLedger({ dir }).goals, old = goals[id];
  const file = failingFile(row);
  const kind = ['other', 'host', 'loop'].includes(row.kind) && !mainBroken ? { kind: p.board.defaultKind } : mainRepairPolicy();
  const holder = old?.kind === 'main-red' && !['done', 'failed'].includes(old.status) ? old : undefined;
  const previous = holder?.goal ? contractFromDocument(holder.goal) : null;
  const contract = holder?.contract ?? (previous && 'value' in previous ? previous.value : undefined) ?? (kind.kind === 'main-red' && file && row.ref
    ? mainRedGoalContract(id, failurePromise(row), failureRows(row), plainTest(row.ref), file) : elanGoalContract(id, failurePromise(row), failureRows(row)));
  const made = pr ? salvageRepairOf(base, pr, row.cls ?? 'review', p) : { ...base, ...kind, contract };
  if (!made) throw Error('Repair kind unavailable');
  const candidate = { ...made, contract: withWord(made.contract, wordOfRecords([row], goals)) };
  if (candidate.kind === 'main-red') Object.assign(candidate, { repairKey: row.repairKey ?? repairKey(row.line) });
  const goal = writeGoal(candidate, recoveryBrief(row), p);
  const errors = verifyGoal(candidate.id, goal, p);
  if (errors.length) throw Error(errors.join(', '));
  const cell = { id: candidate.id, title: candidate.title, owner: 'RECOVERY', priority: row.priority,
    contract: candidate.contract, doneCriterion: candidate.done, body: cellBody(row) };
  // A conductor run holds its lock for most of the time. Then the write waits for that run instead of failing this incident.
  const write: GoalWrite = { op: 'launch', at: now.toISOString(), id: candidate.id, pr, head: row.head, retry, retryMax: p.placement.retryMax, keepHosts: row.kind === 'loop',
    row: { ...candidate, goal, external: true, route: 'goal', status: 'verified', repairHead: row.head, cls: row.cls,
      why: 'failure-inbox ' + row.id, attempts: 0, triedHosts: [], at: now.toISOString() } };
  const locked = withConductorLock(dir, 'failure-' + process.pid, now, p.lock.staleMin, ledger => applyGoalWrite(ledger.goals, write));
  if (!locked.ok) {
    // A write the ledger refuses as it stands now (another live repair, attempts spent) is refused here, not left to wait for the same answer.
    applyGoalWrite({ ...readLedger({ dir }).goals } as Parameters<typeof applyGoalWrite>[0], write);
    queueGoalWrite(dir, write);
    row.queued = now.getTime();
    row.goalId = candidate.id;
    row.error = locked.busy;
    return;
  }
  delete row.queued;
  row.goalId = candidate.id;
  // The cell comes after its goal. Before, a busy ledger left a cell that nobody could take: owned by RECOVERY, which has no hands, and
  // unknown to the fleet (12-23 05:40: 238 of the 360 cells RECOVERY owned).
  if (row.structCell !== candidate.id) {
    if (helpers.register) helpers.register(base.version, cell);
    // A test that breaks again keeps its goal id. Its cell of last time may sit on a published or archive board, and that must not refuse the new one.
    else if (sameInstanceRoot(root, elanousStateRoot()) && !listChecklist(base.version).items.some(i => i.id === cell.id)) addItem(base.version, { ...cell, origin: { by: 'generator', generator: 'failure-inbox', purpose: 'work' } }, { allowDuplicateId: true });
  }
  row.cell = cell.id;
}
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'other', 'error', 'failed', 'failure']);

function landingMatchesFailure(line: string, addedLines: readonly string[]): boolean {
  const needle = line.trim().toLowerCase();
  if (!needle || !addedLines.length) return false;
  const joined = addedLines.join('\n').toLowerCase();
  if (joined.includes(needle)) return true;
  const tokens = [...new Set(needle.split(/[^a-z0-9_.-]+/i).filter(t => t.length >= 3 && !STOP_WORDS.has(t)))];
  return tokens.length >= 2 && tokens.every(t => joined.includes(t));
}

async function readGitLandings(repoDir: string, sinceMs: number, untilMs: number, signal?: AbortSignal): Promise<LandingChange[]> {
  if (!existsSync(join(repoDir, '.git'))) return [];
  signal?.throwIfAborted();
  const sinceIso = new Date(sinceMs - 60 * 60 * 1000).toISOString();
  const untilIso = new Date(untilMs + 60 * 60 * 1000).toISOString();
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn('git', [
      '-C', repoDir, 'log',
      `--since=${sinceIso}`, `--until=${untilIso}`, '-n', '50',
      '--format=__COMMIT__%H\t%ct\t%s', '-p', '--unified=0',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onAbort = () => { child.kill('SIGKILL'); reject(signal?.reason ?? Error('Suspect search timed out')); };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    child.on('error', e => { signal?.removeEventListener('abort', onAbort); reject(e); });
    child.on('close', code => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) { reject(signal.reason ?? Error('Suspect search timed out')); return; }
      if (code !== 0) { resolve(''); return; }
      resolve(out);
    });
  });
  const landings: LandingChange[] = [];
  let current: LandingChange | null = null;
  for (const raw of stdout.split('\n')) {
    if (raw.startsWith('__COMMIT__')) {
      if (current && current.at >= sinceMs && current.at <= untilMs) landings.push(current);
      current = null;
      const [, ctStr, subject = ''] = raw.slice('__COMMIT__'.length).split('\t');
      const m = /(?:\(#(\d+)\)|\bPR\s*#?(\d+))/i.exec(subject);
      const pr = Number(m?.[1] ?? m?.[2] ?? 0);
      const at = Number(ctStr) * 1000;
      if (pr > 0 && Number.isFinite(at)) current = { pr, at, addedLines: [] };
      continue;
    }
    if (current && raw.startsWith('+') && !raw.startsWith('+++ ')) current.addedLines.push(raw.slice(1));
  }
  if (current && current.at >= sinceMs && current.at <= untilMs) landings.push(current);
  return landings;
}

function findBuildSuspect(row: Failure, serverBuilds: readonly ServerBuild[]): { suspect: string; reason: string } | null {
  if (!serverBuilds.length) return null;
  const byServer = new Map(serverBuilds.map(s => [s.server, s]));
  const servers = row.fleetServers?.length ? row.fleetServers : row.fleetServer ? [row.fleetServer] : [];
  const builds = new Set<string>();
  if (servers.length) {
    for (const s of servers) {
      const b = row.fleetServerBuilds?.[s] ?? byServer.get(s)?.build;
      if (!b) return null;
      builds.add(b);
    }
  } else if (row.fleetBuilds?.length) {
    for (const b of row.fleetBuilds) builds.add(b);
  } else return null;
  if (builds.size !== 1) return null;
  const caseBuild = [...builds][0]!;
  const rankOf = (b: ServerBuild) => b.order ?? b.installedAt;
  const caseRanks = serverBuilds.filter(s => s.build === caseBuild).map(rankOf).filter((r): r is number => r !== undefined && Number.isFinite(r));
  if (!caseRanks.length) return null;
  const caseRank = Math.min(...caseRanks);
  const hasOlder = serverBuilds.some(s => {
    const r = rankOf(s);
    return s.build !== caseBuild && r !== undefined && Number.isFinite(r) && r < caseRank;
  });
  if (!hasOlder) return null;
  return { suspect: `build ${caseBuild}`, reason: `seen only on servers running newer build ${caseBuild}` };
}

async function identifySweepMassSuspect(row: Failure, root: string, now: number, helpers: Helpers, expired: () => boolean) {
  if (!row.mass || row.suspect !== undefined) return;
  if (expired()) throw Error('Suspect search timed out');
  const timeout = AbortSignal.timeout(helpers.suspectTimeoutMs ?? Number(config.suspect_timeout_ms ?? 5000));
  const signal = helpers.signal ? AbortSignal.any([helpers.signal, timeout]) : timeout;
  const sinceMs = row.submitted - Number(config.suspect_landing_window_hours ?? 24) * 60 * minute;
  const untilMs = row.submitted;
  const repoDir = helpers.repoDir ?? (sameInstanceRoot(root, prodInstanceRoot()) ? HQ_REPO_DIR : undefined);
  const landings = helpers.landings
    ? await bounded(Promise.resolve(helpers.landings(sinceMs, untilMs, signal)), signal)
    : repoDir ? await readGitLandings(repoDir, sinceMs, untilMs, signal) : [];
  if (expired()) throw Error('Suspect search timed out');
  const matchingLanding = [...landings]
    .filter(l => l.at <= untilMs && l.at >= sinceMs && landingMatchesFailure(row.line, l.addedLines))
    .sort((a, b) => b.at - a.at)[0];
  if (matchingLanding) {
    row.suspect = `PR #${matchingLanding.pr}`;
    row.suspectAt = now;
    row.suspectReason = `landing PR #${matchingLanding.pr} added failure words before first failure`;
    return;
  }
  const buildsFile = join(root, 'server-builds.json');
  const serverBuilds = helpers.serverBuilds
    ? await bounded(Promise.resolve(helpers.serverBuilds(signal)), signal)
    : existsSync(buildsFile) ? (JSON.parse(readFileSync(buildsFile, 'utf8')) as ServerBuild[]) : [];
  if (expired()) throw Error('Suspect search timed out');
  const buildSuspect = findBuildSuspect(row, serverBuilds);
  if (buildSuspect) {
    row.suspect = buildSuspect.suspect;
    row.suspectAt = now;
    row.suspectReason = buildSuspect.reason;
    return;
  }
  row.suspect = 'no suspect';
  row.suspectAt = now;
  row.suspectReason = 'no matching landing or newer build';
}

const limit = (root: string, key: string) => opsNumber(policy + '#' + key, root);
const minute = 60_000;
/** Mark a fleet case once when its measured one-hour window crosses any policy threshold. */
export function markFleetMass(root: string, id: string, now: number, count: number, total: number, lostMinutes: number): boolean {
  if (![now, count, total, lostMinutes].every(Number.isFinite) || !Number.isInteger(count) || !Number.isInteger(total) || count < 0 || total < count || lostMinutes < 0) throw Error('Invalid fleet mass measurements');
  const mass = count >= limit(root, 'fleet_mass_count') ||
    (count >= limit(root, 'fleet_mass_share_min_count') && total > 0 && count * 100 >= total * limit(root, 'fleet_mass_share_percent')) ||
    lostMinutes >= limit(root, 'fleet_mass_lost_minutes');
  if (!mass) return false;
  return edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id && (r.by === 'FLEET-CONDUCTOR' || r.by === 'fleet-conductor') && r.closed === undefined);
    if (!row) throw Error('Fleet case not found: ' + id);
    if (row.massAt === undefined) save({ ...row, massAt: now });
    return true;
  });
}
async function bounded<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  let abort: () => void;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort!); }
}
async function classify(row: Failure, root: string, helpers: Helpers) {
  const match = row.goalId || row.cls ? undefined : Object.keys(config.doors).find(k => new RegExp(config.doors[k].match, 'i').test(row.line));
  const door = match === 'queue-drop' && !(row.kind === 'pr' && /^[a-f0-9]{40}$/.test(row.head ?? '')) ? undefined : match;
  const rule = config.doors[door ?? ''];
  let answer = '';
  if (!row.goalId && !row.cls) try {
    // A fleet CLI gets only a policy vocabulary, never a submitter's command or evidence.
    const signals = row.line.toLowerCase().match(/\b(tmpdir|host|gate|timeout|refused|loop|requeue|regression|crash|retry|blocked|batch|side effect|failure)\b/g);
    const prompt = 'Triage ' + row.kind + ' reports=' + row.count + ' signals=' + signals?.slice(0, 12).join(',') + ' available remedy=' + (door ?? 'none') +
      '. Output only P0 or P1, then surgery|quick-win|medium|long and QUICK|BOTH|STRUCTURAL. Prefer BOTH for recurring faults.';
    if (helpers.brain) answer = await bounded(helpers.brain(row.id, prompt), helpers.signal);
    else if (sameInstanceRoot(root, prodInstanceRoot())) {
      const { runFleetPool } = await import('../../worker/fleet-pool-live.js');
      const { hostsFor } = await import('../resource-facts/index.js');
      const remaining = row.submitted + limit(root, 'failure_route_p50_min') * minute - Date.now();
      const timeout = AbortSignal.timeout(Math.max(1, Math.min(remaining, loadFleetConductorPolicy().write.brainTimeoutSec * 1000)));
      const signal = helpers.signal ? AbortSignal.any([timeout, helpers.signal]) : timeout;
      const pool = runFleetPool({ tasks: [{ id: row.id, prompt, workKind: 'triage', shape: 'light' }],
        hosts: hostsFor('hand-placement'), local: false, signal });
      const note = await Promise.race([pool.then(p => p.notes[0]), new Promise<undefined>(resolve =>
        signal.addEventListener('abort', () => resolve(undefined), { once: true }))]);
      if (note?.ok) answer = note.summary;
    }
  } catch (error) { row.error = String(error); }
  helpers.signal?.throwIfAborted();
  const pick = /^(P[01]) (surgery|quick-win|medium|long) (QUICK|BOTH|STRUCTURAL)$/.exec(answer.trim());
  row.helper = pick ? 'fleet' : 'policy';
  row.priority = row.priority ?? (pick?.[1] === 'P1' && row.kind !== 'main-red' ? 'P1' : 'P0');
  row.owner = 'RECOVERY';
  row.door = door;
  row.verdict = rule ? (pick?.[3] === 'BOTH' ? 'BOTH' : rule.verdict) : 'STRUCTURAL';
  row.ladder = pick?.[2] ?? rule?.ladder ?? 'long';
  row.decision = [row.verdict, row.priority, row.ladder, door ?? 'fleet repair'].join(' ');
}
/** Cause key for structural cell promotion so one cause registers one cell, not one per host, bundle, or commit. */
function structuralCauseKey(row: Failure): string | null {
  if (row.kind === 'other' && row.ref === 'fleet:outcome' && row.signature?.startsWith('fleet:')) return row.signature;
  if (row.kind === 'host' && row.ref === 'fleet-capacity' && row.line.startsWith('Capability gap ')) {
    if (row.evidence) {
      try {
        const g = JSON.parse(row.evidence) as { tier?: unknown; missing?: unknown };
        if (typeof g.tier === 'string' && Array.isArray(g.missing) && g.missing.every(m => typeof m === 'string')) {
          return `host:fleet-capacity:capability-gap:${g.tier}:${[...g.missing].sort().join(',')}`;
        }
      } catch { /* fall through to normalized line */ }
    }
    return `host:fleet-capacity:${row.line.replace(/^Capability gap [^/]+\//, 'Capability gap */')}`;
  }
  const scope = repairScope(row);
  if (scope) return scope;
  if (row.kind === 'pr') {
    const pr = row.ref?.replace(/^#/, '');
    if (!pr) return null;
    return `pr:${pr} ${row.line.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, '#').replace(/\d+/g, '#')}`;
  }
  return null;
}
/**
 * Repeat → structure. A failure that keeps coming back (count ≥ failure-inbox.yaml#repeat_structural_min) has outlived quick
 * repairs: raise one deduplicated STRUCTURAL P0 cell for it (id derives from the row, so a re-sweep never adds a second).
 * Observe: the row's own repeat count · Decide: policy threshold · Recover: the cell owns the fix, the row links to it.
 */
export function promoteRepeatFailures(root: string, now: number, register?: Helpers['register']): string[] {
  const min = limit(root, 'repeat_structural_min'), promoted: string[] = [];
  const all = failures(root);
  const causeCell = new Map<string, string>();
  for (const row of all) {
    if (row.closed !== undefined || !row.structCell) continue;
    const cause = structuralCauseKey(row);
    if (cause && !causeCell.has(cause)) causeCell.set(cause, row.structCell);
  }
  for (const row of all) {
    if (row.closed !== undefined || row.structCell || row.count < min || row.ref === 'flow-council' || isWait(row) || opensNoRepair(row, now) !== null || isReminder(row) || !hasFailureDetail(row) || informationalBinding(row)) continue;
    const cause = structuralCauseKey(row);
    const existing = cause ? causeCell.get(cause) : undefined;
    if (existing) {
      edit(root, (rows, save) => {
        const latest = rows.find(r => r.id === row.id);
        if (latest && latest.closed === undefined && !latest.structCell)
          save({ ...latest, structCell: existing, verdict: 'STRUCTURAL', priority: 'P0', decision: 'STRUCTURAL P0 repeat x' + latest.count + ' ' + existing });
      });
      continue;
    }
    // a record that has its cell keeps that one: the repeat makes it structural, not a second cell
    const id = row.cell ?? 'FAIL-STRUCT-' + row.id, version = workingBoard(root);
    const promise = repeatPromise(row);
    if (!promise) {
      edit(root, (rows, save) => {
        const latest = rows.find(r => r.id === row.id);
        if (latest && latest.closed === undefined) save({ ...latest, decision: 'No repair cell: the record names a wait or state, not a fault.' });
      });
      continue;
    }
    const done = promise.promise;
    const own = draftRows(row.line);
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } as const;
    const cell: ChecklistAddInput = { id, title: 'Structural fix for repeated failure ' + row.id + ' (x' + row.count + ')', owner: 'RECOVERY', priority: 'P0',
      doneCriterion: done, body: promise.body + '\n' + JSON.stringify({ failure: row.id, record: 'eln fail show ' + row.id, kind: row.kind, ref: row.ref, count: row.count, ...(row.suspect ? { suspect: row.suspect } : {}), evidence: row.evidence ?? row.line }),
      contract: { contract: 'goal-contract@1', repairs_red: `eln fail show ${row.id}`, sim: { device: 'supervisors', status: 'new' },
        core: [{ id: 'C1', claim: done, security4: 'unknown', proof }],
        edges: [{ id: 'E1', case: own.edge, expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: own.event, proof }] } };
    try {
      if (register) { if (!row.cell) register(version, cell); }
      else if (!sameInstanceRoot(root, elanousStateRoot())) continue; // no live board for this root — leave the row unmarked so a real sweep still raises the cell
      else if (!listChecklist(version).items.some(i => i.id === id)) addItem(version, { ...cell, origin: { by: 'generator', generator: 'failure-repeat', purpose: 'work' } });
    } catch (error) {
      edit(root, (rows, save) => { const latest = rows.find(r => r.id === row.id); if (latest) save({ ...latest, error: String(error) }); });
      continue;
    }
    edit(root, (rows, save) => {
      const latest = rows.find(r => r.id === row.id);
      if (latest && latest.closed === undefined && !latest.structCell)
        save({ ...latest, structCell: id, verdict: 'STRUCTURAL', priority: 'P0', decision: 'STRUCTURAL P0 repeat x' + latest.count + ' ' + id });
    });
    if (cause) causeCell.set(cause, id);
    promoted.push(id);
  }
  return promoted;
}
/** Goals and pending closes left for the conductor go in here when its lock is free by now; otherwise its next run takes them. */
function settleGoalQueue(root: string, now: number): void {
  const dir = dirOf(root);
  if (ledgerReadState({ dir }) === 'corrupt') return;
  if (goalQueueFiles(dir)) {
    const took = withConductorLock(dir, 'failure-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin,
      ledger => takeGoalQueue(dir, ledger.goals, limit(root, 'goal_queue_max')));
    if (!took.ok) return;
    const { settle, ...result } = took.value;
    settle();
    debug.log('failure-inbox.goal-queue', result.bad.length ? 'unreadable' : 'taken', result);
  }
  if (closeQueueFiles(dir)) {
    const closed = withConductorLock(dir, 'failure-close-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin,
      ledger => takeCloseQueue(dir, ledger.goals, limit(root, 'goal_queue_max'), (req, goals) => applyPendingClose(req, goals, now)));
    if (!closed.ok) return;
    const { settle, ...result } = closed.value;
    settle();
    debug.log('failure-inbox.close-queue', result.bad.length ? 'unreadable' : 'taken', result);
  }
}
/** An inbox goal by its record. When the ledger was busy the sweep saved only the board cell and the conductor read the goal from there
 *  (12-22: 19 such goals): the record has no goalId and the goal another `why`, but its name says whose it is. */
/** The repair a record follows: its goal, or the goal of the cell an older sweep wrote without a goalId. */
const repairIdOf = (row: Failure): string => row.goalId ?? row.cell ?? '';
const goalIdOf = (row: Failure): string => row.goalId ?? 'FU-RECOVERY-' + row.id;
/** Is this goal the repair of this record? `why` says so only until the first step writes its own reason there («hq-ship failed 3×»); the title that
 *  `dispatch` gave it stays. */
const ownGoal = (row: Failure, goal: { why: string; title?: string }): boolean => goal.why === 'failure-inbox ' + row.id || goalIdOf(row) === 'FU-RECOVERY-' + row.id
  || !!goal.title && goal.title === `RECOVERY ${row.kind} failure ${row.id}`;
/**
 * One repair per cause. Observe: open records whose waiting goals repair the same message (repairScope). Decide: the record that already
 * carries others stays, else the most repeated, else the oldest. Recover: the others close as `merged-into` it, and its launch names
 * them all. A goal at work takes no more cases (its worker has the text already), and a record without goalId is never the kept one.
 * A record that comes back after that repair closed opens a new incident, so a wrong grouping costs one repeat, never a lost failure.
 *
 * Each merge reads and writes the whole conductor ledger, so it runs only while `hasTime`, a refused merge counts toward `max` like a
 * done one, and a ledger somebody else holds ends the pass (the next one would be refused too). 12-22 23:51 → 12-23 02:00: every
 * RUN-DOCTOR tick spent about two minutes on 49 refused merges and had no time left to act; nothing said why.
 */
export interface FoldReport { readonly folded: string[]; readonly refused: number; readonly left: number; readonly why?: string; /** the pass itself broke (an unreadable ledger): nothing is known about what waits */ readonly failed?: true }
class LedgerBusy extends Error {
  constructor(message: string, readonly row?: Failure) { super(message); }
}
export function foldSameCause(root: string, now: number, max: number, hasTime: () => boolean = () => true): FoldReport {
  // an unreadable ledger reads as «no goals» below, which would say «nothing to merge»
  if (ledgerReadState({ dir: dirOf(root) }) === 'corrupt') throw Error('Unreadable fleet ledger');
  const goals = readLedger({ dir: dirOf(root) }).goals, groups = new Map<string, Failure[]>(), rows = failures(root);
  for (const row of rows) {
    const goal = goals[goalIdOf(row)];
    const scope = row.kind === 'loop' || row.kind === 'other' ? repairScope(row) : null;
    if (!scope || row.closed !== undefined || row.pendingProof || row.handoff || !goal || !ownGoal(row, goal)
      || goal.pr || goal.status !== 'verified') continue;
    groups.set(scope, [...groups.get(scope) ?? [], row]);
  }
  const carries = (row: Failure) => coversOf(rows, row.id).length > 0, folded: string[] = [];
  let refused = 0, left = 0, why: string | undefined, over = false;
  for (const group of groups.values()) {
    const kept = group.filter(r => r.goalId).sort((a, b) => Number(carries(b)) - Number(carries(a)) || b.count - a.count || a.submitted - b.submitted || a.id.localeCompare(b.id))[0];
    if (kept) for (const row of group) {
      if (row === kept || carries(row)) continue;
      if (!over && !hasTime()) { over = true; why ??= 'no time left'; }
      if (over || folded.length + refused >= max) { left++; continue; }
      try { closeCleanup(row.id, 'merged-into ' + kept.id, root, now, false, {}); folded.push(row.id); }
      catch (error) { refused++; over = error instanceof LedgerBusy; why = `${row.id} into ${kept.id}: ${String((error as Error).message ?? error)}`.slice(0, 240); }
    }
  }
  const report: FoldReport = { folded, refused, left, ...(why ? { why } : {}) };
  if (folded.length || refused || left) debug.log('failure-inbox.fold', refused ? 'refused' : left ? 'partial' : 'folded', report);
  return report;
}
export function sweepPolicy(root: string) {
  return { budgetSec: limit(root, 'sweep_budget_sec'), maxRows: limit(root, 'sweep_max_rows') };
}
type SweepCursor = Record<string, { touched: number; fingerprint?: string; /** how often the sweep's time ended before this new failure was done */ cut?: number }>;
/** Which rows a sweep looks at first. A sweep takes about ten of 1,500 rows, and the oldest came first: a type error of this evening stood behind
 *  a day of old rows. Now three places of four go to rows never looked at (newest first, one of each cause before a second one of any), and the
 *  fourth to the row that waited longest, so nothing is left behind. */
export function sweepOrder(rows: readonly Failure[], seen: Readonly<Record<string, { touched: number } | undefined>>): Failure[] {
  const age = (r: Failure) => seen[r.id]?.touched ?? r.submitted, causes = new Set<string>(), first: Failure[] = [], again: Failure[] = [];
  for (const r of rows.filter(r => !seen[r.id]).sort((a, b) => b.submitted - a.submitted || a.id.localeCompare(b.id))) {
    const cause = repairScope(r) ?? r.id;
    (causes.has(cause) ? again : first).push(r); causes.add(cause);
  }
  const fresh = [...first, ...again], old = [...rows].sort((a, b) => age(a) - age(b) || a.id.localeCompare(b.id)), out = new Set<Failure>();
  for (let i = 0, f = 0, o = 0; out.size < rows.length; i++) {
    const from = i % 4 < 3 && f < fresh.length;
    out.add(from ? fresh[f++]! : old[o++]!);
  }
  return [...out];
}
/** Only the latest path change can prove removal. Renames and unreadable history stay open. */
/** `never` = also end a record whose file main never had. Only the headquarters' records are about the real main; a simulated one names a made-up
 *  file, and no history has it (12-30: a scene lost its records before their repair). */
async function closeRemovedTest(root: string, row: Failure, now: number, git: SmartGitRun, never: boolean): Promise<boolean> {
  const file = failingFile(row);
  if (!file) return false;
  const head = git(['rev-parse', '--verify', 'origin/main^{commit}']);
  const sha = head.stdout.trim();
  if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return false;
  const shallow = git(['rev-parse', '--is-shallow-repository']);
  if (shallow.status !== 0 || shallow.stdout.trim() !== 'false') return false;
  const tree = git(['ls-tree', '-r', '--name-only', sha, '--', file]);
  if (tree.status !== 0 || tree.stdout.trim()) return false;
  const history = git(['log', '-1', '--format=%H', sha, '--', file]);
  const removed = history.stdout.trim();
  if (history.status !== 0 || (removed ? !/^[0-9a-f]{40}$/.test(removed) : !never)) return false;
  try { await closeFailure(row.id, removed ? 'test-gone ' + removed : 'test-never ' + sha, root, now, { git }); return true; }
  catch { return false; }
}

const PR_OVER = 'PR closed, no repair goal';
/** The goal of a failure that was seen once, when that goal is done. Its next try did the work, so there may be nothing left to repair. */
export function doneTry(row: Pick<Failure, 'count' | 'fleetSources'>, goals: Readonly<Record<string, { status: string; pr?: number | null } | undefined>>): { pr: number | null } | null {
  if (row.count !== 1 || row.fleetSources?.length !== 1) return null;
  let id: unknown;
  try { id = (JSON.parse(row.fleetSources[0]!) as unknown[])[1]; } catch (error) { debug.log('failure-inbox', 'receipt-unreadable', { why: String(error).slice(0, 200) }); return null; } // not-policy: length of one reason
  const goal = typeof id === 'string' ? goals[id] : undefined;
  return goal?.status === 'done' ? { pr: goal.pr ?? null } : null;
}
/** Does the end of its pull request end this record? Not when the failure became structural, and not when it was reported after that end. */
const endsWithPr = (row: Failure, pr: { closedAt: string | null }): boolean =>
  !row.structCell && Math.max(row.submitted, row.lastSeen ?? 0) <= Date.parse(pr.closedAt ?? '');
/**
 * SWEEP-ENDS-WHAT-IS-OVER. Observe: a sweep walks about 15 of 10,000 open records, one graph run each, and 4,100 of them were about a pull request
 * that has landed or closed, or a test whose repair already measured green (12-30). Decide: the rules of the walk, with one question for all pull
 * requests. Only a record of kind `pr` is about the pull request itself (its reporter says so, it is never read out of the text); a failure of main
 * or of a service that names one stays. Act: they end together, each with its proof and the sweep that ended it, so that `reopenSweep` can take all
 * back. A failure seen once ends with the landing of the goal it stopped: the next try did the work (12-31: 40 of 73 such failures were still asked
 * about). A repair still under way, a recovery cell or a recovery goal that began, a structural cell (a failure that keeps coming back) or a report after the end is left to the walk.
 * Returns how many ended.
 */
export function endWhatIsOver(root: string, now: number, snapshot: ReturnType<typeof inboxSnapshot>, max: number, helpers: Pick<Helpers, 'openPrs' | 'prStates'>): number {
  const goals = readLedger({ dir: dirOf(root) }).goals, waiting = waitingGoals(dirOf(root)), sweep = new Date(now).toISOString();
  const seen = (r: Failure) => Math.max(r.submitted, r.lastSeen ?? 0), prOf = (r: Failure) => r.kind === 'pr' && /^#?\d+$/u.test(r.ref ?? '') ? Number(r.ref!.replace('#', '')) : 0;
  const tryOf = (r: Failure): number => (r.over?.takenBack || ['repair', 'product'].includes(r.captain?.state ?? '') ? 0 : doneTry(r, goals)?.pr ?? 0);
  // A failure seen once gets its own repair goal within the hour. While no body has begun it and it has no board cell, it does not keep the record open
  // (1 January: 93 such records, whose goal had landed since, each held a place in the queue of the fleet).
  const neverBegun = (r: Failure, goal: (typeof goals)[string] | undefined): boolean => !r.cell && goal?.status === 'verified' && !goal.attempts && !goal.batch && tryOf(r) > 0;
  const quiet = [...snapshot.rows.values()].filter(r => {
    const goal = goals[repairIdOf(r)];
    return r.closed === undefined && !r.over && !r.structCell && !r.pendingClose && !r.pendingProof && !r.handoff && (!repairIdOf(r).startsWith('FU-RECOVERY-') || neverBegun(r, goal)) && !waiting.has(repairIdOf(r)) && (!goal || goal.status === 'done' || (goal.status === 'verified' && tryOf(r) > 0));
  });
  const ask = quiet.filter(r => prOf(r) > 0 && r.decision !== PR_OVER), tries = quiet.filter(r => tryOf(r) > 0 && r.askedPr !== tryOf(r));
  const open = ask.length || tries.length ? helpers.openPrs?.() : null;
  const numbers = open ? [...new Set([...ask.map(prOf), ...tries.map(tryOf)])].filter(n => !open.has(n)).slice(0, 200) : []; // not-policy: pull requests in one question
  let ends: ReadonlyMap<number, PrEnd> = new Map();
  try { if (numbers.length) ends = helpers.prStates?.(numbers) ?? ends; } catch (error) { console.error('RECOVERY pull request states', error); }
  const found = new Map<string, Pick<Failure, 'proof' | 'over' | 'askedPr'> | null>(); let ended = 0;
  for (const r of quiet) {
    if (ended >= max) break;
    const once = prOf(r) ? 0 : tryOf(r), pr = prOf(r) || once, end = ends.get(pr), goal = goals[repairIdOf(r)], closedAt = end?.closedAt ?? undefined;
    const gone = end?.state === 'MERGED' ? 'PR merged #' : end?.state === 'CLOSED' ? 'pr-closed #' : null;
    const byPr = once ? end?.state === 'MERGED' && endsWithPr(r, end) ? gone! + pr : null : r.kind === 'pr' && gone && endsWithPr(r, end!) ? gone + pr : null;
    // The green of its own repair ends a failure whether or not the goal it stopped has landed.
    const proof = byPr ?? (r.kind !== 'pr' && hasFailureDetail(r) && greenAnswers(r, goal) ? goal!.greenReceipt! : null);
    if (proof) { found.set(r.id, { proof, over: { sweep, ...(byPr && closedAt ? { at: closedAt } : {}), ...(byPr && end?.mergeCommit?.oid ? { commit: end.mergeCommit.oid } : {}), ...(byPr && once ? { once } : {}) } }); ended++; }
    else if (once) { if (gone) found.set(r.id, { askedPr: once }); }
    else if (gone) found.set(r.id, null);   // reported after its end: a person or a cause, and not asked again
  }
  if (!found.size) return 0;
  const closed: Failure[] = [], read = new Map(quiet.map(r => [r.id, seen(r)]));
  snapshot.edit((rows, save) => {
    for (const latest of rows) {
      const end = found.get(latest.id);
      if (end === undefined || latest.closed !== undefined || latest.structCell || seen(latest) !== read.get(latest.id) || latest.pendingClose || latest.pendingProof) continue;
      if (!end) { save({ ...latest, decision: PR_OVER }); continue; }
      if (!end.proof) { save({ ...latest, ...end }); continue; }
      const over: Failure = { ...latest, ...end, status: 'closed', closed: now }, row = end.over?.once ? over : linkProof(over, end.proof), goal = goals[repairIdOf(latest)];
      linkRepairPr(row, goal?.pr);   // the record of the repair stays, as in the walk
      if (goal?.inboxLaunchedAt) row.launched ??= Date.parse(goal.inboxLaunchedAt);
      delete row.error; save(row); closed.push(row);
    }
  });
  snapshot.refresh();
  ackEscalations(root, ...closed);
  debug.log('failure-inbox.sweep', 'over', { sweep, ended: closed.length, asked: numbers.length, undo: 'eln fail reopen-sweep ' + sweep });
  return closed.length;
}
/** Takes back what `endWhatIsOver` ended in one sweep. These records stay open for a person: no sweep ends them for the same reason again. A new report of the same failure is worked on. */
export function reopenSweep(sweep: string, root = elanousStateRoot()): string[] {
  return edit(root, (rows, save) => rows.filter(r => r.closed !== undefined && r.over?.sweep === sweep && !r.over.takenBack).map(r => {
    const row: Failure = { ...r, status: 'routed', over: { ...r.over!, takenBack: true }, decision: 'taken back from the sweep of ' + sweep };
    delete row.closed; delete row.proof; save(row);
    return row.id;
  }));
}

export async function sweepFailures(root = elanousStateRoot(), now = Date.now(), helpers: Helpers = {}) {
  const clock = helpers.clock ?? (() => performance.now()), start = clock(), policy = sweepPolicy(root);
  const signal = AbortSignal.timeout(policy.budgetSec * 1000);
  // a tick that calls this keeps its own reserve for acting (kit/tick-clock): the sweep stops there too, not only at its own budget
  const expired = () => signal.aborted || clock() - start >= policy.budgetSec * 1000 || !tickHasTime();
  const file = join(root, 'failure-inbox-sweep.json');
  mkdirSync(root, { recursive: true });
  const unlock = acquireLockSync(path(root) + '.sweep', { maxTries: 1, breakDeadHolder: true, staleMs: Infinity });
  try {
    const last = readJson<{ cursor: SweepCursor; opened?: number[]; openedNew?: number[] }>(file), cursor = last?.cursor ?? {}, hour = 60 * minute;
    if (ledgerReadState({ dir: dirOf(root) }) === 'corrupt') {
      const fold: FoldReport = { folded: [], refused: 0, left: 0, failed: true, why: 'Unreadable fleet ledger' };
      const result = { status: 'failed' as const, processed: undefined, eligible: undefined, open: undefined, skipped: undefined, over: undefined,
        elapsedMs: clock() - start, goalQueue: null, fold, line: 'sweep: unreadable fleet ledger' };
      writeJsonAtomic(file, { at: new Date(now).toISOString(), cursor, opened: last?.opened ?? [], openedNew: last?.openedNew ?? [], ...result });
      debug.log('failure-inbox.sweep', 'failed', result);
      return result;
    }
    // FAIL-CLOSE-REAPS-FU-GOALS: retire closed recovery goals only after the ledger is known readable.
    try { reapRecoveryGoals(root, failures(root)); } catch (error) { if (!(error instanceof LedgerBusyError)) throw error; }
    // Read once, not for every record: an operating value is read from its files, and 12-30 that took 136 s of the sweep's 30 for 9,918 records.
    const oldAfterMs = limit(root, 'failure_close_p50_min') * minute;
    const opened = (last?.opened ?? []).filter(t => now - t < hour), openedNew = (last?.openedNew ?? []).filter(t => now - t < hour), old = (r: Failure) => now - r.submitted >= oldAfterMs;
    // A record that ended another way keeps its old request for good: asking again is refused every time (12-30: 13 of them took 75 s).
    for (const row of failures(root).filter(r => r.pendingClose && (r.closed === undefined || r.proof === r.pendingClose.proof)).slice(0, policy.maxRows)) {
      if (expired()) break;
      const pending = row.pendingClose!;
      try { closeCleanup(row.id, pending.proof, root, now, false, {}, /^test green(?:\s|$)/i.test(pending.proof)); }
      catch (error) { console.error('RECOVERY close-wait', row.id, error); }
    }
    try { promoteRepeatFailures(root, now, helpers.register); } catch (error) { console.error('RECOVERY repeat-struct', error); }
    try { settleGoalQueue(root, now); } catch (error) { console.error('RECOVERY goal queue', error); }
    const snapshot = inboxSnapshot(root), production = sameInstanceRoot(root, prodInstanceRoot());
    let over = 0;
    try { if (!expired()) over = endWhatIsOver(root, now, snapshot, limit(root, 'sweep_over_max'), { ...(production ? { openPrs: () => liveOpenPrs(root)?.prs ?? null, prStates: livePrStates } : {}), ...helpers }); }
    catch (error) { console.error('RECOVERY over', error); }
    const goals = readLedger({ dir: dirOf(root) }).goals, merged = liveMergedPrs(root);
    const deadlines = ['failure_quick_min', 'failure_structural_min', 'failure_close_p50_min'].map(k => limit(root, k) * minute);
    const handoffMs = parse(readFileSync(join(policiesDir(), 'immune.yaml'), 'utf8')).repair_handoff.ack_after_min * minute;
    const escalationMs = limit(root, 'escalation_after_min') * minute;
    const mainGit = helpers.mainGit ?? smartGitAt(HQ_REPO_DIR);
    const mainHead = mainGit(['rev-parse', '--verify', 'origin/main^{commit}']);
    const mainRevision = mainHead.status === 0 && /^[0-9a-f]{40}$/.test(mainHead.stdout.trim()) ? mainHead.stdout.trim() : null;
    const fingerprint = (row: Failure) => createHash('sha256').update(JSON.stringify([row, failingFile(row) ? mainRevision : null, goals[repairIdOf(row)],
      merged?.has(row.kind === 'pr' ? Number(row.ref?.replace('#', '')) : goals[repairIdOf(row)]?.pr ?? 0),
      deadlines.map(ms => now - row.submitted >= ms), row.routed !== undefined && now - row.routed >= handoffMs,
      row.routed !== undefined && (row.escalationStep ?? 0) < (row.irreversible ? 3 : 2) && now - (row.escalated ?? row.routed) >= escalationMs])).digest('hex');
    try { remindOwners(root, now, snapshot.rows.values()); } catch (error) { console.error('RECOVERY reminders', error); }
    const open = [...snapshot.rows.values()].filter(r => r.closed === undefined && !isReminder(r));
    // A goal that left the queue is looked at once more, whatever else stood still: the conductor may have refused it.
    const waiting = waitingGoals(dirOf(root));
    const eligible = open.filter(r => !!failingFile(r) || (!r.pendingClose && (!r.routed || (r.queued && !waiting.has(r.goalId ?? '')) || r.status === 'new' || r.error || cursor[r.id]?.fingerprint !== fingerprint(r))));
    const needsGoal = (r: Failure) => r.routed !== undefined && (r.verdict === 'STRUCTURAL' || r.verdict === 'BOTH') &&
      !r.handoff && !r.pendingProof && !goals[goalNameOf(r)];
    // SWEEP-OPENS-FEW-GOALS: the few old records that may open a goal in this sweep. One looked at within the hour goes behind the others.
    const places = Math.max(0, Math.min(limit(root, 'sweep_goals_max'), limit(root, 'sweep_goals_per_hour') - opened.length));
    // Taken back from a sweep and reported again since: it goes first, until it has been looked at once.
    const cameBack = (r: Failure) => !!r.over?.again && (cursor[r.id]?.touched ?? -Infinity) < (r.lastSeen ?? 0);
    const chosen = open.filter(r => old(r) && (r.status === 'new' || r.status === 'mass' || (r.queued && !waiting.has(r.goalId ?? ''))))
      .sort((a, b) => Number(cameBack(b)) - Number(cameBack(a)) || Number(now - (cursor[a.id]?.touched ?? -Infinity) < hour) - Number(now - (cursor[b.id]?.touched ?? -Infinity) < hour) || b.count - a.count || a.submitted - b.submitted || a.id.localeCompare(b.id)).slice(0, places), chosenIds = new Set(chosen.map(r => r.id));
    const priority = sweepOrder(eligible.filter(r => needsGoal(r) && (!old(r) || chosenIds.has(r.id))), cursor), priorityIds = new Set(priority.map(r => r.id));
    const queue = [...priority, ...sweepOrder(eligible.filter(r => !priorityIds.has(r.id)), cursor)];
    // NEW-FAILURE-KEEPS-ITS-TURN: 12-24, 9 of 66 new failures were begun as the time ran out, counted as looked at, and stood behind 1,500 old ones.
    // They come first in the next sweep. After three such ends a row waits like the others: one that never fits may not take every sweep.
    const cutOff = (r: Failure) => (cursor[r.id]?.cut ?? 0) > 0 && cursor[r.id]!.cut! < 3;
    const newest = queue.filter(r => !old(r) && (!cursor[r.id] || cutOff(r))).sort((a, b) => Number(cutOff(b)) - Number(cutOff(a)));
    queue.splice(0, queue.length, ...new Set([...priority, ...newest, ...chosen, ...queue]));
    const newPerHour = limit(root, 'sweep_new_goals_per_hour');
    const goalRule: Helpers = { mayOpen: r => old(r) ? chosenIds.has(r.id) : openedNew.length < newPerHour, opened: r => { (old(r) ? opened : openedNew).push(now); checkpoint(); },
      ...(sameInstanceRoot(root, prodInstanceRoot()) ? { prState: livePrState } : {}) };
    // FAILURES-BEFORE-CELLS: rows and cells share one bound, and the rows go first. A cell's write goes over the whole board (12-29: 3 to 32 s of
    // the 30 s) and cannot be stopped half way. It stood before the first row, so from 04:56 to 23:45 no sweep looked at one failure.
    // The rows leave the last third of the time to the cells, so that a full queue of rows does not keep them waiting for good.
    const rowsEnd = policy.budgetSec * 1000 * 2 / 3; // not-policy: the share of the sweep's own budget that belongs to the rows
    const cellsMax = Math.floor(policy.maxRows / 4);
    let processed = 0, next = 0, fold: FoldReport | undefined;
    const checkpoint = () => {
      const status = processed < queue.length || expired() ? 'partial' : queue.length ? 'complete' : 'skipped';
      const goalQueue = goalQueueState(dirOf(root), now);
      const result = { status, processed, eligible: queue.length, open: open.length, skipped: open.length - queue.length, over,
        elapsedMs: clock() - start, ...(fold && (fold.folded.length || fold.refused || fold.left || fold.failed) ? { fold } : {}),
        goalQueue: goalQueue as ReturnType<typeof goalQueueState> | null, line: `sweep: ${status} ${processed}/${queue.length}` +
          (over ? ` · ${over} were over, undo: eln fail reopen-sweep ${new Date(now).toISOString()}` : '') + (goalQueue.waiting ? ` · ${goalQueue.waiting} goals wait for the conductor, oldest ${goalQueue.oldestMin} min` : '') };
      writeJsonAtomic(file, { at: new Date(now).toISOString(), cursor, opened, openedNew, ...result });
      return result;
    };
    checkpoint();
    await Promise.all(Array.from({ length: Math.min(queue.length, limit(root, 'helpers')) }, async () => {
      while (next < queue.length) {
        if (next >= policy.maxRows - cellsMax || expired() || (next > 0 && clock() - start >= rowsEnd)) break;
        const row = queue[next++]!;
        const cut = (r: Failure | undefined) => expired() && r?.status === 'new' && !old(row) ? { cut: (cursor[row.id]?.cut ?? 0) + 1 } : {};
        try {
          const closed = await closeRemovedTest(root, row, now, mainGit, !!helpers.mainGit || sameInstanceRoot(root, prodInstanceRoot()));
          const ran = closed || await runInbox(root, now, row.id, undefined, false, { ...goalRule, ...helpers, signal }, snapshot, expired);
          snapshot.refresh();
          const latest = snapshot.rows.get(row.id)!;
          cursor[row.id] = { touched: now + clock() - start, ...cut(latest),
            ...(!expired() && ran && !latest.error && latest.count === row.count ? { fingerprint: fingerprint(latest) } : {}) };
        } catch (error) { console.error('RECOVERY retry', row.id, error); cursor[row.id] = { touched: now + clock() - start, ...cut(row) }; }
        processed++;
        checkpoint();
      }
    }));
    // After the rows ran: a goal written in this very sweep folds before the next placement.
    try { fold = foldSameCause(root, now, policy.maxRows, () => !expired()); snapshot.refresh(); } catch (error) {
      fold = { folded: fold?.folded ?? [], refused: fold?.refused ?? 0, left: fold?.left ?? 0, failed: true, why: String((error as Error)?.message ?? error).slice(0, 240) };
      console.error('RECOVERY fold', error);
      debug.log('failure-inbox.fold', 'failed', fold);
    }
    // Last, one at a time: whatever ends this process in the middle of a write takes no row and no merge with it.
    if (sameInstanceRoot(root, elanousStateRoot())) try {
      const { retireClosedRecordCells } = await import('./backlog.js');
      for (let n = 0; n < cellsMax && !expired(); n++) if (!retireClosedRecordCells(workingBoard(root), 1).length) break;
    } catch (error) { console.error('RECOVERY closed-record cells', error); }
    for (const id of Object.keys(cursor)) if (!snapshot.rows.has(id) || snapshot.rows.get(id)!.closed !== undefined) delete cursor[id];
    const result = checkpoint();
    debug.log('failure-inbox.sweep', result.status, result);
    return result;
  } finally { unlock(); }
}
async function runInbox(root: string, now: number, only: string, proof?: string, retry = false, helpers: Helpers = {}, snapshot?: ReturnType<typeof inboxSnapshot>, expired = () => false, closureSource: 'explicit' | 'automatic' = 'explicit') {
  const revise: typeof edit = (r, fn) => snapshot ? snapshot.edit(fn) : edit(r, fn);
  const { runGraph } = await import('../../graph-runner/runner.js');
  const start = Date.now(), clock = () => now + (sameInstanceRoot(root, prodInstanceRoot()) ? Date.now() - start : 0);
  let unlock, held = false;   // held: no goal now, by the sweep's own limit — that is no reason to call anybody
  try { unlock = acquireLockSync(path(root) + '.' + only, { maxTries: 1, breakDeadHolder: true, staleMs: limit(root,'failure_route_p50_min') * minute }); }
  catch (error) { if (proof) throw error; return; }
  try {
    snapshot?.refresh();
    let row = { ...(snapshot ? snapshot.rows.get(only)! : failures(root).find(r => r.id === only)!) };
    if (expired()) return;
    if (row.closed) return;
    if (row.over?.takenBack && !row.over.again && !proof) { held = true; return true; }   // a person took it back: it waits for that person, or for a new report
    if (!proof && isReminder(row)) return true;   // it stands on the list of its owner (reminders.ts): no classification, no goal
    // Even the early owner/handoff doors must leave a durable reason for an open instance-only report.
    if (!proof && !hasFailureDetail(row)) {
      revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed === undefined && !hasFailureDetail(latest)) save({ ...latest, decision: NO_DETAIL });
      });
      row.decision = NO_DETAIL;
    }
    if (row.ref === 'flow-council' && row.cell && row.routed && row.by === 'TC') {
      if (proof) {
        revise(root, (_, save) => save({ ...row, status: 'closed', closed: clock(), proof }));
        ackEscalations(root, row);
      }
      return true;
    }
    // Early routing doors also owe the reporter an actionable request for missing evidence.
    if (!proof && !hasFailureDetail(row) && row.decision !== NO_DETAIL) {
      revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed === undefined && !hasFailureDetail(latest)) save({ ...latest, decision: NO_DETAIL });
      });
      row.decision = NO_DETAIL;
    }
    // Routing overlays HEAL's taxonomy; infrastructure kinds still belong to HEAL.
    const handoff = failureHandoff(row);
    // IMMUNE-내부 문서: the body ladder is the policy's primary `to` then its `fallback` rows.
    const ladder: string[] = handoff ? [config.handoffs[handoff].to, ...(config.handoffs[handoff].fallback ?? [])] : [];
    if (ladder.some(body => typeof body !== 'string' || !body.trim())) throw Error('Invalid handoff body ladder');
    let body = ladder[0];
    const bodyName = (address: string) => leadName(address) ?? resolveOrganAlias(address);
    let destination = handoff ? bodyName(body!) : undefined;
    if (handoff || isHealFailure(row)) {
      if (handoff && !proof && row.goalId) {
        const goal = readLedger({ dir: dirOf(root) }).goals[row.goalId];
        if (greenAnswers(row, goal)) proof = goal!.greenReceipt;
        else if (goal?.pr && !withoutCause(goal) && liveMergedPrs(root)?.has(goal.pr)) proof = 'PR merged #' + goal.pr;
      }
      if (!handoff) {
        if (!proof && row.routed) {
          revise(root, (rows) => {
            const latest = rows.find(r => r.id === only)!;
            if (latest.closed === undefined && latest.quick === undefined) patrolRepairHandoff(root, latest, clock());
          });
          return true;
        }
        if (!proof) mail(root, row, 'HEAL', 'HEAL');
      } else {
        const delay = Math.max(1, Math.min(60, limit(root, 'failure_structural_min'))) * minute;
        if (!proof && row.handoffAt !== undefined && clock() - row.handoffAt < delay) return;
        const attempt = (row.handoffAttempt ?? 0) + 1;
        mkdirSync(join(root, 'msg'), { recursive: true });
        const store = openMsgStore(join(root, 'msg', 'messages.db'));
        try {
          // Observe: the previous attempt's recipient ack. Decide: no ack = the body is unavailable → fallback level 1;
          // an acknowledged body keeps the repair. Recover: the next attempt mails that body.
          const last = row.handoffAttempt ? store.findByProvenanceKey('failure:' + row.id + ':handoff:' + row.handoffAttempt) : null;
          if (last) body = !store.explicitAck(last.to, last.id) && ladder.length > 1 ? ladder[1]! : last.to;
          destination = bodyName(body!);
          // Stable attempt keys survive a crash between mail delivery and inbox persistence.
          if (!proof) appendOnce(store, 'failure:' + row.id + ':handoff:' + attempt, () => ({
            from: 'HEAL', to: resolveOrganAlias(body!), intent: 'request', refs: ['failure:' + row.id],
            body: `Restore ${handoff} for failure ${row.id}. Inspect with eln fail show ${row.id}; close with ${closeCommand(row.id)}.`,
          }));
          for (let n = 1; n <= (row.handoffAttempt ?? 0); n++) {
            const previous = store.findByProvenanceKey('failure:' + row.id + ':handoff:' + n);
            if (previous) store.ackMessage(previous.to, previous.id, 'done');
          }
        } finally { store.close(); }
        if (!proof) Object.assign(row, { handoffTo: destination, handoffAt: clock(), handoffAttempt: attempt });
      }
      revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed !== undefined) return;
        if (proof && closureSource === 'automatic' && Date.parse(proof.split(' ').at(-1) ?? '') <= (latest.lastSeen ?? latest.submitted)) return;
        save({ ...latest, handoffTo: row.handoffTo, handoffAt: row.handoffAt, handoffAttempt: row.handoffAttempt,
          owner: proof && row.handoffAttempt ? latest.owner : handoff && !isHealFailure(row) ? destination : 'HEAL', routed: latest.routed ?? clock(),
          decision: proof && row.handoffAttempt ? latest.decision : !proof && !hasFailureDetail(latest) ? NO_DETAIL : handoff ? `HEAL handoff ${handoff} -> ${destination}` : latest.decision,
          status: proof ? 'closed' : 'routed', ...(proof ? { closed: clock(), proof, closureSource } : {}) });
      });
      if (proof) ackEscalations(root, row);
      return true;
    }
    // Loop ownership comes from the live trigger registry, not the generic repair classifier.
    // Observe: preserve the failure row; decide: registered owner; recover: one durable owner request.
    if (row.kind === 'loop' && row.ref) {
      if (proof && row.owner && row.routed !== undefined && existsSync(join(root, 'msg', 'messages.db'))) {
        const store = openMsgStore(join(root, 'msg', 'messages.db'));
        let handedOff: boolean;
        try { handedOff = !!store.findByProvenanceKey(`failure:${row.id}:LOOP-OWNER:${row.owner}`); }
        finally { store.close(); }
        if (handedOff) {
          revise(root, (rows, save) => {
            const latest = rows.find(r => r.id === only)!;
            if (latest.closed === undefined) save({ ...latest, status: 'closed', closed: clock(), proof });
          });
          ackEscalations(root, row);
          return true;
        }
      }
      const { openTriggerRegistry, listLiveTriggers } = await import('../../loops/trigger-registry.js');
      const db = openTriggerRegistry(root);
      let owner: string | undefined;
      try { owner = listLiveTriggers(db).find(t => t.graphId === row.ref)?.owner; }
      finally { db.close(); }
      // A row that already has a repair (cell or goal) stays with it: asking its captain too would put a second hand on it.
      if (!row.cell && !row.goalId) owner ??= bodyCaptainOwner(row);
      if (owner) {
        if (!proof) mail(root, row, owner, 'LOOP-OWNER:' + owner);
        revise(root, (rows, save) => {
          const latest = rows.find(r => r.id === only)!;
          if (latest.closed !== undefined) return;
          save({ ...latest, owner, routed: latest.routed ?? clock(),
            status: proof ? 'closed' : 'routed', ...(proof ? { closed: clock(), proof } : {}) });
        });
        if (proof) ackEscalations(root, row);
        return true;
      }
    }
    // A row promoted by its repeat count waits here for its owner: that verdict stays, on this direct path too.
    if (row.owner !== 'RECOVERY') { if (row.owner || !row.structCell) delete row.verdict; row.status = 'new'; }
    let recoveryBoardFailed = false;
    let boardWriteFailed = false;
    let ledgerBusy: LedgerBusyError | undefined;
    const stage = (fn: () => void | Promise<void>) => async () => {
      if (expired()) return { ok: true, outcome: 'done' };
      if (snapshot) {
        snapshot.refresh();
        row = { ...snapshot.rows.get(only)! };
        if (row.closed !== undefined) return { ok: true, outcome: 'done' };
      }
      const before = JSON.stringify(row);
      try { await fn(); } catch (error) { row.error = String(error); }
      if (JSON.stringify(row) !== before) try { revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed !== undefined) return;
        const prior = JSON.parse(before), changed = row as unknown as Record<string, unknown>;
        const current = latest as unknown as Record<string, unknown>;
        const delta = Object.fromEntries(Object.keys(row).filter(k => JSON.stringify(changed[k]) !== JSON.stringify(prior[k]) && JSON.stringify(current[k]) === JSON.stringify(prior[k])).map(k => [k, changed[k]]));
        const next = { ...latest, ...delta };
        for (const k of Object.keys(prior)) if (!(k in row) && current[k] === prior[k]) delete (next as unknown as Record<string, unknown>)[k];
        save(next);
      }); } catch (error) {
        if (error instanceof LedgerBusyError) { ledgerBusy = error; throw error; }
        throw error;
      }
      return { ok: true, outcome: 'done' };
    };
    const result = await runGraph(join(policiesDir(), '../failure-inbox/graph.yaml'), { quiet: true, signal: helpers.signal, deps: { root, inProcessHandlers: {
      'classify-llm': stage(async () => {
        if (row.mass && row.suspect === undefined) {
          try { await identifySweepMassSuspect(row, root, clock(), helpers, expired); }
          catch (error) { held = true; throw error; }
        }
        // A row promoted by its repeat count (promoteRepeatFailures) has a verdict but no owner yet: route it, keep that verdict.
        if (row.verdict && row.owner) return;
        const { verdict, priority, decision } = row;
        await classify(row, root, helpers); row.routed = clock();
        if (verdict) Object.assign(row, { verdict, priority, decision });
      }),
      act: stage(async () => {
        if (proof) { row.pendingProof = proof; linkProof(row, proof); }
        if (!proof && !hasFailureDetail(row)) { row.status = 'routed'; row.decision = NO_DETAIL; return; }
        const no = !proof && !row.cell && !row.goalId ? opensNoRepair(row, clock()) : null;   // one that has its cell already goes on: it ends by a door
        if (no) { row.status = 'routed'; row.decision = no; return; }
        if (held || row.pendingProof || !row.verdict) return;
        if (row.door && !row.receipt) try {
          row.receipt = await bounded(helpers.act?.(row) ?? remedy(root, row), helpers.signal);
          row.quick = clock();
          if (row.verdict === 'QUICK') row.pendingProof = row.receipt;
        } catch (error) { row.error = String(error); }
        helpers.signal?.throwIfAborted();
        if (expired()) return;
        if (row.verdict === 'QUICK' && !row.receipt && clock() - row.submitted >= limit(root, 'failure_quick_min') * minute) {
          row.verdict = 'BOTH';
          row.decision = 'BOTH ' + row.priority + ' ' + row.ladder + ' · QUICK overdue, launching repair';
        }
        if (!hasFailureDetail(row)) { row.status = 'routed'; row.decision = NO_DETAIL; return; }
        if (row.verdict !== 'QUICK' && joinRepair(root, row, clock())) return;
        const waits = !!row.queued && !!row.goalId && waitingGoals(dirOf(root)).has(row.goalId);
        // the conductor took the write but did not make it: a live repair of another head owned the PR — ask again
        const goal = readLedger({ dir: dirOf(root) }).goals[row.goalId ?? ''];
        const refused = !waits && !!row.queued && (!goal || (!!row.head && goal.repairHead !== row.head));
        if (!waits && !refused) delete row.queued;   // a refused one stays marked until dispatch gets it in
        if (row.verdict !== 'QUICK' && !waits && (!row.cell || row.status === 'new' || refused || retry)) {
          if (helpers.mayOpen && !helpers.mayOpen(row)) { held = !(row.over?.again && row.decision === PR_OVER); return; }   // that one waits for a person, not for a place
          const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : 0;
          if (pr && helpers.prState) {
            let p: { state: string; closedAt: string | null };
            try { p = helpers.prState(pr); } catch (error) {   // an old record waits for the answer; a new failure does not
              if (clock() - row.submitted >= limit(root, 'failure_close_p50_min') * minute) { held = true; throw error; }
              p = { state: 'UNREAD', closedAt: null };
            }
            if (p.state === 'MERGED' || p.state === 'CLOSED') {   // nothing is left to repair in it
              const ends = endsWithPr(row, p);
              if (ends) row.pendingProof = (p.state === 'MERGED' ? 'PR merged #' : 'pr-closed #') + pr;
              if (!ends || p.state === 'CLOSED') { held = !row.over?.again; if (!row.structCell) row.decision = PR_OVER; }   // open for a person or a cause
              return;
            }
          }
          dispatch(root, row, new Date(clock()), retry || !!row.cell, helpers);
          helpers.opened?.(row);
        }
        row.status = 'routed';
        if (!row.queued && (!row.door || row.receipt)) delete row.error;
      }),
      watch: stage(() => {
        const goals = readLedger({ dir: dirOf(root) }).goals, merged = liveMergedPrs(root);
        const goal = goals[repairIdOf(row)];
        const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : goal?.pr;
        if (greenAnswers(row, goal)) row.pendingProof = goal!.greenReceipt;
        linkRepairPr(row, goal?.pr);
        if (goal?.pr && !row.pendingProof && merged?.has(goal.pr) && withoutCause(goal)) throw Error(`Repair #${goal.pr} landed and never said what broke: this record stays open until its cause is written`);
        let landed = !!pr && !!merged?.has(pr);
        // The list of landed pull requests names no time: ask, unless a proof stands. A recovery cell has its own rule below.
        if (landed && row.kind === 'pr' && !row.pendingProof && !repairIdOf(row).startsWith('FU-RECOVERY-') && !row.cell?.startsWith('FU-RECOVERY-')) {
          if (row.structCell || row.decision === PR_OVER) landed = false;
          else if (helpers.prState) {
            try { landed = endsWithPr(row, helpers.prState(pr!)); if (!landed) row.decision = PR_OVER; }
            catch (error) { landed = false; row.error = String(error); }   // unread: the next sweep asks again
          }
          if (!landed) held = !row.over?.again;   // taken back and reported again: no goal can repair an ended pull request, so somebody is called
        }
        if (goal?.status === 'placed' || goal?.pr || row.pendingProof || landed) row.status = 'fixing';
        if (goal?.inboxLaunchedAt) row.launched ??= Date.parse(goal.inboxLaunchedAt);
        if (goal && !goal.pr && !goal.greenReceipt && ['failed','carded'].includes(goal.status)) row.status = 'new';
        if (pr && landed) {
          // Commit the board first. A failed snapshot write leaves this incident open for the next sweep.
          if (goal && goal.pr === pr && goal.id === row.goalId && goal.id === row.cell && row.cell === 'FU-RECOVERY-' + row.id &&
              sameInstanceRoot(root, elanousStateRoot())) {
            try {
              const embedded = goal.goal ? contractFromDocument(goal.goal) : null;
              const contract = goal.contract ?? (embedded && 'value' in embedded ? embedded.value : undefined);
              if (!contract) throw Error('Recovery goal has no contract');
              completeRecoveryRepair(goal.version, row.id, pr, contract);
            } catch (error) { boardWriteFailed = true; recoveryBoardFailed = true; throw error; }
          } else if (row.goalId?.startsWith('FU-RECOVERY-') || row.cell?.startsWith('FU-RECOVERY-')) {
            // A merged PR is not proof for this incident until its own recovery cell and instance agree.
            delete row.pendingProof;
            const mismatch = !goal || goal.pr !== pr || goal.id !== row.goalId ? 'goal' :
              goal.id !== row.cell || row.cell !== 'FU-RECOVERY-' + row.id ? 'cell' : 'root';
            throw Error('Recovery ' + mismatch + ' mismatch for ' + row.id);
          }
          row.pendingProof ??= 'PR merged #' + pr;
        }
      }),
      finish: stage(() => {
        if (boardWriteFailed) return;
        const evidence = row.pendingProof;
        if (!recoveryBoardFailed && evidence && (proof || hasFailureDetail(row))) {
          // A green measurement can race placement. Retire only this incident's unplaced goal.
          if (repairIdOf(row) && !repairIdOf(row).startsWith('FU-RECOVERY-') && /^(test green|pr-closed)/i.test(evidence)) {
            const dir = dirOf(root);
            if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
            const write: GoalWrite = { op: 'retire', at: new Date(now).toISOString(), id: repairIdOf(row), why: 'failure-inbox ' + row.id, summary: evidence };
            if (waitingGoals(dir).has(repairIdOf(row))) queueGoalWrite(dir, write);
            else {
              const lockResult = withConductorLock(dir, 'green-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin,
                l => applyGoalWrite(l.goals, write));
              if (!lockResult.ok) throw Error(lockResult.busy || 'Conductor lock busy');
            }
          }
          delete row.error;
          delete row.pendingProof;
          row.proof = evidence;
          row.closed = clock();
          row.status = 'closed';
          ackEscalations(root, row);
        }
      }),
    } } });
    if (ledgerBusy) throw ledgerBusy;
    if (result.status !== 'done') throw Error('Failure sweep ' + result.status);
    return true;
  } finally {
    // Keep the incident lock through escalation so an in-flight remedy cannot overwrite its rung.
    try { if (!expired() && !held) escalateUnresolved(root, only, clock(), revise); } finally { unlock(); }
  }
}
// Cleanup closes bypass triage: no new graph run or repair goal is created by a close.
function closeRequestFingerprint(row: Failure): string {
  return createHash('sha256').update(JSON.stringify([row.id, row.kind, row.ref ?? null, row.line, row.count, row.submitted,
    row.lastSeen ?? null, row.observationRevision ?? 0, row.evidence ?? null, row.head ?? null, row.goalId ?? null])).digest('hex');
}
function closeCleanup(id: string, proof: string, root: string, now: number, dryRun: boolean, deps: CloseDeps, keepActiveGoal = false) {
  if (!failures(root).some(r => r.id === id)) throw Error('Unknown failure');
  const unlock = acquireLockSync(path(root) + '.' + id, { maxTries: 1, breakDeadHolder: true });
  try { return edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row) throw Error('Unknown failure');
    // the same close again finishes one that stopped between its two writes: only the goal is still to be retired
    const resume = row.closed !== undefined && row.proof === proof;
    if (row.closed !== undefined && !resume) throw Error('Failure already closed');
    const refuseWaiting = (reason: string) => {
      const refused = { ...row, error: `Close request refused: ${reason}` };
      delete refused.pendingClose;
      save(refused);
      return refused;
    };
    if (row.pendingClose) {
      if (row.pendingClose.proof !== proof) throw Error('A different close request is already waiting for the conductor ledger');
      if (row.pendingClose.fingerprint !== closeRequestFingerprint(row)) {
        if (dryRun) throw Error('Failure record changed while its close was waiting');
        return refuseWaiting('failure record changed while waiting for the conductor ledger');
      }
    }
    if (!resume) {
      try { verifyCleanup(row, proof, rows, root, now, deps); }
      catch (error) {
        if (!row.pendingClose || dryRun) throw error;
        if (error instanceof CloseEvidenceUnknown) {
          const waiting = { ...row, error: `Close request waiting: ${error.message}` };
          save(waiting);
          return waiting;
        }
        return refuseWaiting(error instanceof Error ? error.message : String(error));
      }
    }
    const dir = dirOf(root);
    if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
    const retire = (goals: Record<string, { status: string; why: string; host?: string; pr?: number | null; summary?: string; at: string }>) => {
      const goal = goals[goalIdOf(row)];
      if (!goal || (resume && goal.status === 'done')) return;
      // A verified single close does not cancel an owned recovery already in flight.
      if (keepActiveGoal && !resume && ownGoal(row, goal) && ['placed', 'verified', 'failed', 'carded'].includes(goal.status) &&
          (goal.status === 'placed' || goal.host || goal.pr)) return;
      if (!ownGoal(row, goal) || !['verified', 'done', 'failed', 'carded'].includes(goal.status) || goal.host ||
          (goal.pr && proof !== 'pr-closed #' + goal.pr))
        throw Error('Recovery goal still active or owned elsewhere');
      if (!dryRun) { goal.status = 'done'; goal.summary = proof; goal.at = new Date(now).toISOString(); }
    };
    if (dryRun) { retire(readLedger({ dir }).goals); return row; }
    const closed: Failure = { ...row, status: 'closed', closed: row.closed ?? now, proof };
    delete closed.pendingProof; delete closed.pendingClose; delete closed.error;
    // One durable inbox revision per close, written before the ledger: after a stop in between the goal still waits, but its record is closed,
    // so it is not placed, and the same close again retires it. The other order would show a repair as done that nobody made.
    const result = withConductorLock(dir, 'close-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin, l => {
      retire(l.goals);
      for (const goal of Object.values(l.goals)) {
        if (goal.id.startsWith('FU-RECOVERY-') && goal.why === 'failure-inbox ' + row.id &&
            ['verified', 'failed', 'carded'].includes(goal.status) && !goal.host && !goal.pr) {
          goal.status = 'done'; goal.summary = proof; goal.at = new Date(now).toISOString();
        }
      }
      if (!resume) save(closed, true);
      else if (row.pendingClose) save(closed, true);
    });
    if (!result.ok) {
      if (dryRun || proof.startsWith('merged-into ')) throw new LedgerBusy(result.busy);
      queueCloseRequest(dir, {
        id: row.id, root, at: new Date(now).toISOString(), evidence: proof,
        expected: { count: row.count, observationRevision: row.observationRevision ?? 0, lastSeen: row.lastSeen, head: row.head },
      });
      const waiting: Failure = { ...row, pendingProof: proof, error: result.busy || 'Conductor lock busy; close queued' };
      delete waiting.pendingClose;
      save(waiting);
      return waiting;
    }
    return resume ? (row.pendingClose ? closed : row) : closed;
  }); } finally { unlock(); }
}
export async function bulkCloseFailures(ids: string[], evidence: string, dryRun = true, root = elanousStateRoot(), now = Date.now(), deps: CloseDeps = {}) {
  if (!cleanupEvidence.test(evidence.trim())) throw Error('Bulk close requires verified cleanup evidence');
  if (!ids.length || ids.length > closePolicy().bulkMax || new Set(ids).size !== ids.length) throw Error('Empty, duplicate or oversized close batch');
  return ids.map(id => {
    try { const row = closeCleanup(id, evidence.trim(), root, now, dryRun, deps); return { id, line: row.line, evidence, status: dryRun ? 'eligible' : row.closed !== undefined ? 'closed' : row.pendingClose || row.pendingProof ? 'waiting' : 'refused', ...(row.error ? { error: row.error } : {}) }; }
    catch (error) { return { id, status: 'refused', error: String(error) }; }
  });
}
/** Leave a close for the conductor's next turn. */
export function queuePendingClose(root: string, asked: Failure | string, evidence: string, now: number): Failure {
  const target = typeof asked === 'string' ? failures(root).find(r => r.id === asked) : asked;
  if (!target) throw Error('Unknown failure');
  const dir = dirOf(root);
  if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
  queueCloseRequest(dir, {
    id: target.id, root, at: new Date(now).toISOString(), evidence,
    expected: { count: target.count, observationRevision: target.observationRevision ?? 0, lastSeen: target.lastSeen, head: target.head },
  });
  return edit(root, (rows, save) => {
    const latest = rows.find(r => r.id === target.id);
    if (!latest || latest.closed !== undefined) return latest ?? target;
    const next: Failure = { ...latest, pendingProof: evidence };
    delete next.error;
    save(next, true);
    return next;
  });
}

function retireGoalsForClose(row: Failure, rows: readonly Failure[], goals: Record<string, { id?: string; status: string; why?: string; host?: string; pr?: number | null; summary?: string; at?: string; wait?: { code: string } }>, evidence: string, nowMs: number): void {
  const at = new Date(nowMs).toISOString();
  // Cases of one cause share a structural goal (promoteRepeatFailures): it stays until the last of them closes.
  const shared = new Set(rows.flatMap(r => r.id !== row.id && r.closed === undefined && r.structCell ? [r.structCell] : []));
  for (const goal of Object.values(goals)) {
    const id = goal.id ?? '';
    if (shared.has(id)) continue;
    if (!['verified', 'failed', 'carded'].includes(goal.status) || goal.host || goal.pr) continue;
    const matches = goal.why === 'failure-inbox ' + row.id || id === row.goalId || id === row.cell || id === 'FU-RECOVERY-' + row.id
      || (id === row.structCell && goal.wait?.code === 'cause-first'); // it waited for the cause that is gone now
    if (matches) { goal.status = 'done'; goal.summary = evidence; goal.at = at; }
  }
}

export function applyPendingClose(
  req: CloseRequest,
  goals: Record<string, { id?: string; status: string; why?: string; host?: string; pr?: number | null; summary?: string; at?: string }>,
  nowMs: number,
): { ok: true } | { ok: false; why: string } {
  return edit(req.root, (rows, save) => {
    const row = rows.find(r => r.id === req.id);
    if (!row) return { ok: false as const, why: 'Unknown failure' };
    if (row.closed !== undefined) {
      if (row.proof === req.evidence) {
        retireGoalsForClose(row, rows, goals, req.evidence, nowMs);
        return { ok: true as const };
      }
      return { ok: false as const, why: 'Failure already closed' };
    }
    const changes: string[] = [];
    if (row.count !== req.expected.count) changes.push(`count ${req.expected.count} -> ${row.count}`);
    if ((row.observationRevision ?? 0) !== req.expected.observationRevision)
      changes.push(`observationRevision ${req.expected.observationRevision} -> ${row.observationRevision ?? 0}`);
    if (row.lastSeen !== req.expected.lastSeen) changes.push('lastSeen changed');
    if (row.head !== req.expected.head) changes.push(`head ${req.expected.head ?? 'none'} -> ${row.head ?? 'none'}`);
    if (changes.length) {
      const why = `Record changed while waiting to close (${changes.join(', ')})`;
      const refused: Failure = { ...row, error: why };
      if (refused.pendingProof === req.evidence) delete refused.pendingProof;
      save(refused, true);
      return { ok: false as const, why };
    }
    retireGoalsForClose(row, rows, goals, req.evidence, nowMs);
    const closed: Failure = { ...row, status: 'closed', closed: nowMs, proof: req.evidence };
    delete closed.pendingProof;
    delete closed.error;
    save(closed, true);
    ackEscalations(req.root, closed);
    return { ok: true as const };
  });
}

export async function closeFailure(id: string, evidence: string, root = elanousStateRoot(), now = Date.now(), deps: CloseDeps = {}) {
  const evidenceTrimmed = evidence.trim();
  if (cleanupEvidence.test(evidenceTrimmed)) {
    const testGreen = /^test green(?:\s|$)/i.test(evidenceTrimmed);
    try { return closeCleanup(id, evidenceTrimmed, root, now, false, deps, testGreen); }
    catch (error) {
      if (testGreen && error instanceof LedgerBusy && error.row && error.row.closed === undefined)
        return queuePendingClose(root, error.row, evidenceTrimmed, now);
      throw error;
    }
  }
  if (!/^(PR merged #?[1-9]\d*|host ready\s+\S.*)$/i.test(evidenceTrimmed))
    throw Error('Provide PR merged #N, test green <receipt>, host ready <receipt>, pr-closed #N, superseded-by <row|#PR>, merged-into <row>, subject-gone, test-gone <main commit>, test-never <main commit> or obsolete-backfill');
  const target = failures(root).find(r => r.id === id);
  if (!target) throw Error('Unknown failure');
  if (/^host ready/i.test(evidenceTrimmed)) verifyHostReady(target, evidenceTrimmed, root, now);
  if (/^host ready/i.test(evidenceTrimmed) && !isHealFailure(target) && target.kind !== 'loop' && target.kind !== 'other')
    throw Error('Host readiness cannot clear a test or PR failure');
  const merged = /^PR merged #?([1-9]\d*)$/i.exec(evidenceTrimmed);
  let recordedProof = evidenceTrimmed;
  if (merged) {
    const n = Number(merged[1]);
    if (target.kind === 'pr' && String(n) !== target.ref?.replace('#', '')) throw Error('Wrong PR receipt');
    let linked = target.kind === 'pr' || !!target.repairPrs?.includes(n);
    if (!linked && target.goalId) {
      const dir = dirOf(root);
      if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
      linked = readLedger({ dir }).goals[target.goalId]?.pr === n;
    }
    const reason = deps.reason?.trim();
    if (!linked && !/\p{L}/u.test(reason ?? '')) throw Error('Provide --reason explaining why this unrelated PR ended the failure');
    verifyMergedPr(n, deps);
    // Keep the explanation with the receipt, including on a queued close. An unrelated PR is not added to repairPrs.
    if (reason) recordedProof += ` · reason: ${reason}`;
  }
  try {
    await runInbox(root, now, id, recordedProof);
  } catch (error) {
    if (error instanceof LedgerBusyError) return queuePendingClose(root, target, recordedProof, now);
    throw error;
  }
  const row = failures(root).find(r => r.id === id);
  if (row?.closed !== undefined) {
    try { reapRecoveryGoals(root, [row]); } catch (error) { if (!(error instanceof LedgerBusyError)) throw error; }
  }
  if (!row || (row.closed === undefined && !row.pendingProof)) throw Error('Failure closure unavailable');
  return row;
}

// Only the host pass uses this door. Require the persisted measurement itself, not
// the timestamp in a caller-supplied proof or an older still-fresh readiness row.
export async function closeMeasuredHostGap(id: string, host: string, bundle: string, root: string, now: number) {
  const target = failures(root).find(r => r.id === id);
  if (!target || target.closed !== undefined || target.by !== 'HEAL' || target.ref !== 'fleet-capacity' ||
      target.line !== `Capability gap ${host}/${bundle}: restore granted abilities and remeasure.`) throw Error('Not an open host gap');
  const { resourceFacts } = await import('../resource-facts/index.js');
  const { resourceLedgerPath } = await import('../../resource-ledger/resource-ledger.js');
  const fact = resourceFacts({ ledgerPath: resourceLedgerPath(root), now: new Date(now), fresh: true }).hosts.find(h => h.host === host);
  const at = Date.parse(fact?.readiness?.at ?? '');
  if (!Number.isFinite(at) || at <= (target.lastSeen ?? target.submitted) || at > now) throw Error('New host measurement unavailable');
  const proof = `host ready ${host}/${bundle} measured ${new Date(at).toISOString()}`;
  verifyHostReady(target, proof, root, now);
  await runInbox(root, now, id, proof, false, {}, undefined, undefined, 'automatic');
  const row = failures(root).find(r => r.id === id);
  if (!row || row.closed === undefined) throw Error('Failure closure unavailable');
  try { reapRecoveryGoals(root, [row]); } catch (error) { if (!(error instanceof LedgerBusyError)) throw error; }
  return row;
}

// The train has directly measured the main ratchet; a bare SHA supplied through
// the public close door is still never accepted as a test receipt.
export async function closeMainRatchetFixed(id: string, main: string, root = elanousStateRoot(), now = Date.now()) {
  const target = failures(root).find(r => r.id === id);
  const { mainRedStatePath } = await import('../silence-sources/index.js');
  const measured = readJson<{ status?: string; head?: string; checkedAt?: string; goalId?: string }>(mainRedStatePath(root));
  const at = Date.parse(measured?.checkedAt ?? '');
  if (!target || target.kind !== 'main-red' || target.by !== 'LAND' || !target.goalId || measured?.goalId !== target.goalId ||
      !/^[a-f0-9]{40}$/i.test(main) || measured?.status !== 'green' || measured.head !== main ||
      !Number.isFinite(at) || at < (target.lastSeen ?? target.submitted) || at > now) {
    throw Error('Main ratchet green measurement unavailable');
  }
  await runInbox(root, now, id, 'test green ' + main);
  const row = failures(root).find(r => r.id === id);
  if (row?.closed !== undefined) reapRecoveryGoals(root, [row]);
  if (!row || (row.closed === undefined && !row.pendingProof)) throw Error('Failure closure unavailable');
  return row;
}

// The main types reader has already measured the whole tree and reconciled this
// row's diagnostics. Like main builds, it closes through the internal measured
// path rather than treating its receipt as an externally verified test name.
export async function closeMainTypesFixed(id: string, receipt: string, root = elanousStateRoot(), now = Date.now()) {
  const target = failures(root).find(r => r.id === id);
  if (!target || target.kind !== 'loop' || !target.ref?.startsWith('main-types:')) {
    throw Error('Not a main types failure');
  }
  await runInbox(root, now, id, 'test green ' + receipt);
  const row = failures(root).find(r => r.id === id);
  if (row?.closed !== undefined) reapRecoveryGoals(root, [row]);
  if (!row || (row.closed === undefined && !row.pendingProof)) throw Error('Failure closure unavailable');
  return row;
}

export async function closeMainBuildFixed(id: string, receipt: string, root = elanousStateRoot(), now = Date.now()) {
  const target = failures(root).find(r => r.id === id);
  if (!target || target.kind !== 'loop' || !['main-web-build', 'main-desktop-build', 'main-start-build', 'main-ios-build', 'main-mac-helper-build'].includes(target.ref ?? '')) {
    throw Error('Not a main build failure');
  }
  await runInbox(root, now, id, 'test green ' + receipt);
  const row = failures(root).find(r => r.id === id);
  if (row?.closed !== undefined) reapRecoveryGoals(root, [row]);
  if (!row || (row.closed === undefined && !row.pendingProof)) throw Error('Failure closure unavailable');
  return row;
}

export function markFailureP0(id: string, note: string, root = elanousStateRoot(), now = Date.now()) {
  edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined) return;
    save({ ...row, priority: 'P0', lastSeen: now, decision: `P0 ${note}`, evidence: `${note}\n${row.evidence ?? ''}`.slice(0, failureEvidenceMaxChars) });
  });
}

// HEAL owns infrastructure revisions; a concurrent repeat must retain its count and evidence.
export function recordHealResult(root: string, id: string, now: number, proof: string | undefined, detail: string, expectedCount: number, expectedObservationRevision = 0) {
  return edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined || failureHandoff(row) || !isHealFailure(row)) return false;
    if (row.count !== expectedCount || (row.observationRevision ?? 0) !== expectedObservationRevision) {
      proof = undefined;
      detail = (row.count !== expectedCount
        ? 'Failure repeated during repair; fresh verification required. '
        : 'Observation changed during repair; fresh verification required. ') + detail;
    }
    save({ ...row, owner: 'HEAL', quick: now, routed: row.routed ?? now, status: proof ? 'closed' : 'routed',
      ...(proof ? { closed: now, proof, closureSource: 'automatic' as const } : { error: detail }) });
    if (proof) ackEscalations(root, row);
    return !!proof;
  });
}
