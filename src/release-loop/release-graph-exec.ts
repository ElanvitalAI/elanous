import { formatLeftBehind } from './cut-commit.js';
import { PUBLIC_COPY_STEPS, publicHold, type PublicHold } from './public-hold.js';
import { healReleaseBudgetStop, releaseChildActor } from './release-graph-budget-heal.js';
import { recordLandingWindow } from './landing-window.js';
import { activateRoster, readRoster, rosterOffBoard } from '../kit/work-pull/index.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { gatePlacement } from '../kit/gate-desk/placement.js';
import { hasRetirementInfo, hostsFor, workerHosts } from '../kit/resource-facts/route.js';
import { DEFAULT_RELEASE_PAGES_HOST } from '../kit/resource-facts/defaults.js';
/**
 * Release graph executor — the rocket-launch countdown (내부 문서 `release-loop-agent` §A7 · RELEASE-ROCKET L-0…L-9)
 * as a DAG that REPLAYS the manual quick-pass REL actually walked (0.3.30/0.3.31 QP-01…QP-09 · 0.3.35 critpath + rail).
 *
 * Principle (CEO 11-25 19:0x/19:2x):
 *   - Each step = the SAME command REL runs by hand. No new release mechanics.
 *   - Steps declare `needs:` (real data/ordering deps only); independent steps run concurrently under per-host caps.
 *   - Checks are ADVISORY: a failed predicate records a warning (+ one card in live) and the run continues.
 *     Hard stops include (a) a `hard` step's command exits non-zero, including the active HQ rail,
 *     (b) a security NO-GO, (c) an explicit CEO/REL/OP NO-GO (`release graph nogo` or a NO-GO row in the poll ledger).
 *     A failed Windows step (sign · feed stage · feed publish; exit, could not start, or a success without a valid receipt) holds
 *     only the Windows steps (`windows-held`): npm, the Mac feed and the rest of the release go on. It is never silent: the step
 *     stays «failed», REL is woken, and one card names the cause and the command that resumes Windows alone.
 *   - Manual-step parity: a step REL did by hand is auto-detected (steward shadow `actual` + direct probes) or marked
 *     (`release graph mark`) and the DAG continues from it. Before running a step in live, detection runs first — a
 *     publish REL already did is never re-run.
 *   - Modes: `shadow` records «would run <cmd> at <time>» and executes nothing; `live` executes — only when the config
 *     says `release.graph.mode = live` AND `release.graph.version = <this version>` for admission. A published run retains its tail under its immediate successor.
 *   - Stall guard (live): no step status change for 15 min while unfinished → wake REL + card to OP (once per stall).
 *
 * State: <stateRoot>/release-graph/<version>/{state.json, ledger.jsonl, logs/}. One tick = `tickRelease`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, openSync, createReadStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { gte } from 'semver';
import { parse as parseYaml } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { evaluatePredicate, type ConditionProbes, type Predicate } from '../loops/trigger-conditions.js';
import { isAutoSurgeryDue, loadReleaseCadencePolicy, type ReleaseCadencePolicy } from '../kit/release-cadence/index.js';
import type { CutFenceVerdict } from '../kit/decision-fence/index.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { DESKTOP_GATE_FILE, VERIFY_RECEIPT_FILE, desktopPublishGate, desktopVerifyGate, isHandMark, readVerifyReceipt, writeDesktopGate, type DesktopVerifyGatePolicy } from '../kit/release-desktop-gate/index.js';
import { graphSixLineReceipts, readSixLinesTable, renderSixLinesTable, sixLinesDirFor, writeSixLineReceipt } from './rehearsal-six-lines.js';

const defaultRepoRoot = () => join(homedir(), 'elanous-hq', 'repo.git');

export type Mode = 'shadow' | 'live';
export type Phase = 'L-0' | 'L-1' | 'L-2' | 'L-3' | 'L-4' | 'L-5' | 'L-6' | 'L-7' | 'L-8' | 'L-9';
export type Host = 'mshq' | 'minim5' | 'remote' | 'none';
/** Capped hosts from the golden ledger (QUICKPASS-GOLDEN «host caps»); `none` = uncapped. */
export type GoldenHost = string;
export type Anchor = 'rehearsal' | 'hard-rehearsal' | 'cut' | 'publish' | 'demo';
export type StepStatus = 'pending' | 'would-run' | 'running' | 'done' | 'failed' | 'skipped';

export interface Check {
  id: string;
  predicate: Predicate;
  /** Whether an unmet predicate can stop the normal profile. Explicit NO-GO always stops. */
  onMiss: 'advisory' | 'strict';
  /** What the manual quick-pass did when this did not hold (the waiver line in the ledger). */
  waive: string;
}

export interface StepDef {
  id: string;
  phase: Phase;
  label: string;
  /** Direct prerequisites. A step may start only after every ancestor is satisfied. */
  needs: string[];
  /** PUBLIC-COPY-CAN-WAIT: this step sends nothing while its version is kept out of the public repository. */
  held?: Pick<PublicHold, 'by' | 'reason'>;
  /** Earliest start = anchor + offsetMin (a clock gate, not a dependency). */
  clock?: { anchor: Anchor; offsetMin: number };
  /** Phase clock: minutes after the step became runnable by which it should be done (late → advisory card). */
  maxWaitMin: number;
  host: GoldenHost;
  /** Configured pregate host replaced by this step’s admitted host. */
  pregateFallbackFrom?: string;
  /** Non-zero exit stops the run (build/publish mechanics). Soft steps record a warning and continue. */
  hard: boolean;
  /** Cleanup that runs even after a stop (traffic-restore). */
  always?: boolean;
  /** In the quick path (default true). Full-path-only steps are skipped by --quick. */
  quick: boolean;
  /** Warm duration (minutes) measured in the golden ledger (0.3.35 receipts). */
  expectMin: number;
  /** The exact manual command (one shell line). `null` = a decision gate (checks only). */
  cmd: string | null;
  checks: Check[];
  /** An in-process step the tick itself performs (no shell): `board-flip` = CURRENT-RELEASE-ONE-SOURCE · `rehearsal-resume` = dry-run mid-release resume. */
  inProcess?: 'board-flip' | 'rehearsal-resume';
}

/** The step that moves the one current-board record after a real publish (before npm · verify · dev-bump). */
export const BOARD_FLIP_STEP = 'board-flip';
export const REHEARSAL_RESUME_STEP = 'rehearsal-resume';

/** What the board-flip step reports back (the writer is injected: the CLI wires `flipBoardAfterPublish` + the announce). */
export interface BoardFlipResult { kind: 'flipped' | 'already' | 'refused'; current: string; previous: string | null; reason?: string; announced?: Record<string, string> }

export interface ReleaseClock { rehearsalAt: string; hardRehearsalAt?: string; cutAt: string; publishAt: string; demoAt?: string }

export interface StepState {
  /** Preserve the Mac failure while the independent Windows feed finishes. */
  /** A desktop step of the cut before this one is still at work: the same step waits until that process is gone. */
  waitPid?: number;
  deferredMacFailure?: { reason: string; cause?: string };
  status: StepStatus;
  readyAt?: string;
  /** Shadow prediction timestamp, preserved when the step is queued for live execution. */
  wouldRunAt?: string;
  startedAt?: string;
  endedAt?: string;
  pid?: number;
  exit?: number | null;
  by?: string;
  ref?: string;
  /** REL's actual (detected or marked) time — the «REL actual» column of the shadow comparison. */
  actualAt?: string;
  actualEvidence?: string;
  warnings?: string[];
  /** PUBLIC-COPY-CAN-WAIT: this step let the ones behind it go on and sent nothing. It was not published. */
  held?: Pick<PublicHold, 'by' | 'reason'>;
  /** The child claimed success without evidence for the current cut. */
  invalidDesktopReceipt?: boolean;
  lateCarded?: boolean;
  /** Progress watch: the step log's size and when it last grew (stall = no growth for STALL_MIN). */
  logSize?: number;
  lastOutputAt?: string;
  stallWoken?: boolean;
  /** RELEASE-CUT-TRIGGER-OWNER: the cut waits on a half-made hand cut — carded once. */
  handWaitCarded?: boolean;
  /** CUT-TAKES-THE-MEASURED-COMMIT: the commit the cut started from; one card per wait. */
  cutFrom?: string; cutWaitCarded?: boolean;
  /** DECISION-FENCE-AT-CUT: the decision epoch already warned at cut so re-ticks emit at most one card per epoch. */
  fenceWarnedEpoch?: number;
  /** RELEASE-STEP-HEAL: retries the decision ladder already spent on this step, per failure class (graphs/release/step-heal.yaml). */
  healRetries?: Partial<Record<HealClass, number>>;
  /** RELEASE-STEP-HEAL: a healed step waits until this time (and, for `network`, until the network probe answers). */
  retryAfter?: string;
  /** RELEASE-STEP-HEAL: the class the pending retry waits on (`network` waits on the probe too). */
  retryClass?: HealClass;
  /** RELEASE-STEP-HEAL: when the step first fell into the network wait (give_up_after_min counts from here). */
  netWaitSince?: string;
  /** Pregate's single retry uses a host from the tool's own rejection. */
  pregateRetryHost?: string;
  pregateAttemptHost?: string;
}

/** RELEASE-STEP-HEAL failure classes the decision ladder retries (graphs/release/step-heal.yaml). */
export type HealClass = 'dead-pid' | 'network';

export interface StepHealPolicy {
  neverRetry: string[];
  deadPid: { maxRetries: number };
  network: { maxRetries: number; waitMin: number; giveUpAfterMin: number; patterns: string[]; tailBytes: number };
}

/** Fail-closed reader for graphs/release/step-heal.yaml (the executor's decision ladder · change behaviour there, not here). */
export function parseStepHealPolicy(text: string): StepHealPolicy {
  const raw = parseYaml(text) as Record<string, any> | null;
  const fail = (what: string): never => { throw new Error(`step-heal policy: ${what}`); };
  if (!raw || raw.version !== 1) fail('version must be 1');
  const int = (v: unknown, key: string, min = 0): number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : fail(`${key} must be an integer ≥ ${min}`);
  const dp = raw!.dead_pid ?? fail('dead_pid missing'); const nw = raw!.network ?? fail('network missing');
  const patterns = Array.isArray(nw.patterns) && nw.patterns.every((x: unknown) => typeof x === 'string' && x.length > 0) ? nw.patterns as string[] : fail('network.patterns must be non-empty strings');
  const never = raw!.never_retry ?? [];
  if (!Array.isArray(never) || !never.every((x: unknown) => typeof x === 'string')) fail('never_retry must be a list of step ids');
  return {
    neverRetry: never as string[],
    deadPid: { maxRetries: int(dp.max_retries, 'dead_pid.max_retries') },
    network: { maxRetries: int(nw.max_retries, 'network.max_retries'), waitMin: int(nw.wait_min, 'network.wait_min'),
      giveUpAfterMin: int(nw.give_up_after_min, 'network.give_up_after_min', 1), patterns, tailBytes: int(nw.tail_bytes, 'network.tail_bytes', 256) },
  };
}

const stepHealPolicyCache = new Map<string, { mtimeMs: number; size: number; value: StepHealPolicy }>();
export function stepHealPolicyPath(root = resolve(import.meta.dir, '../..')): string { return join(root, 'graphs', 'release', 'step-heal.yaml'); }
export function loadStepHealPolicy(path = stepHealPolicyPath()): StepHealPolicy {
  const st = statSync(path);
  const cached = stepHealPolicyCache.get(path);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.value;
  const value = parseStepHealPolicy(readFileSync(path, 'utf8'));
  stepHealPolicyCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
  return value;
}

/** The network class: the step log's tail names a transport failure (DNS · TLS · git RPC) — not the step's own verdict. */
export function isNetworkFailure(logTail: string, policy: StepHealPolicy): boolean {
  return policy.network.patterns.some(p => logTail.includes(p));
}

function readTail(path: string, bytes: number): string {
  try { const b = readFileSync(path); return b.subarray(Math.max(0, b.length - bytes)).toString('utf8'); } catch { return ''; }
}

const REHEARSAL_ERROR_LINE_RE = /\b(error|err|fail|failed|failure|fatal|exception|panic|refused|denied|invalid|untrusted|expired|missing|cannot|could not|unable to|timeout|timed out)\b|^ERR!|CSSMERR_/iu;

/** Extract the most relevant single error line from a failed rehearsal step's log tail. */
export function rehearsalStepErrorLine(logTail: string): string | undefined {
  const lines = logTail.split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return undefined;
  let picked: string | undefined;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (REHEARSAL_ERROR_LINE_RE.test(lines[i]!)) { picked = lines[i]!; break; }
  }
  picked ??= lines.at(-1)!;
  return picked.length > 300 ? `${picked.slice(0, 297)}...` : picked;
}

/** Whether a rehearsal run still has undelivered owner failure notices awaiting retry. */
export function hasPendingRehearsalNotices(stateRoot: string, version: string): boolean {
  return readPendingRehearsalNotices(stateRoot, version).length > 0;
}

type PendingRehearsalNotice = { step: string; body: string };

function pendingRehearsalNoticesPath(stateRoot: string, version: string): string {
  return join(runDir(stateRoot, version), 'pending-rehearsal-notices.json');
}

function readPendingRehearsalNotices(stateRoot: string, version: string): PendingRehearsalNotice[] {
  try {
    const raw = JSON.parse(readFileSync(pendingRehearsalNoticesPath(stateRoot, version), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is PendingRehearsalNotice =>
      Boolean(item && typeof item === 'object' && typeof item.step === 'string' && typeof item.body === 'string'));
  } catch {
    return [];
  }
}

function writePendingRehearsalNotices(stateRoot: string, version: string, notices: PendingRehearsalNotice[]): void {
  const path = pendingRehearsalNoticesPath(stateRoot, version);
  if (notices.length === 0) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(notices, null, 1)}\n`);
  renameSync(tmp, path);
}

export interface RunState {
  /** A healed pre-build hard stop requires the Mac signing build before publication. */
  healedSigningGate?: boolean;
  /** Only this already-published run can finish under the approval it handed off. */
  publishedSuccessor?: string;
  /** A live fallback card has been posted for this run. */
  pregateFallbackCarded?: boolean;
  prepareHqCarded?: boolean;
  desktopCandidate?: string;
  rolloverAtCutDone?: boolean;
  /** Deterministic cut event id recorded when cut rollover ran (prevents duplicate rollover on re-injection). */
  cutRolloverEventId?: string;
  /** Who opened the run (`release-rocket` = the cut-time owner · absent = a hand `release graph run`). */
  createdBy?: string;
  version: string;
  quick: boolean;
  clock: ReleaseClock;
  notesFile: string;
  prepDir: string;
  createdAt: string;
  lastProgressAt: string;
  hardStop?: { at: string; by: string; reason: string; step?: string; noncritical?: boolean } | null;
  steps: Record<string, StepState>;
  done?: boolean;
  /** `rehearsal` = the dry-run subset of the same DAG (stored under <v>-rehearsal); absent = the release itself. */
  kind?: 'rehearsal';
  /** A receipt-holding step currently being remeasured; its old receipt remains authoritative until completion. */
  remeasureStep?: string;
  /**
   * `normal` = the guarded run: a failed advisory check or soft step STOPS (the old hand-run refusals). `quick-surgery`
   * (default) = the official publish path: non-critical refusals are warnings, parallel, mark/skip with a reason.
   * A `normal` run blocked by a non-critical stop switches itself to `quick-surgery` at publish − AUTO_SURGERY_MIN.
   */
  profile?: Profile;
}

export type Profile = 'normal' | 'quick-surgery';
/** At publish − autoSurgeryBeforePublishMin (graphs/policies/release-cadence.yaml), a normal run blocked by non-critical refusals switches to quick-surgery. */
export const AUTO_SURGERY_MIN = loadReleaseCadencePolicy().waiver.autoSurgeryBeforePublishMin;

export interface LedgerRow { at: string; kind: string; step?: string; [k: string]: unknown }

/** An active step with no output for STALL_MIN → wake REL (the «Remaining seats: 26» case). */
export const STALL_MIN = 15; // CEO 11-25: no phase progress for 15 min in live → wake REL + card.
/** Per-host concurrency (QUICKPASS-GOLDEN: mshq 1 · minim5 1 · msb1 1 · the public publish 1). */
export const GOLDEN_HOST_CAP: Record<GoldenHost, number> = { mshq: 1, minim5: 1, 'msb1': 1, publish: 1, none: Number.POSITIVE_INFINITY };
/** @deprecated #40123 shape; the executor uses GOLDEN_HOST_CAP. */
export const HOST_CAP: Record<Host, { heavy: number; any: number }> = {
  mshq: { heavy: 1, any: 1 }, minim5: { heavy: 1, any: 1 }, remote: { heavy: 2, any: 2 }, none: { heavy: 99, any: 99 },
};
/** Security-4 marker: any step (or `release graph nogo --security`) that writes this file stops the run (boundary · auth · secret · destructive). */
/** Kingdom voters of the full-path L-2 poll (the quick path asks OP only at `go`). */
export const POLL_VOTERS = ['REL', 'JUD', 'RES', 'UX', 'TC'];
/** Security-4 env name handed to every step. */
export const SECURITY4_ENV = 'ELANOUS_RELEASE_GRAPH_SECURITY4';
/** Step receipt env name handed to every live release-graph step (`publish`, etc.). */
export const RELEASE_STEP_RECEIPT_ENV = 'ELANOUS_RELEASE_STEP_RECEIPT';

function q(s: string): string { return /^[\w./@:+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`; }

/**
 * Build the cut's version rewrite; tolerate a stale main dev version but fail loudly when no dev version exists.
 * Only the own-version fields move: a JSON `"version": "X.Y.Z-dev.N"` value and the ACP registry `"elanous@X.Y.Z-dev.N"`
 * package pin. A dependency such as `"@typescript/native-preview": "7.0.0-dev.20260707.2"` is never touched (0.4.5 cut).
 */
export function releaseCutVersionBumpCommand(version: string, files: readonly string[]): string {
  const perl = String.raw`$n += s/("version"\s*:\s*"|"elanous@)\d+\.\d+\.\d+-dev\.\d+(")/$1$ENV{ELANOUS_RELEASE_VERSION}$2/g; END { die "RELEASE_CUT_ZERO_MATCH: no X.Y.Z-dev.N version found in cut manifests\n" unless $n }`;
  return `ELANOUS_RELEASE_VERSION=${q(version)} perl -pi -e ${q(perl)} ${files.map(q).join(' ')}`;
}

/**
 * RELEASE-GRAPH-TAIL-STEPS-FIX (대표 12-02 «0.4.4 = 클라우드 본부 gcp1»): the hosts the tail steps reach are config values
 * (`release.graph.pregateHost` · `release.graph.pagesHost` · `release.graph.railHosts`), never literals — an office host
 * (minim5 · msb1) may be off while a Linux cloud HQ publishes. `pagesHost: 'local'` builds the docs on this host.
 */
export interface PlanOptions {
  cli?: string; seatState?: string; uid?: number; publicRepo?: string; cadence?: ReleaseCadencePolicy;
  /** Optional preferred host; falls back to the first admitted host if unavailable. */
  pregateHost?: string;
  /** Inject the world fact for isolated plans/tests; live plans resolve it through resource facts. */
  pregateHosts?: readonly string[];
  /** docs build host (`deploy-pages --remote <h>`; default minim5 · `local` = no `--remote`). */
  pagesHost?: string;
  /** Additional rail graph targets from release.graph.railHosts. */
  railHosts?: string;
  /** Active HQ from resource facts. Null represents a local plan without a known HQ identity. */
  railHqHost?: string | null;
  /** Isolated plans can supply the same snapshot used for HQ and peer admission. */
  railFacts?: ReturnType<typeof resourceFacts>;
}
/** Release tail defaults (a Linux HQ sets the config keys). The rail step targets the active HQ (resource facts) plus
 *  release.graph.railHosts (#43408) — there is no default rail list (SOLD-HOST-MBP-IN-CODE-DEFAULTS: the old one named a sold host).
 *  The pages host is the resource-facts seed (defaults.ts), not a literal here. */
export const RELEASE_TAIL_DEFAULTS = { pagesHost: DEFAULT_RELEASE_PAGES_HOST } as const;
// Preserve historical run layouts before the first stable Windows feed.
const { windows_first_stable } = parseYaml(readFileSync(new URL('../../graphs/policies/desktop-update-feed.yaml', import.meta.url), 'utf8'));
const desktopPlan = parseYaml(readFileSync(new URL('../../graphs/policies/release-desktop-steps.yaml', import.meta.url), 'utf8')) as {
  command: string;
  steps: DesktopStep[]; steps_before: DesktopStep[]; early_from: string; fast_from: string; part_ready_from: string;
  verify_gate: DesktopVerifyGatePolicy;
};
interface DesktopStep { id: string; needs: string[]; minutes: number; public?: true }
/** DESKTOP-SIGNED-BEFORE-PUBLISH: this version builds and signs before `publish`, and the Mac feed is a step of its own. A failure there
 *  holds its platform, never the release. */
export const desktopBuiltBeforePublish = (version: string): boolean => gte(version, desktopPlan.early_from);
export const desktopRequiresCliVersion = (version: string): boolean => gte(version, desktopPlan.fast_from);
const desktopEarly = desktopBuiltBeforePublish;
/** INSTALL-PART-READY-BEFORE-PUBLISH: the part is made in a step of its own, before `publish`; `install-parts` then only signs and sends it. */
const PART_BUILD = 'install-parts-build', PART_STEPS: readonly string[] = [PART_BUILD, 'install-parts'];
const partReadyEarly = (version: string): boolean => gte(version, desktopPlan.part_ready_from);
const desktopSteps = (version: string): readonly DesktopStep[] => desktopEarly(version) ? desktopPlan.steps : desktopPlan.steps_before;

/** Each platform publishes and fails on its own: the first desktop step is the Mac build and feed, the rest are Windows. */
const [MAC_STEP, ...WINDOWS_STEPS] = desktopPlan.steps_before.map(({ id }) => id) as [string, ...string[]];
const MAC_FEED = 'desktop-mac-feed';

export function lintDesktopSteps(steps: StepDef[], version?: string) {
  if (version && desktopEarly(version)) {
    for (const want of desktopPlan.steps) {
      const found = steps.filter(step => step.id === want.id), step = found[0];
      if (found.length !== 1 || !step?.quick || !step.hard || !step.cmd || !want.needs.every(need => step.needs.includes(need)) || (want.public && !want.needs.includes('publish')))
        throw new Error(`release graph requires quick ${want.needs.join(', ')} → ${want.id}`);
    }
    return;
  }
  let previous = version && desktopRequiresCliVersion(version) ? 'cli-version' : 'verify';
  for (const id of ['desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish']) {
    const matches = steps.filter(step => step.id === id);
    const step = matches[0];
    if (matches.length !== 1 || !step?.quick || !step.hard || !step.cmd || !step.needs.includes(previous))
      throw new Error(`release graph requires quick ${previous} → ${id}`);
    previous = id;
  }
}

// A zero exit from a wrapper cannot attest to signing or CDN verification.
function desktopReceiptError(state: RunState, id: string, receipt?: Record<string, unknown>): string | undefined {
  if (id !== 'desktop-win-sign' && id !== 'desktop-feed-publish' && !(desktopEarly(state.version) && (id === MAC_STEP || id === MAC_FEED || id === 'desktop-win-feed-stage'))) return;
  if (!receipt || receipt.version !== state.version || !receipt.commit || receipt.outcome === 'fail') return 'invalid receipt for this cut';
  try {
    if (receipt.commit !== readFileSync(join(dirname(state.prepDir), 'cut.sha'), 'utf8').trim()) return 'invalid receipt for this cut';
  } catch { return 'invalid receipt for this cut'; }
  if (id === MAC_STEP || id === 'desktop-win-feed-stage') return;
  const valid = id === MAC_FEED ? receipt.macFeedVerified === true : id === 'desktop-win-sign'
    ? receipt.windowsSigned === 'signed' && receipt.signed === true && receipt.signature === 'valid' &&
      receipt.timestamped === true && typeof receipt.assetsDir === 'string' && isAbsolute(receipt.assetsDir) &&
      typeof receipt.sha256 === 'string' && /^[a-f\d]{64}$/i.test(receipt.sha256)
    : receipt.feedStatus === 'done' && typeof receipt.feedRunId === 'string' &&
      /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(receipt.feedRunId);
  if (!valid) return 'invalid receipt for this cut';
  if (id === 'desktop-win-sign') {
    const folder = receipt.assetsDir as string;
    try { if (!statSync(folder).isDirectory()) return 'assets folder does not exist'; }
    catch { return 'assets folder does not exist'; }
    if (typeof receipt.installer !== 'string' || basename(receipt.installer) !== receipt.installer || !receipt.installer.endsWith('.exe')) return 'invalid signed installer name';
    try {
      const file = join(folder, receipt.installer);
      if (!statSync(file).isFile()) return 'signed installer file missing';
      if (createHash('sha256').update(readFileSync(file)).digest('hex') !== (receipt.sha256 as string).toLowerCase()) return 'signed installer hash mismatch';
    } catch { return 'signed installer file missing or unreadable'; }
  }
  return;
}

/** The Windows install part is missing after the step ended (retries included), or was never made. */
export function installPartsMissing(state: RunState): boolean {
  const step = state.steps['install-parts'];
  return !!step && (step.status === 'failed' || step.status === 'skipped' || (step.status === 'done' && !((step.by === 'graph' && step.exit === 0) || isHandMark(step))));
}

/** The same publish by hand for a version that is out: it changes no other step, and works from a checkout that carries the repair. */
export const installPartsAgain = (state: RunState): string => `bun scripts/release-loop/doctor-remedy-publish.ts --package ${join(state.prepDir, 'dist', 'elanous.tgz')} --min-app ${state.version}`
  + ` && eln release graph mark ${state.version} install-parts --by OP --ref published-by-hand`;

/** The first line of a failed step's log that names an error, without secrets. */
export function firstErrorLine(log: string): string | undefined {
  // «Blocked 3 postinstalls. Run `bun pm untrusted`» stands in every good install too; it hid the true cause for 0.4.32.
  const line = log.split(/\r?\n/u).map(l => l.trim()).find(l => REHEARSAL_ERROR_LINE_RE.test(l) && !/^Blocked \d+ postinstalls?\b/u.test(l));
  return line ? redactSecretText(line).slice(0, 300) : undefined;
}

export function desktopReleaseWarning(state: RunState): string | undefined {
  const unconfirmed = (ids: readonly string[]) => ids.find(id => {
    const step = state.steps[id];
    return step && (step.status === 'skipped' || step.status === 'failed' || (step.exit != null && step.exit !== 0));
  });
  // One line per platform: a Mac failure says nothing about Windows, which publishes on its own.
  const mac = unconfirmed([MAC_STEP, MAC_FEED]), windows = unconfirmed(WINDOWS_STEPS);
  const lines = [
    ...(mac ? [`⚠ Mac installer and feed publication unconfirmed · ${mac} · ${state.version}`] : []),
    ...(windows ? [windows === WINDOWS_STEPS[0]
      ? `⚠ Windows signature unconfirmed; installer not published · ${windows} · ${state.version}`
      : `⚠ Windows signed installer and feed publication unconfirmed · ${windows} · ${state.version}`] : []),
    ...(installPartsMissing(state) ? [`⚠ Windows install parts of ${state.version} are missing; the Windows download address remains on the previous version · ${installPartsAgain(state)}; resume desktop-feed-publish`] : []),
  ];
  return lines.length ? lines.join('\n') : undefined;
}

/** A failed step of a platform holds only itself and the steps of that platform after it. */
function heldDesktopSteps(state: RunState): ReadonlySet<string> {
  return new Set([WINDOWS_STEPS, ...(desktopEarly(state.version) ? [[MAC_STEP, MAC_FEED]] : [])].flatMap(chain => {
    const failed = chain.findIndex(id => state.steps[id]?.status === 'failed');
    return failed < 0 ? [] : chain.slice(failed).filter(id => ['failed', 'pending'].includes(state.steps[id]?.status ?? ''));
  }));
}
/** The two public ends write one pointer file. Windows waits for a running Mac end; Mac waits while a signed Windows file is on its way. */
function desktopLaneBusy(state: RunState, id: string): boolean {
  const open = (step: string) => ['pending', 'running'].includes(state.steps[step]?.status ?? '');
  if (id === MAC_FEED) return state.steps['desktop-win-sign']?.status === 'done' && state.steps['install-parts']?.status === 'done' && !installPartsMissing(state) && !heldDesktopSteps(state).has('desktop-feed-publish') && open('desktop-feed-publish');
  return id === 'desktop-feed-publish' && state.steps[MAC_FEED]?.status === 'running';
}

/** The rail ledger (graphs/policies/stage-ledger/rail.yaml) refuses an actorless install — the release graph rails as REL. */
export const RELEASE_RAIL_ACTOR = 'REL';
/** Where the golden commands run: the repo checkout (worktree parent), optional cut worktree override, and instance root (`--config-dir`). */
export interface PlanPaths { repo?: string; instanceRoot?: string; worktree?: string }

/**
 * Many processes fetch the HQ repository, and git refuses the ref update when another one moved origin/main in between
 * («cannot lock ref … is at X but expected Y»). That ended the 0.4.23 docs step, so its notes page never went out; the hard cut step
 * runs the same fetch. Ask again, a few seconds apart; the last failure still stops the step.
 */
export const FETCH_MAIN = '(n=0; until git fetch -q origin main; do n=$((n+1)); [ "$n" -lt 5 ] || exit 1; sleep "${FETCH_RETRY_SEC:-3}"; done)';

/**
 * The step table = QUICKPASS-GOLDEN (seat-state/REL/QUICKPASS-GOLDEN.md · 0.3.35 actual with `<v>`): same ids, same commands,
 * same true deps, same policy. STOP = cut/prepare (build) · publish · npm exit ≠ 0, a security-4 marker, an explicit NO-GO.
 * Every other non-zero exit is a warning + card and the run continues.
 */
export function releaseSteps(version: string, clock: ReleaseClock, files: { notesFile: string; prepDir: string }, opts: PlanOptions & PlanPaths = {}): StepDef[] {
  const cadence = opts.cadence ?? loadReleaseCadencePolicy();
  const paths = opts;
  const v = version;
  const seat = opts.seatState ?? join(homedir(), 'elanous-hq', 'seat-state');
  const uid = opts.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 501);
  const pub = opts.publicRepo ?? 'ElanvitalAI/elanous';
  const repo = paths.repo ?? defaultRepoRoot();
  const W = q(cutWorktree(v, { ...paths, repo }));
  const home = dirname(files.prepDir);
  const N = q(files.notesFile); const NP = q(files.notesFile.replace(/\.md$/, '') + '.public.md');
  const SHA = q(join(home, 'cut.sha'));
  const D = q(files.prepDir);
  // A failed or queued repair, or a failed pre-cut gate, must leave the cut retryable after REL resumes the graph.
  const preCut = `(bun install --frozen-lockfile && bun scripts/release-loop/version-node.ts prepare-graph-cut --version ${q(v)} --json && bun scripts/ci-public-export-import-gate.ts --pre-cut) || (rc=$?; cd ${q(repo)} && git worktree remove --force ${W}; exit "$rc")`;
  const NT = q((opts as { npmTokenFile?: string }).npmTokenFile ?? join(getElanousConfigDir(), 'secrets', 'npm-token'));
  const tree = `cd ${W} && bun bin/elanous.mjs${paths.instanceRoot ? ` --config-dir ${q(paths.instanceRoot)}` : ''}`;
  const preparedTree = `cd ${W} && env ELANOUS_RELEASE_PREPARED_DIR=${D} bun bin/elanous.mjs${paths.instanceRoot ? ` --config-dir ${q(paths.instanceRoot)}` : ''}`;
  const pollLedger = join(seat, 'REL', `poll-${v}.jsonl`);
  const pregateHosts = opts.pregateHosts ?? gatePlacement()({ kind: 'res-pregate', purpose: 'pregate', candidates: [], worldGates: true });
  const preferredPregateHost = opts.pregateHost;
  const pregateHost = preferredPregateHost && pregateHosts.includes(preferredPregateHost)
    ? preferredPregateHost : pregateHosts[0];
  // RELEASE-PLAN-NO-THROW (0.4.10 · 12-10): the advisory pregate's host list is a live world-ledger read — empty for a moment must
  // not throw the whole plan (every tick of the release, and every test on a host whose ledger has no pregate lane). The step stays
  // and fails loudly as advisory (soft-fail card) instead.
  const noPregateHost = !pregateHost;
  const pagesHost = opts.pagesHost ?? RELEASE_TAIL_DEFAULTS.pagesHost;
  const facts = opts.railFacts ?? (opts.railHqHost === undefined || opts.railHosts ? resourceFacts({ fresh: true }) : undefined);
  const registry = facts && hasRetirementInfo(facts)
    ? { ...facts, hosts: facts.hosts.filter(h => h.source === 'ledger' && h.health === 'healthy' && h.registryHealth === 'ready') }
    : undefined;
  const hq = registry?.activeHqHost;
  // RAIL-KNOWS-THIS-COMPUTER: the facts already say which registered host is the headquarters. Its row need not carry the tag `role:hq` too
  // (12-26 to 12-29 it did not: every publication asked for «local», and no install followed).
  const active = registry?.hosts.some(h => h.host === hq && h.hq) ? hq! : null;
  const railHost = (opts.railHqHost === undefined ? active : opts.railHqHost) ?? 'local';
  const peers = new Set(registry ? workerHosts({ facts: registry }) : []);
  const requested = opts.railHosts?.trim().split(/\s+/u) ?? [];
  const railHosts = [...new Set([railHost, ...requested.filter(h => h === 'local' || peers.has(h))])].join(' ');
  // docs: deploy-pages refuses a HEAD that is not on origin/main (the cut commit never is) — build from origin/main itself.
  const DW = q(join(home, 'docs-main'));
  const DR = q(join(home, 'docs-result.json'));
  const opSeat = q(join(dirname(seat), 'seats', 'OP'));
  const held = publicHold(home);
  const s = (d: Omit<StepDef, 'quick' | 'checks' | 'hard' | 'host' | 'maxWaitMin'> & Partial<Pick<StepDef, 'quick' | 'checks' | 'hard' | 'host' | 'maxWaitMin'>>): StepDef =>
    ({ quick: true, checks: [], hard: false, host: 'none', maxWaitMin: 120, ...d,
      ...(held && PUBLIC_COPY_STEPS.has(d.id) ? { label: `${d.id}: public repository and npm held`, held: { by: held.by, reason: held.reason }, cmd: `echo ${q(`${d.id}: nothing sent · the public copy of ${v} is held by ${held.by}: ${held.reason}`)}` } : {}) });
  const at = (anchor: Anchor, offsetMin = 0) => ({ anchor, offsetMin });
  return [
    // repo.git is a bare clone (no bin/): the tree CLI is checked in the cut worktree, the same tree prepare runs.
    s({ id: 'cli-fresh', phase: 'L-0', label: 'repo-tree CLI answers (installed copy hits ENOENT in prepare)', needs: ['cut'], clock: at('rehearsal'), expectMin: 0.5,
      cmd: `cd ${W} && bun bin/elanous.mjs --version` }),
    s({ id: 'notes', phase: 'L-0', label: 'notes: summarize the fixed cut and check the public draft', needs: ['cut'], clock: at('rehearsal'), expectMin: 0.5, hard: true,
      cmd: `${tree} release notes --stage-version ${q(v)} --to "$(cat ${SHA})" --out ${N}` }),
    s({ id: 'roster', phase: 'L-1', label: 'roster count (yellow → known-issue / next version; security-4 stops)', needs: [], clock: at('rehearsal'), expectMin: 0.5,
      cmd: `ELANOUS_TRACK=OP ${opts.cli ?? 'elanous'} release checklist status --version ${v}` }),
    s({ id: 'schedule', phase: 'L-0', label: 'schedule row', needs: [], clock: at('rehearsal'), expectMin: 0.5,
      cmd: `${opts.cli ?? 'elanous'} release schedule show --version ${v}` }),
    s({ id: 'rehearsal-hard', phase: 'L-0', label: 'hard rehearsal on the real path (prebuild→push→gate Pod) — full path only', needs: [], quick: false,
      clock: clock.hardRehearsalAt ? at('hard-rehearsal') : at('publish', -cadence.hardRehearsal.beforePublishMin),
      maxWaitMin: cadence.hardRehearsal.maxWaitMin, host: 'msb1', expectMin: cadence.hardRehearsal.expectMin, cmd: `${opts.cli ?? 'elanous'} release rehearsal tick --apply --json` }),
    s({ id: 'cut', phase: 'L-1', label: `cut: worktree from origin/main · version bump in 3 files · commit`, needs: [], clock: at('cut'), host: 'mshq', hard: true, expectMin: 2,
      checks: [{ id: 'rehearsal-receipt', onMiss: 'advisory', predicate: { kind: 'json-field', path: join(home, 'rehearsal-receipt.json'), field: 'ok', equals: true },
        waive: 'rehearsal missing / partial → advisory input only (CEO 11-25 19:5x: never a stop)' }],
      cmd: `cd ${q(repo)} && ${FETCH_MAIN} && git worktree add --detach ${W} origin/main && cd ${W} && (${preCut}) && ${releaseCutVersionBumpCommand(v, ['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json'])} && git commit -qam ${q(`release: ${v}`)} && mkdir -p ${q(home)} && git rev-parse HEAD > ${SHA} && printf '{"sha":"%s"}\\n' "$(cat ${SHA})" > ${q(join(home, 'cut.json'))}` }),
    s({ id: 'cut-push', phase: 'L-1', label: `push release/${v} (rejected → adopt or keep local SHA)`, needs: ['cut'], expectMin: 0.5,
      cmd: `cd ${W} && git push -q origin HEAD:refs/heads/release/${v}` }),
    s({ id: 'pregate', phase: 'L-2', label: 'light pregate on the cut (advisory side branch)', needs: ['cut-push'], host: pregateHost ?? 'none', expectMin: 20,
      ...(preferredPregateHost && preferredPregateHost !== pregateHost && !noPregateHost ? { pregateFallbackFrom: preferredPregateHost } : {}),
      cmd: noPregateHost ? `echo 'release graph pregate: hosts.pregate has no available hosts (world ledger) — advisory pregate not run' >&2; exit 1` : `cd ${W} && python3 ${W}/seat-state/RES/tools/pregate.py --light --focused test/rules-contract.test.ts --release-ref ${q(`refs/heads/release/${v}`)} --release-repo ${W} --base $(git -C ${W} rev-parse HEAD~1) $(cat ${SHA})` }),
    s({ id: 'prebuild', phase: 'L-2', label: 'gate image prebuild (host pre-warm, advisory side branch)', needs: ['cut'], host: 'msb1', maxWaitMin: 180, expectMin: 10,
      cmd: `cd ${W} && bun scripts/release-loop/version-node.ts gate-image-prebuild --version ${v} --cut $(cat ${SHA}) --json` }),
    // RELEASE-HEAVY-STEPS-REMOTE (0.4.10 · 12-10): the whole prepare runs on the first world-ledger gate host whose mirror holds
    // the cut (scripts/release-loop/prepare-remote.ts · it needs release/<v> pushed) and comes back as the prepared dir; the critpath
    // dry-run after it sees «already prepared». Remote infrastructure exhaustion triggers local recovery and an OP alarm.
    s({ id: 'prepare', phase: 'L-4', label: 'prepare on a ledger gate host (export · PWA · bundle · e2e) → critpath --dry-run (checksum · A158)', needs: ['cut', 'notes', 'cut-push'], host: 'none', hard: true, expectMin: 3,
      cmd: `cd ${W} && bun scripts/release-loop/prepare-remote.ts --version ${v} --cut $(cat ${SHA}) --out ${D} && ${preparedTree} release critpath --version ${v} --cut-commit $(cat ${SHA}) --notes-file ${N} --dry-run` }),
    s({ id: 'rehearsal', phase: 'L-4', label: 'rehearsal: the same dry-run (publish · npm dry-run) — partial is a warning', needs: ['prepare'], host: 'mshq', expectMin: 1,
      cmd: `${preparedTree} release critpath --version ${v} --cut-commit $(cat ${SHA}) --notes-file ${N} --dry-run` }),
    s({ id: 'go', phase: 'L-3', label: 'OP GO bound to cut — only an explicit NO-GO stops; missing proof is a card', needs: ['prepare', 'roster'], clock: at('publish', -cadence.primary.goBeforePublishMin), expectMin: 0, cmd: null,
      checks: [{ id: 'op-go', onMiss: 'strict', predicate: { kind: 'poll-go', ledger: pollLedger, poll: `${v}:L-3`, voters: ['OP'], sha: { path: join(home, 'cut.json'), field: 'sha' } },
        waive: 'approval none / human proof unverified → card; the per-version live config is the OP delegation (0.3.35 06:02)' }] }),
    s({ id: 'notes-public', phase: 'L-4', label: 'public notes (no PR refs)', needs: ['notes'], expectMin: 0.5,
      // 0.4.27 went public under the draft's own title «# Next»: the first line is always the version, whatever the note began with.
      cmd: `awk 'NR == 1 { print "# Elanous ${version}"; if ($0 ~ /^# /) next; print "" } { gsub(/ \\(#[0-9]+\\)/, ""); print }' ${N} > ${NP}` }),
    s({ id: 'publish', phase: 'L-5', label: 'publish: public repo push + GH release + 5 assets', needs: ['prepare', 'go', 'notes-public'], clock: at('publish'), host: 'publish', hard: true, expectMin: 0.5,
      cmd: `${tree} release publish --dir ${D} --notes-file ${NP} --yes` }),
    // CURRENT-RELEASE-ONE-SOURCE (11-28): the board flips the moment publish is really done — its own step, in-process,
    // needing only publish (a failed dev-bump/npm/verify never delays it; 0.3.38 read the closed board for ~1 h).
    s({ id: BOARD_FLIP_STEP, phase: 'L-5', label: 'current board → next version (one record · announce once · before npm/verify/dev-bump)', needs: ['publish'], expectMin: 0,
      cmd: null, inProcess: 'board-flip' }),
    s({ id: 'npm', phase: 'L-6', label: 'npm: present (publish it from the same tgz only when missing)', needs: ['publish'], hard: true, expectMin: 1,
      // NPM-STEP-AUTH (0.3.36 E404): the shell has no npm login — auth via a temp npmrc from the token file (never printed).
      // A missing or empty token file fails fast before npm publish (Terra r1).
      cmd: `npm view elanous@${v} version | grep -qx ${v} || (TOK=$(tr -d '\\n' < ${NT} 2>/dev/null); [ -n "$TOK" ] || { echo "npm: token file missing or empty: "${NT} >&2; exit 1; }; T=$(mktemp -d) && (umask 077; printf '//registry.npmjs.org/:_authToken=%s\\n' "$TOK" > $T/npmrc) && NPM_CONFIG_USERCONFIG=$T/npmrc npm publish ${D}/dist/elanous.tgz --ignore-scripts --access public --loglevel warn; rc=$?; rm -rf "$T"; exit $rc)` }),
    // Installation verification releases the desktop tail independently of the notes PR.
    // A second, explicit verification after docs retains the public-notes check and its receipt.
    // Runs cut before the parallel desktop policy retain their original graph and verification receipt.
    ...(desktopEarly(v) ? [
      s({ id: 'verify', phase: 'L-7', label: 'verify installation (notes page verified after docs)', needs: ['publish'], expectMin: 1,
        cmd: `${tree} release verify --version ${v} --public-repo ${pub} --defer-notes-check` }),
      s({ id: 'verify-notes', phase: 'L-7', label: 'verify public notes after docs deployment', needs: ['verify', 'docs'], expectMin: 1,
        cmd: `${tree} release verify --version ${v} --public-repo ${pub} --docs-result ${DR}` }),
    ] : [
      s({ id: 'verify', phase: 'L-7', label: 'verify installation and notes page', needs: ['publish', 'docs'], expectMin: 1,
        cmd: `${tree} release verify --version ${v} --public-repo ${pub} --docs-result ${DR}` }),
    ]),
    ...(desktopRequiresCliVersion(v) ? [s({ id: 'cli-version', phase: 'L-7', label: 'verify published CLI version for desktop', needs: ['publish'], expectMin: 1,
      cmd: `cd ${W} && bun scripts/release-loop/desktop-cli-version.ts ${q(v)} ${q(pub)}` })] : []),
    ...(gte(v, windows_first_stable) ? desktopSteps(v) : []).map(({ id, needs, minutes, public: isPublic }) => s({
      id, phase: 'L-7', label: id, needs: desktopRequiresCliVersion(v) && (isPublic || (!desktopEarly(v) && id === MAC_STEP))
        ? (desktopEarly(v) ? [...needs, 'cli-version'] : ['cli-version']) : needs, hard: true, expectMin: minutes,
      cmd: `cd ${W} && ${desktopPlan.command} ${q(id)} ${q(v)} ${D} ${SHA}`,
    })),
    // The signed installer and this part both use prepare's dist/elanous.tgz. This advisory is independent of both desktop feeds.
    ...(partReadyEarly(v) ? [s({ id: PART_BUILD, phase: 'L-7', label: 'make the install part, nothing sent', needs: ['desktop-win-sign'], expectMin: 20,
      cmd: `cd ${W} && bun scripts/release-loop/doctor-remedy-publish.ts --package ${D}/dist/elanous.tgz --min-app ${q(v)} --build-only ${D}/install-parts` })] : []),
    ...(desktopEarly(v) ? [s({ id: 'install-parts', phase: 'L-7', label: 'publish signed install part', needs: ['publish', 'desktop-win-sign', ...(partReadyEarly(v) ? [PART_BUILD] : [])], expectMin: partReadyEarly(v) ? 5 : 20,
      cmd: `cd ${W} && bun scripts/release-loop/doctor-remedy-publish.ts --package ${D}/dist/elanous.tgz --min-app ${q(v)}${partReadyEarly(v) ? ` --made ${D}/install-parts` : ''}` })] : []),
    // RELEASE-DOCS-ZERO-CHANGE (0.4.10): nothing in this table ever put the public notes on main, so `docs` deployed origin/main with
    // no page for the version — «gh-pages 에서 바뀌는 파일 0» · rc 0 (0.4.7–0.4.10 never got a notes page). notes-land opens the
    // release-docs/<v> PR with the shipped public notes (idempotent: already on main = done) and waits for main; docs then fails
    // LOUDLY (rc 3) when the source or its registry entry is still missing, instead of a silent rc 0.
    s({ id: 'notes-land', phase: 'L-7', label: 'public notes → main (release-docs/<v> PR · wait for main)', needs: ['publish', 'notes-public'], host: 'notes-pr-wait', expectMin: 20, maxWaitMin: 90,
      cmd: `cd ${q(repo)} && bun ${W}/scripts/release-loop/notes-land.ts --version ${v} --notes ${NP} --repo ${q(repo)} --wait-min 60` }),
    s({ id: 'docs', phase: 'L-7', label: 'docs pages (fails loudly without the notes source on main)', needs: ['publish', 'notes-land'], expectMin: 15,
      cmd: `cd ${q(repo)} && ${FETCH_MAIN} && rm -rf ${DW} && git worktree prune && git worktree add -f --detach ${DW} origin/main && cd ${DW} && bun install --frozen-lockfile >/dev/null && bun website/scripts/deploy-pages.ts${pagesHost === 'local' ? '' : ` --remote ${q(pagesHost)}`} --yes; rc=$?; has_src=false; [ -f ${DW}/release/public/docs/releases/${v}.md ] && has_src=true; has_page=false; grep -Fq ${q(`"releases/${v}"`)} ${DW}/website/pages.json 2>/dev/null && has_page=true; mkdir -p ${q(home)} && printf '{"version":%s,"pagesHost":%s,"rc":%d,"notesSourcePresent":%s,"pagesRegistered":%s}\\n' ${q(JSON.stringify(v))} ${q(JSON.stringify(pagesHost))} "$rc" "$has_src" "$has_page" > ${DR}; cd ${q(repo)} && git worktree remove --force ${DW}; if [ "$rc" = 0 ] && { [ "$has_src" != true ] || [ "$has_page" != true ]; }; then echo ${q(`docs: release/public/docs/releases/${v}.md or its website/pages.json entry is not on origin/main — the deploy published no ${v} notes page (RELEASE-DOCS-ZERO-CHANGE)`)} >&2; rc=3; fi; exit $rc` }),
    s({ id: 'rail', phase: 'L-8', label: 'rail active HQ and configured hosts', needs: ['publish'], host: railHost, hard: true, expectMin: 2.5,
      cmd: `${opts.cli ?? 'eln'} loop trigger emit rail.now --data actor=${RELEASE_RAIL_ACTOR} caller=release-graph-exec ${q(`why=release-graph-exec: L-8 after publishing ${v}`)} ${q(`hosts=${railHosts}`)} --json` }),
    // Mac HQ = launchd agent · Linux cloud HQ (gcp1) = systemd user unit — one command, the host decides.
    s({ id: 'els-restart', phase: 'L-8', label: 'els server restart (launchd on Darwin · systemd --user on Linux)', needs: ['rail'], expectMin: 0.5,
      cmd: `case "$(uname -s)" in Darwin) launchctl kickstart -k gui/${uid}/dev.elanous.els ;; Linux) systemctl --user restart dev.elanous.els.service ;; *) echo "els-restart: unsupported OS $(uname -s)" >&2; exit 1 ;; esac` }),
    // update-all runs as OP (src/els/update-all.ts operator-seat-required): the release shell is REL — the seat folder wins
    // the identity (src/seat/seat-identity.ts cwd:seats), ELANOUS_TRACK=OP covers a host without seats/OP.
    s({ id: 'update-all', phase: 'L-8', label: 'els update-all as OP (after the server restart — a stale server breaks the migration)', needs: ['els-restart'], expectMin: 15,
      cmd: `(cd ${opSeat} 2>/dev/null || cd "$HOME") && ELANOUS_TRACK=OP els update-all` }),
    // CUT-NEXT-BOARD (대표 11-30 06:3x «dev-bump 가 발행 뒤인 것은 컨셉이 맞지 않다»): main moves to the next -dev.0 right after the
    // cut is pushed — the release branch is already its own (cut.sha), publish ships the prepared cut, never main's dev string;
    // a failed publish leaves main on the next version.
    s({ id: 'dev-bump', phase: 'L-1', label: 'main → next -dev.0 right after the cut push (not after publish)', needs: ['cut-push'], expectMin: 15, hard: true,
      cmd: `cd ${W} && bun scripts/release-loop/version-node.ts dev-bump --version ${v} --cut $(cat ${SHA}) --json` }),
    s({ id: 'traffic-restore', phase: 'L-8', label: 'traffic back to the pre-cut value (also after a stop)', needs: ['publish'], always: true, expectMin: 0.5,
      // traffic-knob.sh has no «restore» key (rc 2 always) — the traffic-prep receipt is the one restore door. Before a cut
      // worktree exists (a stop at cut) the installed CLI takes the same door.
      cmd: `if [ -d ${W} ]; then cd ${W} && bun scripts/release-loop/traffic-node.ts traffic-prep --version ${v} --restore; else ${opts.cli ?? 'elanous'} release traffic-prep --version ${v} --restore; fi` }),
    s({ id: 'telemetry', phase: 'L-9', label: 'published-build check before demo — full path only', needs: ['verify', 'update-all'], quick: false,
      clock: clock.demoAt ? at('demo', -cadence.primary.demoCheckBeforeDemoMin) : undefined, expectMin: 1,
      cmd: `npm view elanous@${v} version dist.integrity --json && gh release view v${v} --repo ${pub} --json tagName,isDraft,assets` }),
  ];
}

export function stepsFor(state: Pick<RunState, 'version' | 'clock' | 'notesFile' | 'prepDir' | 'quick'>, opts?: PlanOptions): StepDef[] {
  if ((state as Partial<RunState>).kind === 'rehearsal') return rehearsalSteps(state.version, state.clock, { notesFile: state.notesFile, prepDir: state.prepDir }, opts);
  let all = releaseSteps(state.version, state.clock, { notesFile: state.notesFile, prepDir: state.prepDir }, opts);
  // A healed run cannot publish while the Mac signing/notarization build is
  // open or held. Ordinary releases retain their platform-independent policy.
  if ((state as Partial<RunState>).healedSigningGate && desktopEarly(state.version)) {
    all = all.map(s => s.id === 'publish' ? { ...s, needs: [...s.needs, MAC_STEP] } : s);
  }
  const steps = state.quick ? all.filter(s => s.quick) : all;
  if (gte(state.version, windows_first_stable)) lintDesktopSteps(steps, state.version);
  return steps;
}

/** The rehearsal = this subset of the release DAG, nothing after the dry-runs (no release push · publish · tag · rail · update-all). */
export const REHEARSAL_STEP_IDS = ['cli-fresh', 'notes', 'roster', 'schedule', 'cut', 'cut-push', 'pregate', 'prebuild', 'prepare', 'rehearsal', 'notes-public'];
/** Rehearsal only: the release itself runs this check inside desktop-build. */
export const MAC_SIGN_CHECK_STEP = 'mac-sign-check';

/**
 * Rehearsal steps: the same commands as the release, run against a rehearsal cut — its own worktree, its own instance root
 * (`--config-dir <release home>/rehearsal/instance`, so the live critpath-prepared dir is untouched) and a throwaway
 * `rehearsal/<v>-<sha12>` ref for pregate (never release/<v>). The rehearsal itself walks to the end. A product step that
 * fails is named on the receipt and holds the real cut; a fault of the rehearsal mechanism is a warning and does not hold.
 */
export function rehearsalSteps(version: string, clock: ReleaseClock, files: { notesFile: string; prepDir: string }, opts: PlanOptions & PlanPaths = {}): StepDef[] {
  const paths = opts;
  const repo = paths.repo ?? defaultRepoRoot();
  const W = join(repo, '.claude', 'wt', `release-${version}-rehearsal`);
  const home = dirname(files.prepDir);
  const all = releaseSteps(version, clock, files, { ...opts, repo, instanceRoot: join(home, 'instance'), worktree: W } as PlanOptions);
  const SHA = q(join(home, 'cut.sha'));
  // The notes read the live universe (previous release and brains' sign-in/usage facts) via ELANOUS_RELEASE_LIVE_READ_ROOT,
  // while --config-dir stays on the rehearsal instance so graph runs, brain observations, and cards write only to the rehearsal home.
  const liveRoot = paths.instanceRoot ?? effectiveInstanceRoot();
  const withDesktopDryRun = gte(version, windows_first_stable);
  const desktopIds = withDesktopDryRun
    ? new Set([
        ...desktopSteps(version).map(d => d.id),
        ...(partReadyEarly(version) ? [PART_BUILD] : []),
        ...(desktopEarly(version) ? ['install-parts'] : []),
      ])
    : new Set<string>();
  const rehearsalIds = new Set([...REHEARSAL_STEP_IDS, ...desktopIds]);
  const remapDryRunNeeds = (needs: readonly string[]): string[] => {
    const mapped = needs.map(n => (n === 'publish' || n === 'cli-version' || n === 'verify' || n === 'docs') ? 'rehearsal' : n);
    return [...new Set(mapped)];
  };
  const steps = all.filter(s => rehearsalIds.has(s.id)).map(s => {
    const r: StepDef = {
      ...s,
      hard: false,
      always: false,
      clock: { anchor: 'rehearsal', offsetMin: 0 },
      checks: [],
      ...(desktopIds.has(s.id) ? { needs: remapDryRunNeeds(s.needs) } : {}),
    };
    if (s.id === 'notes') r.cmd = `export ELANOUS_RELEASE_LIVE_READ_ROOT=${q(liveRoot)} && ${s.cmd}`;
    if (s.id === 'cut') r.cmd = `(git -C ${q(repo)} worktree remove --force ${q(W)} 2>/dev/null; true) && ${s.cmd}`;
    if (s.id === 'cut-push') {
      const legacy = q(`refs/heads/rehearsal/${version}-`);
      // A failed cut must not publish an empty suffix. Clean up only the exact malformed ref.
      r.cmd = `cd ${q(W)} && test "$(cat ${SHA})" = "$(git rev-parse HEAD)" && git push -q origin HEAD:refs/heads/rehearsal/${version}-$(cut -c1-12 ${SHA}) && legacy=$(git ls-remote --heads origin ${legacy}) && { test -z "$legacy" || git push -q origin --delete ${legacy}; }`;
    }
    if (s.id === 'pregate') r.cmd = s.cmd!.replace(q(`refs/heads/release/${version}`), `refs/heads/rehearsal/${version}-$(cut -c1-12 ${SHA})`);
    if (desktopIds.has(s.id) && r.cmd) {
      const extra = s.id === 'install-parts' && !r.cmd.includes('--no-github') ? ' --no-github' : '';
      r.cmd = `export ELANOUS_RELEASE_DRY_RUN=1 && ${r.cmd}${extra}`;
    }
    return r;
  });
  // The release signs the Mac app from the session of the graph tick, which no hand run of the check can stand in for.
  const cut = steps.find(s => s.id === 'cut')!;
  steps.push({ ...cut, id: MAC_SIGN_CHECK_STEP, phase: 'L-7', label: 'the release session can sign the Mac app (test signature only)', needs: ['cut'], expectMin: 0.5,
    cmd: `cd ${q(W)} && bun scripts/release-loop/desktop-mac-sign-check.ts` });
  if (withDesktopDryRun) {
    steps.push({
      ...cut,
      id: REHEARSAL_RESUME_STEP,
      phase: 'L-8',
      label: 'resume a release that stopped in the middle (isolated)',
      needs: ['rehearsal'],
      expectMin: 0.5,
      cmd: null,
      inProcess: 'rehearsal-resume',
    });
  }
  return steps;
}

export function rehearsalKey(version: string): string { return `${version}-rehearsal`; }
/** The receipt the release cut reads. Default is the live release home; a run passes its own state root so a sim stays inside it. */
export function rehearsalReceiptPath(version: string, stateRoot?: string): string {
  return stateRoot ? join(stateRoot, 'release', version, 'rehearsal-receipt.json') : join(releaseHome(version), 'rehearsal-receipt.json');
}
/** One line, `signed-waiver <seat> <reason>`, releases a product hold on the real cut. */
export function rehearsalWaiverPath(version: string, stateRoot?: string): string {
  return stateRoot ? join(stateRoot, 'release', version, 'rehearsal-waiver.txt') : join(releaseHome(version), 'rehearsal-waiver.txt');
}

/** Bytes of a rehearsal step log the fault split reads. A transport line there is the rehearsal's own fault. */
export const REHEARSAL_FAULT_TAIL_BYTES = 8192;

export interface RehearsalReceiptStep {
  step: string;
  status: StepStatus;
  exit: number | null;
  warnings: string[];
  /** `product` = the step found a real defect (holds the cut). `rehearsal` = the rehearsal mechanism failed (warns). */
  fault: 'product' | 'rehearsal' | null;
  measurement?: 'not measured';
}

/**
 * Split one rehearsal step. An explicit failed report with zero stages, or a transport failure (the step-heal network
 * class), is a fault of the rehearsal itself. Other failures hold the cut; missing stage evidence is not zero stages.
 * A step that succeeded with exit 0 after step-heal retries (which leave retry warnings) is not a failure.
 * The public export leak check runs inside `cut`, so a leak is that step's product failure.
 */
export function rehearsalReceiptRow(step: string, state: Pick<StepState, 'status' | 'exit' | 'warnings'>, logTail = ''): RehearsalReceiptStep {
  const warnings = state.warnings ?? [];
  const exit = state.exit ?? null;
  const failed = state.status === 'failed' || (exit !== null && exit !== 0);
  // A terminal failed report must explicitly measure zero stages. A later report
  // supersedes an earlier one; missing, malformed or unknown evidence is not zero.
  let refusedBeforeMeasurement = false;
  for (const line of logTail.split('\n')) {
    try {
      const report: unknown = JSON.parse(line);
      if (report && typeof report === 'object' && !Array.isArray(report)) {
        const row = report as { status?: unknown; stages?: unknown };
        if ('status' in row) {
          refusedBeforeMeasurement = typeof row.status === 'string'
            && ['RED', 'ERROR', 'FAIL', 'FAILED', 'FAILURE', 'REFUSED', 'REJECTED', 'BLOCKED', 'RECEIPT_SYNC_RED'].includes(row.status.toUpperCase())
            && Array.isArray(row.stages) && row.stages.length === 0;
        }
      }
    } catch { /* ordinary log line */ }
  }
  const hostListUnavailable = step === 'pregate' && exit === 2 && /^PREGATE_HOSTS_UNAVAILABLE: check world facts hosts\.pregate-placement\s*$/mu.test(logTail);
  const rehearsal = failed && exit !== 0 && (hostListUnavailable || refusedBeforeMeasurement || isNetworkFailure(logTail, loadStepHealPolicy()));
  return { step, status: state.status, exit, warnings, fault: !failed ? null : rehearsal ? 'rehearsal' : 'product',
    ...(hostListUnavailable && failed ? { measurement: 'not measured' as const } : {}) };
}

/** A signed waiver is one line: `signed-waiver <seat> <reason>`. Anything else does not release the cut. */
export function rehearsalWaiverSigned(text: string | null | undefined): boolean {
  return /^signed-waiver\s+\S+\s+\S.*$/u.test((text ?? '').trim());
}

/**
 * What the real cut does with a rehearsal receipt. A product failure holds the cut and names the step. A fault of the
 * rehearsal mechanism warns and does not hold. A missing or unreadable receipt is that same warning (the rehearsal
 * never ran). A signed waiver releases a product hold.
 */
export function rehearsalCutVerdict(receipt: unknown, waiver: string | null | undefined): { hold: boolean; step: string | null; warning: string | null } {
  // Missing or unreadable: the cut's own advisory check already records it. Not a product hold.
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return { hold: false, step: null, warning: null };
  const row = receipt as { productFailures?: unknown; rehearsalFaults?: unknown; ok?: unknown };
  const products = Array.isArray(row.productFailures) ? row.productFailures.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];
  const faults = Array.isArray(row.rehearsalFaults) ? row.rehearsalFaults.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];
  if (products.length > 0) {
    if (rehearsalWaiverSigned(waiver)) return { hold: false, step: products[0]!, warning: `rehearsal product failure ${products.join(', ')} released by signed waiver` };
    return { hold: true, step: products[0]!, warning: null };
  }
  if (faults.length > 0) {
    return { hold: false, step: null, warning: `rehearsal fault (${faults.join(', ')}) — warning, cut not held` };
  }
  // An older receipt says only ok:false. The cut's own advisory check already records that; do not add a second warning.
  if (row.ok === false && !Array.isArray(row.productFailures)) return { hold: false, step: null, warning: null };
  return { hold: false, step: null, warning: null };
}

/** Create the rehearsal run for <v> (stored under <v>-rehearsal), fired at clock.rehearsalAt. Idempotent. */
export function createRehearsal(stateRoot: string, input: { version: string; clock: ReleaseClock }, now: Date, opts?: PlanOptions): RunState {
  if (!/^\d+\.\d+\.\d+$/.test(input.version)) throw new Error(`release graph: version must be x.y.z: ${input.version}`);
  const key = rehearsalKey(input.version);
  const existing = loadRun(stateRoot, key);
  if (existing) return existing;
  const home = join(releaseHome(input.version), 'rehearsal');
  const state: RunState = {
    version: input.version, quick: true, clock: input.clock, kind: 'rehearsal',
    notesFile: join(home, `notes-${input.version}-final.md`), prepDir: join(home, 'critpath-prepared'),
    createdAt: now.toISOString(), lastProgressAt: now.toISOString(), hardStop: null, steps: {},
  };
  for (const s of stepsFor(state, opts)) state.steps[s.id] = { status: 'pending' };
  saveRun(stateRoot, state);
  ledger(stateRoot, key, { kind: 'created', rehearsal: true, clock: input.clock }, now);
  return state;
}

/** Topological order check + critical path (longest expected chain) — refuses a cycle or an unknown `needs`. */
export function criticalPath(steps: StepDef[]): { path: string[]; minutes: number; serialMinutes: number } {
  const byId = new Map(steps.map(s => [s.id, s]));
  for (const s of steps) for (const n of s.needs) if (!byId.has(n)) throw new Error(`step ${s.id} needs unknown step ${n}`);
  const memo = new Map<string, { m: number; path: string[] }>();
  const visiting = new Set<string>();
  const longest = (id: string): { m: number; path: string[] } => {
    const hit = memo.get(id); if (hit) return hit;
    if (visiting.has(id)) throw new Error(`release graph cycle at ${id}`);
    visiting.add(id);
    const s = byId.get(id)!;
    let best = { m: 0, path: [] as string[] };
    for (const n of s.needs) { const r = longest(n); if (r.m > best.m || (r.m === best.m && !best.path.length)) best = r; }
    visiting.delete(id);
    const out = { m: best.m + s.expectMin, path: [...best.path, id] };
    memo.set(id, out); return out;
  };
  let top = { m: 0, path: [] as string[] };
  for (const s of steps) { const r = longest(s.id); if (r.m > top.m) top = r; }
  return { path: top.path, minutes: top.m, serialMinutes: steps.reduce((a, s) => a + s.expectMin, 0) };
}

function anchorAt(clock: ReleaseClock, a: Anchor): string | undefined {
  if (a === 'rehearsal') return clock.rehearsalAt;
  if (a === 'hard-rehearsal') {
    if (clock.hardRehearsalAt) return clock.hardRehearsalAt;
    const pubMs = Date.parse(clock.publishAt);
    return Number.isFinite(pubMs)
      ? new Date(pubMs - loadReleaseCadencePolicy().hardRehearsal.beforePublishMin * 60_000).toISOString() // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
      : undefined;
  }
  return a === 'cut' ? clock.cutAt : a === 'publish' ? clock.publishAt : clock.demoAt;
}
export function earliestStart(step: StepDef, clock: ReleaseClock): number | null {
  if (!step.clock) return null;
  const base = anchorAt(clock, step.clock.anchor);
  return base ? Date.parse(base) + step.clock.offsetMin * 60_000 : null;
}

// ───────────────────────────── deps ─────────────────────────────

export interface Detected { at: string; evidence: string; missingDesktopAssets?: string[] }

/**
 * RELEASE-CUT-TRIGGER-OWNER ③ — a cut already in place for this version (a hand cut: the worktree ⊕ cut.sha). `adopt` = the
 * worktree HEAD is cut.sha → the graph's cut step is «already cut» (no second worktree add · the 11-30 0.3.40 exit 128);
 * `busy` = half a cut (worktree without cut.sha · cut.sha without worktree · HEAD ≠ cut.sha) → the graph waits, one card.
 */
export type HandCut = { kind: 'adopt'; sha: string; worktree: string; ref: string } | { kind: 'busy' | 'reject'; worktree: string; reason: string };

export interface ExecDeps {
  now(): Date;
  stateRoot: string;
  mode(version: string, state?: RunState): Mode;
  graphConfigPath?: string;
  ledgerRoot?: string;
  probes: ConditionProbes;
  /** Did REL (or anyone) already do this step? Steward shadow `actual` + direct read-only probes. */
  detect(version: string, step: StepDef, state: RunState): Promise<Detected | null>;
  /** Start a step's command detached; must return a pid. Live only. */
  start(step: StepDef, cmd: string, logPath: string, rcPath: string, security4Path: string): number;
  alive(pid: number): boolean;
  /** Mail: returns an id. Cards go to OP; stall/NO-GO also wake REL. */
  post(to: string, kind: string, body: string): string;
  /** Confirmed operational incident delivery; a refusal is retried on the next tick. */
  incident?(key: string, body: string): Promise<boolean>;
  planOptions?: PlanOptions & PlanPaths;
  /** Legacy simulation option. The notes command reads the fixed cut directly. */
  readNextNotes?(): string | null;
  desktopAtCut?(cut: string, dir: string): Promise<import('../land-graph/desktop-scenario-suite.js').GateTable>;
  /** CURRENT-RELEASE-ONE-SOURCE: flip the current board after the real publish of `published` (throws = retry next tick).
   *  Absent = no writer wired (sims): the step records «unwired» and is done. */
  rolloverAtCut?(version: string): string[];
  /** RELEASE-CUT-TRIGGER-OWNER ③: a cut already in place for `version` (null = none → the cut step runs). Absent = no probe. */
  handCut?(version: string, state: RunState): HandCut | null;
  /** CUT-TAKES-THE-MEASURED-COMMIT: the commit a real cut starts from. Absent = the tip of main (simulations). */
  cutCommit?(now: Date, version: string): import('./cut-commit.js').CutCommit;
  flipBoard?(published: string, input: { by: string; cause: string; now: Date }): BoardFlipResult;
  /** RELEASE-ROSTER-NEXT-AUTO: cell ids on `version`'s board — after the flip activates the pre-written rank, rank ids not on
   *  the board are reported (log ⊕ step warning). Absent / throws = no off-board report (the rank still applies). */
  boardCells?(version: string): readonly string[];
  /** RELEASE-PRESIGNED-AUTO: at `go`, a CEO pre-signed card whose conditions hold on this cut stands in for the missing OP GO
   *  vote (normal profile = auto cards only · quick-surgery = auto or surgery). `record` = live (writes the single use). */
  preAuthGo?(version: string, profile: Profile, opts: { record: boolean }): Promise<{ ok: true; id: string; mode: string; line: string } | { ok: false; reason: string }>;
  /** DECISION-FENCE-AT-CUT: memory-barrier check before `cut` starts; when any required seat has not confirmed the
   *  current decision epoch, emits 1 warning card per epoch and holds `cut` pending until all seats confirm. */
  checkDecisionFence?(version: string, state: RunState): CutFenceVerdict | null;
  /** RELEASE-STEP-HEAL: the decision ladder (absent = graphs/release/step-heal.yaml). */
  healPolicy?: StepHealPolicy;
  /** RELEASE-STEP-HEAL: does the network answer now? (absent = no probe · the retry waits wait_min only) */
  networkUp?(): boolean;
}

/** The per-version release home the hand quick pass uses (<instance root>/release/<v> — same root as `release critpath`). */
export function releaseHome(version: string): string { return join(effectiveInstanceRoot(), 'release', version); }

export function runDir(stateRoot: string, version: string): string { return join(stateRoot, 'release-graph', version); }

/** The cut worktree of `version` — the same path the cut step's command creates (releaseSteps `W`). */
export function cutWorktree(version: string, opts: PlanOptions & PlanPaths = {}): string {
  return opts.worktree ?? join(opts.repo ?? defaultRepoRoot(), '.claude', 'wt', `release-${version}`);
}

/**
 * RELEASE-CUT-TRIGGER-OWNER ③ default probe: `<release home>/cut.sha` ⊕ the cut worktree. Both, with the worktree HEAD = cut.sha
 * → adopt; neither → null (the cut step runs); anything in between → busy (never a second `git worktree add` over it).
 */
export function defaultHandCut(opts: { repo?: string; worktree?: (version: string) => string; head?: (worktree: string) => string | null; verify?: (worktree: string, sha: string) => string | null } = {}) {
  const head = opts.head ?? ((wt: string) => {
    const r = spawnSync('git', ['-C', wt, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10_000 });
    return r.status === 0 ? String(r.stdout).trim() || null : null;
  });
  const verify = opts.verify ?? ((wt: string, sha: string): string | null => {
    const git = (args: string[]) => {
      const r = spawnSync('git', ['-C', wt, ...args], { encoding: 'utf8', timeout: 10_000, maxBuffer: 10 * 1024 * 1024 });
      if (r.status !== 0 || r.error) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? r.stderr}`);
      return r.stdout;
    };
    try {
      const diff = git(['diff', '--no-ext-diff', '--no-color', `${sha}^`, sha, '--', 'package.json']);
      const before = JSON.parse(git(['show', `${sha}^:package.json`]));
      const after = JSON.parse(git(['show', `${sha}:package.json`]));
      for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'resolutions']) {
        const canonical = (value: unknown): string => JSON.stringify(value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value ?? null);
        if (canonical(before[key]) !== canonical(after[key])) return `package.json ${key} changed in release commit:\n${diff}`;
      }
      return null;
    } catch (e) { return `cannot verify release commit package.json diff: ${String(e)}`; }
  });
  return (version: string, state: RunState): HandCut | null => {
    const wt = opts.worktree ? opts.worktree(version) : cutWorktree(version, opts.repo ? { repo: opts.repo } : {});
    let sha = '';
    try { sha = readFileSync(join(dirname(state.prepDir), 'cut.sha'), 'utf8').trim().toLowerCase(); } catch { sha = ''; }
    const hasWt = existsSync(wt);
    if (!sha && !hasWt) return null;
    if (!hasWt) return { kind: 'busy', worktree: wt, reason: `cut.sha ${sha.slice(0, 12)} without the cut worktree` };
    if (!sha) return { kind: 'busy', worktree: wt, reason: 'the cut worktree exists without cut.sha (a hand cut in progress?)' };
    const h = (head(wt) ?? '').toLowerCase();
    if (h !== sha) return { kind: 'busy', worktree: wt, reason: `worktree HEAD ${h.slice(0, 12) || 'unreadable'} ≠ cut.sha ${sha.slice(0, 12)}` };
    const reason = verify(wt, sha);
    if (reason) return { kind: 'reject', worktree: wt, reason };
    return { kind: 'adopt', sha, worktree: wt, ref: `cut.sha ${sha.slice(0, 12)} · worktree ${wt}` };
  };
}

export function loadRun(stateRoot: string, version: string): RunState | null {
  const p = join(runDir(stateRoot, version), 'state.json');
  if (!existsSync(p)) return null;
  const state = JSON.parse(readFileSync(p, 'utf8')) as RunState;
  // Older active runs need the new check to be visible to slot admission before their next tick.
  if (!state.done && state.kind !== 'rehearsal' && desktopRequiresCliVersion(state.version)) state.steps['cli-version'] ??= { status: 'pending' };
  return state;
}

export function saveRun(stateRoot: string, state: RunState): void {
  const dir = runDir(stateRoot, state.kind === 'rehearsal' ? rehearsalKey(state.version) : state.version);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `state.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(tmp, join(dir, 'state.json'));
}

export function ledger(stateRoot: string, version: string, row: Omit<LedgerRow, 'at'> & { at?: string }, now: Date): void {
  const dir = runDir(stateRoot, version);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify({ at: now.toISOString(), ...row })}\n`);
}

export function readLedger(stateRoot: string, version: string): LedgerRow[] {
  const p = join(runDir(stateRoot, version), 'ledger.jsonl');
  const rows = existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LedgerRow) : [];
  // state.json is atomically published before the journal append. A crash in that
  // gap must not erase the creation event. Project it from the durable state on
  // reads, without appending a duplicate when concurrent creators recover.
  const state = /^\d+\.\d+\.\d+$/.test(version) ? loadRun(stateRoot, version) : null;
  return projectCreatedEvent(rows, state);
}

/** Shared projection for all in-process readers; the raw journal remains append-only. */
export function projectCreatedEvent(rows: LedgerRow[], state: RunState | null): LedgerRow[] {
  if (state && typeof state.createdAt === 'string' && !rows.some(row => row.kind === 'created')) {
    return [{ at: state.createdAt, kind: 'created', quick: state.quick, clock: state.clock, profile: state.profile }, ...rows];
  }
  return rows;
}

/** The cut or publish step that runs now, or null. Only the newest release counts: an old run that died mid-step holds nothing. */
export function releaseStepRunning(stateRoot: string): string | null {
  const newest = listRuns(stateRoot).filter(v => !v.endsWith('-rehearsal')).sort((a, b) => Bun.semver.order(a, b)).at(-1);
  const run = newest ? loadRun(stateRoot, newest) : null;
  const step = run && !run.done ? ['cut', 'publish'].find(id => run.steps[id]?.status === 'running') : undefined;
  return step ? `${newest} ${step}` : null;
}

export function listRuns(stateRoot: string): string[] {
  const dir = join(stateRoot, 'release-graph');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(v => /^\d+\.\d+\.\d+(-rehearsal)?$/.test(v) && existsSync(join(dir, v, 'state.json'))).sort();
}

export function hasWouldRunSteps(state: RunState): boolean {
  return Object.values(state.steps).some(st => st.status === 'would-run');
}

/** Earliest observed eligibility of an external step that can take a slot now. */
export function releaseRunnableSince(state: RunState, nowMs: number, opts?: PlanOptions): number | null {
  const created = Date.parse(state.createdAt);
  let since = Infinity;
  const steps = stepsFor(state, opts), byId = new Map(steps.map(s => [s.id, s]));
  for (const step of steps) {
    const st = state.steps[step.id];
    if (!st || (st.status !== 'pending' && st.status !== 'would-run') || step.inProcess) continue;
    if (!stepAncestorsSatisfied(state, byId, step, 'live', nowMs)) continue;
    const needs = step.needs.map(n => state.steps[n]);
    const earliest = earliestStart(step, state.clock);
    if (earliest !== null && nowMs < earliest) continue;
    const times = [created, earliest ?? created, ...needs.map(ns => Date.parse(ns?.endedAt ?? ''))].filter(Number.isFinite);
    since = Math.min(since, times.length ? Math.max(...times) : nowMs);
  }
  return Number.isFinite(since) ? since : null;
}

/** COREFIX-51885: a step that the live tick can still start, now or at its clock time. A run whose open steps all stand behind a failed one has none. */
export function releaseHasWork(state: RunState, nowMs: number, opts?: PlanOptions): boolean {
  const steps = stepsFor(state, opts), byId = new Map(steps.map(s => [s.id, s]));
  return steps.some(step => ['pending', 'would-run'].includes(state.steps[step.id]?.status ?? '')
    && stepAncestorsSatisfied(state, byId, step, 'live', nowMs));
}

/**
 * STAGE-SLOTS-BY-PRESSURE (`release` stage): partition active release runs against the guardian's `release` slot cap.
 * Finished/hard-stopped runs and idle runs with no runnable step always tick without consuming a slot. In-flight trains
 * (any step `running`, or `cut` done with a step that can still start) keep their slots; runnable pending trains are admitted up to `cap` (oldest
 * createdAt first), and the rest wait.
 */
export function partitionReleaseRuns(
  runs: ReadonlyArray<{ version: string; state: RunState }>,
  cap: number | null,
  nowMs = Date.now(),
  opts?: PlanOptions,
): { alwaysTick: string[]; admitted: string[]; waiting: string[] } {
  const alwaysTick: string[] = [];
  const inFlight: Array<{ version: string; createdAt: string }> = [];
  const pending: Array<{ version: string; createdAt: string }> = [];
  for (const { version, state } of runs) {
    if ((state.done && !hasWouldRunSteps(state)) || state.hardStop) { alwaysTick.push(version); continue; }
    const active = Object.values(state.steps).some((st) => st.status === 'running')
      || (state.steps.cut?.status === 'done' && releaseHasWork(state, nowMs, opts));
    if (active) { inFlight.push({ version, createdAt: state.createdAt }); continue; }
    if (releaseRunnableSince(state, nowMs, opts) !== null) pending.push({ version, createdAt: state.createdAt });
    else alwaysTick.push(version);
  }
  const byAge = (a: { version: string; createdAt: string }, b: { version: string; createdAt: string }) =>
    a.createdAt.localeCompare(b.createdAt) || a.version.localeCompare(b.version);
  inFlight.sort(byAge);
  pending.sort(byAge);
  if (cap === null || !Number.isFinite(cap)) {
    return { alwaysTick, admitted: [...inFlight, ...pending].map((r) => r.version), waiting: [] };
  }
  const slots = Math.max(0, Math.floor(cap));
  const room = Math.max(0, slots - inFlight.length);
  return {
    alwaysTick,
    admitted: [...inFlight.map((r) => r.version), ...pending.slice(0, room).map((r) => r.version)],
    waiting: pending.slice(room).map((r) => r.version),
  };
}

export function createRun(stateRoot: string, input: { version: string; quick: boolean; clock: ReleaseClock; notesFile?: string; prepDir?: string; profile?: Profile; by?: string }, now: Date, opts?: PlanOptions): RunState {
  if (!/^\d+\.\d+\.\d+$/.test(input.version)) throw new Error(`release graph: version must be x.y.z: ${input.version}`);
  for (const k of ['rehearsalAt', 'cutAt', 'publishAt'] as const) {
    const val = input.clock?.[k];
    if (typeof val !== 'string' || Number.isNaN(Date.parse(val))) throw new Error(`release graph: ${k} must be an ISO time: ${val}`);
  }
  if (input.clock.hardRehearsalAt !== undefined && Number.isNaN(Date.parse(input.clock.hardRehearsalAt))) {
    throw new Error(`release graph: hardRehearsalAt must be an ISO time: ${input.clock.hardRehearsalAt}`);
  }
  if (input.clock.demoAt !== undefined && Number.isNaN(Date.parse(input.clock.demoAt))) throw new Error(`release graph: demoAt must be an ISO time: ${input.clock.demoAt}`);
  if (Date.parse(input.clock.rehearsalAt) >= Date.parse(input.clock.cutAt) || Date.parse(input.clock.cutAt) >= Date.parse(input.clock.publishAt)) {
    throw new Error('release graph: expected rehearsalAt < cutAt < publishAt');
  }
  if (
    input.clock.hardRehearsalAt !== undefined
    && (Date.parse(input.clock.hardRehearsalAt) < Date.parse(input.clock.rehearsalAt)
      || Date.parse(input.clock.hardRehearsalAt) >= Date.parse(input.clock.cutAt))
  ) {
    throw new Error('release graph: expected rehearsalAt <= hardRehearsalAt < cutAt');
  }
  const existing = loadRun(stateRoot, input.version);
  if (existing) return existing;
  const home = releaseHome(input.version);
  const state: RunState = {
    version: input.version, quick: input.quick, clock: input.clock,
    notesFile: input.notesFile ?? join(home, `notes-${input.version}-final.md`), prepDir: input.prepDir ?? join(home, 'critpath-prepared'),
    createdAt: now.toISOString(), lastProgressAt: now.toISOString(), hardStop: null, steps: {}, profile: input.profile ?? 'quick-surgery',
    ...(input.by ? { createdBy: input.by } : {}),
  };
  const steps = stepsFor(state, opts);
  for (const s of steps) state.steps[s.id] = { status: 'pending' };
  criticalPath(steps); // refuse a broken DAG at creation
  // Publish a complete initial state without replacing a concurrent creator's run.
  // A hard link is an atomic no-clobber operation on the same filesystem; a crash
  // before it leaves only an unreferenced temp file, so another tick can retry.
  const dir = runDir(stateRoot, input.version);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `state.initial.${randomUUID()}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`, { flag: 'wx' });
  try {
    try {
      linkSync(tmp, join(dir, 'state.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const winner = loadRun(stateRoot, input.version);
      if (!winner) throw error;
      return winner;
    }
  } finally {
    unlinkSync(tmp);
  }
  ledger(stateRoot, input.version, { kind: 'created', quick: input.quick, clock: input.clock, profile: state.profile, ...(input.by ? { by: input.by } : {}) }, now);
  return state;
}

// ───────────────────────────── manual parity ─────────────────────────────

/** Resolve a phase («L-5») or step id to step ids. */
export function resolveTargets(steps: StepDef[], target: string): string[] {
  const ids = /^L-\d$/.test(target) ? steps.filter(s => s.phase === target).map(s => s.id) : steps.filter(s => s.id === target).map(s => s.id);
  if (!ids.length) throw new Error(`release graph: no step or phase ${target} (steps: ${steps.map(s => s.id).join(', ')})`);
  return ids;
}

export function markDone(stateRoot: string, version: string, target: string, by: string, ref: string, now: Date, opts?: PlanOptions): RunState {
  const state = loadRun(stateRoot, version);
  if (!state) throw new Error(`release graph: no run for ${version} — start it with \`release graph run ${version}\``);
  if (!by.trim() || !ref.trim()) throw new Error('release graph mark: --by and --ref are required (who did it · msg#/receipt)');
  const ids = resolveTargets(stepsFor(state, opts), target);
  if (state.healedSigningGate && ids.some(id => id === MAC_STEP || id === 'publish'))
    throw new Error('release graph mark: a healed signing gate and publish must run, not be marked');
  if (ids.includes('cut')) refuseHeldCut(stateRoot, state, 'mark');
  let changed = false;
  for (const id of ids) {
    const st = state.steps[id]!;
    if (st.status === 'done' && st.by === by && st.ref === ref) continue;
    state.steps[id] = { ...st, status: 'done', by, ref, endedAt: now.toISOString(), actualAt: st.actualAt ?? now.toISOString(), actualEvidence: st.actualEvidence ?? `marked by ${by}: ${ref}` };
    ledger(stateRoot, version, { kind: 'marked', step: id, by, ref }, now);
    changed = true;
  }
  const beforeStop = state.hardStop;
  clearStopIfSurgered(stateRoot, state, ids, by, ref, now);
  if (changed || beforeStop !== state.hardStop) {
    state.lastProgressAt = now.toISOString();
    saveRun(stateRoot, state);
  }
  return state;
}

/** What lets a cut go that a failed rehearsal holds: the waiver, then a resume. A repaired and remeasured failure needs the resume only. */
function heldCutWayOut(version: string, waiverPath: string): string {
  return `accept it: echo 'signed-waiver OP <reason>' > ${waiverPath} — or repair and \`eln release graph remeasure ${version} <step>\`; then: eln release graph run ${version} --resume cut`;
}

/** HELD-CUT-CANNOT-BE-MARKED-DONE: a mark, a skip or --resume-mark-rest settled the cut without asking the rehearsal, and every later step ran. */
function refuseHeldCut(stateRoot: string, state: RunState, verb: string): void {
  if (state.kind === 'rehearsal' || ['done', 'skipped'].includes(state.steps.cut?.status ?? '')) return;
  const read = (path: string): string | null => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
  let receipt: unknown = null;
  try { receipt = JSON.parse(read(rehearsalReceiptPath(state.version, stateRoot)) ?? 'null'); } catch { /* unreadable = the cut's own advisory */ }
  const waiverPath = rehearsalWaiverPath(state.version, stateRoot), verdict = rehearsalCutVerdict(receipt, read(waiverPath));
  if (verdict.hold) throw new Error(`release graph ${verb}: the rehearsal failed at ${verdict.step} and holds the cut of ${state.version} — ${heldCutWayOut(state.version, waiverPath)}`);
}

/**
 * Quick surgery: the step that hard-stopped the run was fixed (mark) or skipped (skip) by hand with a reason → the stop
 * clears and the DAG continues from there (the stop card says exactly this). A security-4 stop or a NO-GO with no step
 * needs an explicit `run --resume`.
 */
function clearStopIfSurgered(stateRoot: string, state: RunState, ids: string[], by: string, ref: string, now: Date): void {
  const hs = state.hardStop;
  if (!hs?.step || !ids.includes(hs.step) || hs.reason.startsWith('security-4') || existsSync(security4Path(stateRoot, state.version))) return;
  state.hardStop = null; state.done = false;
  ledger(stateRoot, state.version, { kind: 'stop-cleared', step: hs.step, by, ref, was: hs.reason }, now);
}

/** Steps a resume re-runs instead of marking done, and a skip needs a PR for: the main dev bump (idempotent · RELEASE-DEV-BUMP-AFTER-TAG). */
export const REENTRANT_STEPS: ReadonlySet<string> = new Set(['dev-bump']);

/** Skip a step with a reason (surgery): it counts as satisfied for its dependents and never runs. */
export function skipStep(stateRoot: string, version: string, target: string, by: string, reason: string, now: Date, opts?: PlanOptions): RunState {
  const state = loadRun(stateRoot, version);
  if (!state) throw new Error(`release graph: no run for ${version}`);
  if (!by.trim() || !reason.trim()) throw new Error('release graph skip: --by and --reason are required');
  const ids = resolveTargets(stepsFor(state, opts), target);
  if (state.healedSigningGate && ids.some(id => id === MAC_STEP || id === 'publish'))
    throw new Error('release graph skip: a healed signing gate and publish must run, not be skipped');
  if (ids.includes('cut')) refuseHeldCut(stateRoot, state, 'skip');
  for (const id of ids) {
    const st = state.steps[id] ?? { status: 'pending' as const };
    if (st.status === 'running') throw new Error(`release graph skip: ${id} is running — wait or mark it`);
    // RELEASE-DEV-BUMP-AFTER-TAG (0.4.7 was skipped by hand with no PR): skipping the dev bump must name the PR that carries it.
    if (REENTRANT_STEPS.has(id) && !/#\d+/.test(reason)) throw new Error(`release graph skip: ${id} needs the PR that carries the bump in --reason (#N) — or resume it (the step is idempotent)`);
    state.steps[id] = { ...st, status: 'skipped', by, ref: `skip: ${reason}`, endedAt: now.toISOString(), warnings: [...(st.warnings ?? []), `skipped by ${by}: ${reason}`] };
    ledger(stateRoot, version, { kind: 'skipped', step: id, by, reason }, now);
  }
  clearStopIfSurgered(stateRoot, state, ids, by, reason, now);
  state.lastProgressAt = now.toISOString();
  saveRun(stateRoot, state);
  return state;
}

/**
 * Resume from a step/phase (RELEASE-RESUME-PRESERVE · 0.4.10 · 대표 12-10 10:2x «인스턴스 런으로 resume 을 제대로»): the run's
 * recorded state is kept — the target(s) and their descendants run again, every other step keeps its status, except that a
 * failed step and a running step whose pid is dead are re-queued. A completion is never invented: only a real completion
 * (graph exit 0 · detected · marked · skipped) counts as done. The old meaning («every other unfinished step = done by resume»,
 * the 11-28 trap that faked pregate/npm done) is `markRest: true` (CLI `--resume-mark-rest`, a danger flag).
 */
export function resumeFrom(stateRoot: string, version: string, target: string, by: string, now: Date, opts?: PlanOptions,
  resumeOpts: { markRest?: boolean; alive?: (pid: number) => boolean } = {}): RunState {
  const state = loadRun(stateRoot, version);
  if (!state) throw new Error(`release graph: no run for ${version}`);
  // A supervisor retry upstream of signing must not let publish outrun or
  // bypass the reopened signing build. Persist before resolving descendants.
  if (by === 'release-supervisor' && desktopEarly(version)) {
    const before = stepsFor(state, opts);
    const downstream = new Set(resolveTargets(before, target));
    let changed = true;
    while (changed) { changed = false; for (const s of before) if (!downstream.has(s.id) && s.needs.some(n => downstream.has(n))) { downstream.add(s.id); changed = true; } }
    if (downstream.has(MAC_STEP) && state.steps.publish?.status !== 'done') state.healedSigningGate = true;
  }
  const steps = stepsFor(state, opts);
  const alive = resumeOpts.alive ?? pidAlive;
  const descendants = new Set<string>(resolveTargets(steps, target));
  let grew = true;
  while (grew) { grew = false; for (const s of steps) if (!descendants.has(s.id) && s.needs.some(n => descendants.has(n))) { descendants.add(s.id); grew = true; } }
  if (resumeOpts.markRest && !descendants.has('cut')) refuseHeldCut(stateRoot, state, 'run --resume-mark-rest');
  // DESKTOP-FEED-PLATFORM-SPLIT: Windows signs and publishes without the Mac receipt. A Mac-only resume keeps what Windows
  // already finished: signing again would put different bytes behind a version that users may have installed.
  if (resolveTargets(steps, target).join() === MAC_STEP) {
    for (const id of WINDOWS_STEPS) if (state.steps[id]?.status === 'done') descendants.delete(id);
  }
  const kept: string[] = [];
  const reran: string[] = [];
  const preserved: string[] = [];
  for (const s of steps) {
    const st = state.steps[s.id] ?? { status: 'pending' as const };
    if (descendants.has(s.id)) { const old = st.status === 'running' ? st.pid : st.waitPid; state.steps[s.id] = { status: 'pending', ...(old && desktopEarly(version) && desktopSteps(version).some(d => d.id === s.id) && alive(old) ? { waitPid: old } : {}), ...(st.actualAt ? { actualAt: st.actualAt, actualEvidence: st.actualEvidence } : {}) }; continue; }
    if (st.status === 'done' || st.status === 'skipped') continue;
    if (st.status === 'running' && st.pid && alive(st.pid)) { preserved.push(s.id); continue; }
    // RELEASE-DEV-BUMP-AFTER-TAG: a resume never marks the dev bump done without its PR (0.4.5 lost its bump this way).
    if (resumeOpts.markRest && !REENTRANT_STEPS.has(s.id) && !(state.healedSigningGate && (s.id === MAC_STEP || s.id === 'publish'))) { state.steps[s.id] = { ...st, status: 'done', by: `${by}(resume)`, ref: `resume ${target}`, endedAt: now.toISOString() }; kept.push(s.id); continue; }
    if (st.status === 'failed' || st.status === 'running' || REENTRANT_STEPS.has(s.id)) { state.steps[s.id] = { status: 'pending', ...(st.actualAt ? { actualAt: st.actualAt, actualEvidence: st.actualEvidence } : {}) }; reran.push(s.id); continue; }
    preserved.push(s.id); // pending · would-run: left exactly as recorded
  }
  state.hardStop = null; state.done = false;
  rmSync(security4Path(stateRoot, version), { force: true });
  state.lastProgressAt = now.toISOString();
  saveRun(stateRoot, state);
  ledger(stateRoot, version, { kind: 'resumed', target, by, markedDone: kept, reopened: [...descendants, ...reran], preserved, ...(resumeOpts.markRest ? { markRest: true } : {}) }, now);
  return state;
}

/** OP switches a run to the quick-surgery publish by hand (`run --quick-surgery`): a non-critical stop clears and its step is waived. */
export function enterQuickSurgery(stateRoot: string, version: string, by: string, now: Date, opts?: PlanOptions): RunState {
  const state = loadRun(stateRoot, version);
  if (!state) throw new Error(`release graph: no run for ${version}`);
  if (state.profile === 'quick-surgery' && !state.hardStop?.noncritical) return state;
  const was = state.hardStop;
  state.profile = 'quick-surgery';
  if (was?.noncritical) {
    state.hardStop = null; state.done = false;
    const st = was.step ? state.steps[was.step] : undefined;
    if (st && st.status === 'failed') { st.status = 'done'; st.by = 'graph(soft-fail)'; st.warnings = [...(st.warnings ?? []), `waived by quick-surgery (${by}): ${was.reason}`]; }
  }
  for (const s of stepsFor(state, opts)) if (state.steps[s.id]?.status === 'failed' && !s.hard) state.steps[s.id] = { status: 'pending' };
  state.lastProgressAt = now.toISOString();
  saveRun(stateRoot, state);
  ledger(stateRoot, version, { kind: 'quick-surgery', by, was: was?.reason ?? null }, now);
  return state;
}

export function security4Path(stateRoot: string, version: string): string { return join(runDir(stateRoot, version), 'security4.jsonl'); }

/** Explicit NO-GO (CEO / REL / OP), or a security-4 finding (`security` set) — the only non-mechanical hard stops. */
export function noGo(stateRoot: string, version: string, by: string, reason: string, now: Date): RunState {
  return noGoWith(stateRoot, version, by, reason, now);
}

/** NO-GO with an optional security-4 kind (boundary · auth · secret · destructive). */
export function noGoWith(stateRoot: string, version: string, by: string, reason: string, now: Date, security?: string): RunState {
  const state = loadRun(stateRoot, version);
  if (!state) throw new Error(`release graph: no run for ${version}`);
  if (security) appendFileSync(security4Path(stateRoot, version), `${JSON.stringify({ at: now.toISOString(), by, kind: security, reason })}\n`);
  state.hardStop = { at: now.toISOString(), by, reason: security ? `security-4 ${security}: ${reason}` : reason };
  saveRun(stateRoot, state);
  ledger(stateRoot, version, { kind: 'nogo', by, reason, security: security ?? null }, now);
  return state;
}

// ───────────────────────────── tick ─────────────────────────────

/** A dev-bump hard stop keeps `done` false after cleanup, until REL resolves the stop. */
export interface TickSummary { version: string; mode: Mode; events: LedgerRow[]; done: boolean; hardStop: RunState['hardStop'] }

function satisfied(st: StepState, step: StepDef, mode: Mode, nowMs: number): boolean {
  if (st.status === 'done') return step.id !== 'rail' || st.by !== 'graph(soft-fail)';
  if (st.status === 'skipped') return step.id !== 'publish' && step.id !== 'rail';
  // Shadow walks the DAG virtually: a would-run step counts as finished after its expected duration, unless REL's actual is in.
  if (mode === 'shadow' && st.status === 'would-run' && st.wouldRunAt) return nowMs >= Date.parse(st.wouldRunAt) + step.expectMin * 60_000;
  return false;
}

/**
 * Every ancestor of the step lets it start. A manual skip or mark can satisfy a step while leaving its own prerequisites open.
 * The tick and the release slot (`releaseRunnableSince`, `releaseHasWork`) ask this same question.
 */
function stepAncestorsSatisfied(state: RunState, byId: ReadonlyMap<string, StepDef>, step: StepDef, mode: Mode, nowMs: number, checked = new Set<string>()): boolean {
  // A mark or skip is not evidence that the reopened signing build ran.
  if (step.id === 'publish' && state.healedSigningGate && mode === 'live' &&
      (state.steps[MAC_STEP]?.status !== 'done' || state.steps[MAC_STEP]?.by !== 'graph')) return false;
  return step.needs.every(id => {
    if (checked.has(id)) return true;
    const ancestor = byId.get(id);
    const status = state.steps[id];
    const independentSign = step.id === 'desktop-win-sign' && id === 'desktop-build' &&
      status?.status === 'failed' && status.deferredMacFailure;
    if (!ancestor || !status || (!independentSign && !satisfied(status, ancestor, mode, nowMs))) return false;
    checked.add(id);
    return stepAncestorsSatisfied(state, byId, ancestor, mode, nowMs, checked);
  });
}

/** One tick at a time per version (cron tick ∥ `run --watch`): an exclusive lock file; a lock older than 10 min is a dead tick. */
export async function tickRelease(version: string, deps: ExecDeps, remeasureStep?: string): Promise<TickSummary> {
  const lock = join(runDir(deps.stateRoot, version), 'tick.lock');
  mkdirSync(runDir(deps.stateRoot, version), { recursive: true });
  try { writeFileSync(lock, `${process.pid} ${Date.now()}\n`, { flag: 'wx' }); }
  catch {
    const since = Number(readFileSync(lock, 'utf8').split(' ')[1] ?? 0);
    if (Date.now() - since < 10 * 60_000) {
      if (remeasureStep) throw new Error('rehearsal tick is busy; retry the command');
      return { version, mode: deps.mode(version), events: [], done: false, hardStop: loadRun(deps.stateRoot, version)?.hardStop ?? null };
    }
    writeFileSync(lock, `${process.pid} ${Date.now()}\n`);
  }
  try {
    if (remeasureStep) {
      const state = loadRun(deps.stateRoot, version);
      if (!state || state.kind !== 'rehearsal') throw new Error('remeasure requires an existing rehearsal');
      if (deps.mode(state.version, state) !== 'live') throw new Error('remeasure requires live release graph mode');
      const now = deps.now().getTime();
      const release = loadRun(deps.stateRoot, state.version);
      const cut = Date.parse(release?.clock.cutAt ?? state.clock.cutAt);
      if (!Number.isFinite(now) || !Number.isFinite(cut) || now >= cut || release?.steps.cut?.status === 'done' || release?.steps.cut?.status === 'running') throw new Error('remeasure requires a scheduled future cut that has not started');
      if (state.remeasureStep && state.remeasureStep !== remeasureStep) throw new Error(`remeasure already running: ${state.remeasureStep}`);
      if (!state.remeasureStep) {
        if (!state.done) throw new Error('rehearsal has not finished');
        const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(state.version, deps.stateRoot), 'utf8')) as { productFailures?: unknown };
        if (!Array.isArray(receipt.productFailures) || !receipt.productFailures.includes(remeasureStep)) throw new Error('step is not a product failure in the receipt');
        const steps = stepsFor(state, deps.planOptions);
        if (!steps.some(s => s.id === remeasureStep && s.cmd)) throw new Error('step cannot be remeasured');
        state.remeasureStep = remeasureStep;
        // Reset every rehearsal step, its logs, and the prepared dir so main's new commit is cut, prepared, and recorded cleanly.
        state.steps = Object.fromEntries(steps.map(s => [s.id, { status: 'pending' }]));
        delete state.prepareHqCarded;
        delete state.pregateFallbackCarded;
        writePendingRehearsalNotices(deps.stateRoot, version, []);
        rmSync(join(runDir(deps.stateRoot, version), 'logs'), { recursive: true, force: true });
        rmSync(state.prepDir, { recursive: true, force: true });
        state.done = false;
        saveRun(deps.stateRoot, state);
        ledger(deps.stateRoot, version, { kind: 'remeasure-requested', step: remeasureStep }, deps.now());
      }
    }
    await healReleaseBudgetStop(version, deps);
    const result = await tickLocked(version, deps);
    if (result.mode === 'live') await healReleaseBudgetStop(version, deps);
    const refreshed = loadRun(deps.stateRoot, version);
    return { ...result, done: !!refreshed?.done, hardStop: refreshed?.hardStop ?? null };
  } finally { rmSync(lock, { force: true }); }
}

function fileSize(path: string): number { try { return statSync(path).size; } catch { return 0; } }

async function firstCutImportDiagnostic(logPath: string): Promise<string | undefined> {
  const input = createReadStream(logPath);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.startsWith('Public tree import check:') && !line.startsWith('Public tree import check: skipped ')) return line;
    }
  } catch {
    // The cut's exit code still drives NO-GO if its log cannot be read.
  } finally {
    lines.close();
    input.destroy();
  }
}

async function tickLocked(version: string, deps: ExecDeps): Promise<TickSummary> {
  const now = deps.now(); const nowMs = now.getTime(); const at = now.toISOString();
  const state = loadRun(deps.stateRoot, version);
  if (!state) throw new Error(`release graph: no run for ${version}`);
  const mode = deps.mode(state.version, state);
  const retryHost = state.steps.pregate?.pregateRetryHost;
  const pregateHosts = deps.planOptions?.pregateHosts ?? gatePlacement()({ kind: 'res-pregate', purpose: 'pregate', candidates: [], worldGates: true });
  const steps = stepsFor(state, { ...deps.planOptions, pregateHosts: retryHost ? pregateHosts.filter(host => host === retryHost) : pregateHosts, ...(retryHost ? { pregateHost: retryHost } : {}) });
  if (steps.some(s => s.id === MAC_FEED)) state.steps[MAC_FEED] ??= { status: 'pending' };   // a run made by the build before this step existed
  if (steps.some(s => s.id === 'cli-version')) state.steps['cli-version'] ??= { status: 'pending' };
  const byId = new Map(steps.map(s => [s.id, s]));
  const ancestorsSatisfied = (step: StepDef) => stepAncestorsSatisfied(state, byId, step, mode, nowMs);
  const events: LedgerRow[] = [];
  const log = (row: { kind: string; step?: string; [k: string]: unknown }) => { const full: LedgerRow = { ...row, at, mode }; events.push(full); ledger(deps.stateRoot, version, full, now); };
  const progress = () => { state.lastProgressAt = at; };
  const dir = runDir(deps.stateRoot, version);
  const logs = join(dir, 'logs');
  const wake = (step: string, body: string, extra: Record<string, unknown> = {}): boolean => {
    if (mode !== 'live') { log({ kind: 'would-wake', to: 'REL', step, body, ...extra }); return true; }
    try { log({ kind: 'wake', to: 'REL', step, id: deps.post('REL', 'request', body), ...extra }); return true; } catch (e) { log({ kind: 'wake-failed', step, error: String(e) }); return false; }
  };
  const card = (step: string, key: string, body: string, cause?: string) => {
    if (mode !== 'live') { log({ kind: 'would-card', step, key, body }); return; }
    // Resumes reset step state. Only a successfully posted blocker counts across attempts.
    if (cause) {
      try {
        if (readLedger(deps.stateRoot, version).some(row =>
          row.kind === 'card' && row.step === step && row.key === key && row.cause === cause)) return true;
      } catch { /* A damaged journal must not suppress a blocker. */ }
    }
    try {
      log({ kind: 'card', step, key, ...(cause ? { cause } : {}), id: deps.post('OP', 'request', body), body });
      return true;
    } catch (e) { log({ kind: 'card-failed', step, key, error: String(e) }); }
  };
  const stop = (step: string, by: string, reason: string, noncritical = false, blockerCause?: string) => {
    if (state.hardStop) return;
    state.hardStop = { at, by, reason, step, ...(noncritical ? { noncritical: true } : {}) };
    log({ kind: 'hard-stop', step, reason });
    const wayOut = by === 'rehearsal' ? heldCutWayOut(version, rehearsalWaiverPath(version, deps.stateRoot)) : null;
    wake(step, `[release graph NO-GO · ${version}] ${step}: ${reason} — REL standby summon: ${wayOut ?? `fix, then \`eln release graph mark ${version} ${step} --by REL --ref <receipt>\` or \`eln release graph run ${version} --resume ${step}\``}.`);
    card(step, `hard:${step}`, `[release graph NO-GO · ${version}] ${step}: ${reason}; REL woken. ${wayOut ?? `Resume: eln release graph run ${version} --resume ${step}`}`, blockerCause);
  };

  // DESKTOP-WIN-SIGN-LEASE-WAIT · DESKTOP-FEED-PLATFORM-SPLIT: a failed Windows step is a named failure of Windows, never of the release.
  const heldAlone = (id: string) => WINDOWS_STEPS.includes(id) || (desktopEarly(state.version) && (id === MAC_STEP || id === MAC_FEED));
  const holdDesktop = (step: string, reason: string, cause?: string) => {
    const name = WINDOWS_STEPS.includes(step) ? 'Windows' : 'Mac', key = `${name.toLowerCase()}-held`;
    const resume = `eln release graph run ${version} --resume ${step}`;
    // Only the publish step writes the live feed, so only its failure leaves the live version in doubt.
    const live = step === WINDOWS_STEPS.at(-1) || step === MAC_FEED
      ? `The live ${name} feed for this version is not confirmed (check: eln release feed check)`
      : `No unsigned installer was published and the last signed ${name} version stays live`;
    log({ kind: key, step, reason, held: [...heldDesktopSteps(state)] });
    wake(step, `[release graph ${name} held · ${version}] ${reason}. The other steps continue. Fix, then: ${resume}`);
    card(step, key, `[release graph ${name} held · ${version}] ${name} is NOT released by this run: ${reason}. ${live}. The other steps continue. Resume ${name} only: ${resume}`, cause);
  };

  // 0a. Auto-switch: a normal run blocked only by a non-critical refusal becomes the quick-surgery publish at publish − auto_surgery_before_publish_minutes.
  const cadence = deps.planOptions?.cadence ?? loadReleaseCadencePolicy();
  const heal = deps.healPolicy ?? loadStepHealPolicy();
  if (state.profile === 'normal' && state.hardStop?.noncritical && isAutoSurgeryDue(cadence, state.clock.publishAt, now)) {
    const was = state.hardStop;
    state.profile = 'quick-surgery'; state.hardStop = null; state.done = false;
    const st = was.step ? state.steps[was.step] : undefined;
    if (st && st.status === 'failed') { st.status = 'done'; st.by = 'graph(soft-fail)'; st.warnings = [...(st.warnings ?? []), `waived by quick-surgery: ${was.reason}`]; }
    for (const s of steps) if (state.steps[s.id]?.status === 'failed' && !s.hard) state.steps[s.id] = { status: 'pending' };
    progress();
    log({ kind: 'auto-quick-surgery', step: was.step, was: was.reason, publishAt: state.clock.publishAt });
    card(was.step ?? 'go', 'auto-surgery', `[release graph · ${version}] normal run blocked by a non-critical refusal (${was.reason}) at T−${cadence.waiver.autoSurgeryBeforePublishMin}m → switched to the quick-surgery publish (official path). Receipts continue in the same ledger.`);
  }
  const strict = state.profile === 'normal';

  // 0. Security-4 ledger (written by `nogo --security` or by any step through $ELANOUS_RELEASE_GRAPH_SECURITY4).
  if (!state.hardStop && existsSync(security4Path(deps.stateRoot, version))) {
    const row = readFileSync(security4Path(deps.stateRoot, version), 'utf8').split('\n').filter(Boolean)[0];
    const parsed = row ? JSON.parse(row) as { step?: string; kind?: string; by?: string } : {};
    stop(parsed.step ?? 'go', parsed.by ?? 'security-4', `security-4 finding (${parsed.kind ?? 'unspecified'})`);
  }

  // 1. Manual parity: detect what REL already did (both modes; first observation = REL actual).
  for (const step of steps) {
    const st = state.steps[step.id] ?? (state.steps[step.id] = { status: 'pending' });
    if (st.actualAt || (step.id === 'publish' && (state.hardStop?.step === 'publish' || st.status === 'running'))) continue;
    let hit: Detected | null = null;
    try { hit = await deps.detect(version, step, state); } catch (e) { log({ kind: 'detect-error', step: step.id, error: String(e) }); }
    if (!hit) continue;
    if (mode === 'live' && step.id === 'publish' && hit.missingDesktopAssets?.length) {
      const reason = `published release missing desktop assets: ${hit.missingDesktopAssets.join(', ')}`;
      st.status = 'failed'; st.endedAt = at;
      state.done = false;
      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, 'publish.log'), `${reason}\n`);
      log({ kind: 'step-failed', step: step.id, hard: true, cause: reason });
      stop(step.id, 'graph', reason);
      continue;
    }
    st.actualAt = hit.at; st.actualEvidence = hit.evidence;
    log({ kind: 'actual', step: step.id, actualAt: hit.at, evidence: hit.evidence, graphWouldRunAt: st.wouldRunAt ?? null });
    if (st.status !== 'done' && st.status !== 'running') { st.status = 'done'; st.by = 'REL(detected)'; st.ref = hit.evidence; st.endedAt = at; progress(); }
  }

  // Live promotion happens after detection so real receipts can satisfy a predicted step.
  if (mode === 'live') {
    const simulatedGates = new Set<string>();
    if (steps.some(step => step.cmd === null && state.steps[step.id]?.by === 'graph(gate)')) {
      // Older states do not record the gate's mode. Match the receipt for its current completion.
      for (const row of readLedger(deps.stateRoot, version)) {
        if (row.kind === 'gate-passed' && row.step && state.steps[row.step]?.endedAt === row.at) {
          if (row.mode === 'shadow') simulatedGates.add(row.step);
          else simulatedGates.delete(row.step);
        }
      }
    }
    for (const step of steps) {
      const st = state.steps[step.id]!;
      if (st.status !== 'would-run' && !(st.by === 'graph(gate)' && !st.actualAt && simulatedGates.has(step.id))) continue;
      state.steps[step.id] = { status: 'pending', ...(st.wouldRunAt ? { wouldRunAt: st.wouldRunAt } : {}) };
      state.done = false;
      progress();
      log({ kind: 'shadow-requeued', step: step.id, wouldRunAt: st.wouldRunAt ?? null });
    }
    const pregate = byId.get('pregate');
    if (!state.done && !state.pregateFallbackCarded && pregate?.pregateFallbackFrom) {
      const requested = pregate.pregateFallbackFrom;
      const key = 'pregate-host-fallback';
      log({ kind: key, step: pregate.id, requested, host: pregate.host });
      if (card(pregate.id, key, `[release graph · ${version}] Configured pregate host ${requested} is unavailable. Using ${pregate.host} for pregate.`)) {
        state.pregateFallbackCarded = true;
      }
    }
  }

  // 2. Running steps (live): exits, security markers, and the no-output stall watch.
  for (const step of steps) {
    const st = state.steps[step.id]!;
    if (st.status !== 'running') continue;
    if (step.id === 'prepare' && !state.prepareHqCarded) {
      const alarm = readTail(join(logs, 'prepare.log'), heal.network.tailBytes).match(/^PREPARE_HQ_ALARM (.+)$/mu);
      if (alarm && card(step.id, 'prepare-hq', `[release graph alarm · ${version}] ${alarm[1]}`)) state.prepareHqCarded = true;
    }
    const rcPath = join(logs, `${step.id}.rc`);
    const rcText = existsSync(rcPath) ? readFileSync(rcPath, 'utf8').trim() : '';
    const rc = /^-?\d+$/u.test(rcText) && Number.isSafeInteger(Number(rcText)) ? Number(rcText) : null;
    if (rc === null && st.pid && deps.alive(st.pid)) {
      const size = fileSize(join(logs, `${step.id}.log`));
      if (size !== st.logSize) { st.logSize = size; st.lastOutputAt = at; continue; }
      const quietSince = Date.parse(st.lastOutputAt ?? st.startedAt ?? at);
      if (!st.stallWoken && nowMs - quietSince >= STALL_MIN * 60_000) {
        st.stallWoken = true;
        const stallAt = new Date(quietSince + STALL_MIN * 60_000).toISOString();
        log({ kind: 'stall', step: step.id, quietSince: new Date(quietSince).toISOString(), stallAt });
        wake(step.id, `[release graph STALL · ${version}] ${step.id}:running — no output for ${STALL_MIN} min. Judge from the step log (${join(logs, `${step.id}.log`)}), not a counter; take over by hand and mark it.`, { stallAt, reason: `no progress for ${STALL_MIN} min` });
      }
      continue;
    }
    const exit = rc === null ? -1 : rc;
    st.exit = exit; st.endedAt = at; progress();
    st.logSize = fileSize(join(logs, `${step.id}.log`));
    if (exit !== 0 && st.logSize === 0) {
      appendFileSync(join(logs, `${step.id}.log`), `[release-node capture-defect] ${step.id} exited ${exit} without captured output\n`);
      st.logSize = fileSize(join(logs, `${step.id}.log`));
      log({ kind: 'node-log-missing', step: step.id, exit });
    }
    // argparse reports the tool's current accepted choices. Only retry its explicit host refusal,
    // and only with a safe literal from those choices (the registry may have changed since planning).
    if (step.id === 'pregate' && exit === 2 && !st.pregateRetryHost && !existsSync(join(logs, `${step.id}.security4`))) {
      const tail = readTail(join(logs, 'pregate.log'), heal.network.tailBytes);
      const choices = tail.match(/argument --host: invalid choice:[^\n]*\(choose from ([^\n)]*)\)/)?.[1];
      const hosts = choices?.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(s => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(s)) ?? [];
      const alternate = hosts.find(host => host !== st.pregateAttemptHost && pregateHosts.includes(host));
      if (alternate) {
        st.pregateRetryHost = alternate;
        st.status = 'pending'; delete st.pid;
        st.retryAfter = new Date(nowMs + 1).toISOString();
        log({ kind: 'pregate-host-retry', step: step.id, from: st.pregateAttemptHost ?? null, host: alternate });
        continue;
      }
    }
    // RELEASE-STEP-HEAL decision node (graphs/release/step-heal.yaml): a dead pid without rc, or a transport failure in the
    // log's tail, re-runs THIS step only (its siblings and dependents keep their state) — the stop/waiver path below is the
    // ladder's last rung, after the retries. Security-4 always stops first.
    if (!existsSync(join(logs, `${step.id}.security4`)) && exit !== 0) {
      const cls: HealClass | null = rc === null ? 'dead-pid'
        : isNetworkFailure(readTail(join(logs, `${step.id}.log`), heal.network.tailBytes), heal) ? 'network' : null;
      const max = heal.neverRetry.includes(step.id) ? 0 : cls === 'dead-pid' ? heal.deadPid.maxRetries : cls === 'network' ? heal.network.maxRetries : 0;
      const used = cls ? st.healRetries?.[cls] ?? 0 : 0;
      if (cls && used < max) {
        st.healRetries = { ...(st.healRetries ?? {}), [cls]: used + 1 };
        st.status = 'pending'; delete st.pid; st.retryClass = cls;
        st.retryAfter = new Date(nowMs + (cls === 'network' ? heal.network.waitMin : 0) * 60_000).toISOString();
        if (cls === 'network') st.netWaitSince ??= at;
        st.warnings = [...(st.warnings ?? []), `${cls}: exit ${exit} → retry ${used + 1}/${max} (step-heal)`];
        log({ kind: 'heal-retry', step: step.id, class: cls, attempt: used + 1, max, exit, retryAfter: st.retryAfter });
        continue;
      }
      if (cls) log({ kind: 'heal-exhausted', step: step.id, class: cls, attempts: used, exit, log: join(logs, `${step.id}.log`) });
    }
    if (existsSync(join(logs, `${step.id}.security4`))) {
      st.status = 'failed';
      log({ kind: 'step-failed', step: step.id, exit, security4: true });
      stop(step.id, 'security-4', `security-4 finding surfaced by ${step.id}`);
      continue;
    }
    if (exit === 0) {
      if (step.id === 'prepare') {
        const path = join(logs, 'prepare.log');
        const lines = existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/u) : [];
        const marker = lines.find(line => line.startsWith('PREPARE_REMOTE_RECOVERED='));
        if (marker) {
          try {
            const recovery = JSON.parse(marker.slice('PREPARE_REMOTE_RECOVERED='.length)) as { host: string; failedBuilds: { host: string; detail: string }[] };
            if (typeof recovery.host === 'string' && Array.isArray(recovery.failedBuilds) && recovery.failedBuilds.length) {
              const warning = `prepare passed on ${recovery.host} after failed build(s): ${recovery.failedBuilds.map(a => `${a.host} (${a.detail})`).join(', ')}`;
              st.warnings = [...(st.warnings ?? []), warning];
              log({ kind: 'advisory', step: step.id, warnings: [warning] });
              card(step.id, 'adv:prepare-recovered', `[release graph advisory · ${version}] ${warning} — continuing.`);
            }
          } catch { /* malformed output is not recovery evidence */ }
        }
      }
      let stepReceipt: Record<string, unknown> | undefined;
      const receiptPath = join(logs, `${step.id}.receipt.json`);
      if (existsSync(receiptPath)) {
        try {
          const parsed = JSON.parse(readFileSync(receiptPath, 'utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            stepReceipt = parsed as Record<string, unknown>;
          }
        } catch { /* corrupt optional step receipt does not erase exit=0 completion */ }
      }
      const receiptError = mode === 'live' ? desktopReceiptError(state, step.id, stepReceipt) : undefined;
      if (receiptError) {
        const reason = `${step.id} exited successfully but ${receiptError}`;
        st.status = 'failed';
        st.invalidDesktopReceipt = true;
        log({ kind: 'step-failed', step: step.id, exit, hard: true, causeKind: 'invalid-receipt', cause: reason });
        // A step with no valid receipt stays failed. For a desktop step that holds that desktop alone, never the release tail or the other feed.
        if (heldAlone(step.id)) holdDesktop(step.id, reason, reason); else stop(step.id, 'graph', reason);
        continue;
      }
      st.status = 'done';
      st.by = 'graph';
      if (st.held) {
        st.warnings = [...(st.warnings ?? []), `not published: held by ${st.held.by}: ${st.held.reason}`];
        log({ kind: 'public-held', step: step.id, by: st.held.by, reason: st.held.reason });
      } else log({ kind: 'step-done', step: step.id, exit, ...(stepReceipt ?? {}) });
      if (step.id === 'notes' && typeof stepReceipt?.notesWarning === 'string') {
        const warning = stepReceipt.notesWarning;
        st.warnings = [...(st.warnings ?? []), warning];
        log({ kind: 'advisory', step: step.id, warnings: [warning] });
        card(step.id, 'adv:what-you-get', `[release graph advisory · ${version}] ${warning} — continuing.`);
      }
      if (step.id === 'desktop-win-sign' && typeof stepReceipt?.serviceNotTried === 'string') {
        const warning = `The Windows app is signed and goes out, but its service was NOT started on a Windows machine: ${stepReceipt.serviceNotTried}`;
        st.warnings = [...(st.warnings ?? []), warning];
        log({ kind: 'advisory', step: step.id, warnings: [warning] });
        card(step.id, 'adv:service-not-tried', `[release graph advisory · ${version}] ${warning} — continuing. Look at the service on a Windows PC before you call it tried.`);
      }
      const dmgReceipt = stepReceipt?.desktopSignNotarize;
      if (dmgReceipt && typeof dmgReceipt === 'object' && !Array.isArray(dmgReceipt)) {
        log({ kind: 'release-sign-notarize-receipt', step: step.id, ...(dmgReceipt as Record<string, unknown>) });
      }
      continue;
    }
    let windowsSigned = 'missing';
    let causeKind: string | undefined;
    let cause: string | undefined;
    const receiptPath = join(logs, `${step.id}.receipt.json`);
    if (existsSync(receiptPath)) {
      try {
        const parsed = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        if (parsed?.windowsSigned === 'signed' || parsed?.windowsSigned === 'unsigned') windowsSigned = parsed.windowsSigned;
        if (typeof parsed?.causeKind === 'string' && parsed.causeKind) causeKind = parsed.causeKind;
        if (typeof parsed?.cause === 'string' && parsed.cause) cause = parsed.cause;
      } catch { /* ignore unreadable failure receipt */ }
    }
    if (step.hard || (state.kind === 'rehearsal' && heldAlone(step.id) && WINDOWS_STEPS.includes(step.id))) {
      const desktopBuild = step.id === 'desktop-build' || step.id === 'desktop-win-sign';
      const windowsStep = heldAlone(step.id);
      if ((desktopBuild || windowsStep) && !cause) cause = rc === null ? 'Process gone without a receipt' : `No failure receipt (exit ${exit})`;
      // Never promote raw child logs to public blocker cards: they can contain credentials.
      const causeDetail = cause ? ` (${causeKind ? `${causeKind}: ` : ''}${cause})` : '';
      st.status = 'failed';
      const logPath = join(logs, `${step.id}.log`);
      log({
        kind: 'step-failed', step: step.id, exit, log: logPath, hard: true,
        ...(desktopBuild ? { windowsSigned } : {}),
        ...(causeKind ? { causeKind } : {}), ...(cause ? { cause } : {}),
      });
      const diagnostic = step.id === 'cut' ? await firstCutImportDiagnostic(logPath) : undefined;
      const pathDetail = desktopBuild ? ` · windows-signed=${windowsSigned}` : '';
      const reason = `${step.id} exited ${exit}${rc === null ? ' (process gone without rc)' : ''}${causeDetail}${pathDetail}`;
      if (step.id === MAC_STEP && !windowsStep && WINDOWS_STEPS.some(id => state.steps[id]?.status === 'pending')) {
        st.deferredMacFailure = { reason, cause };
        log({ kind: 'desktop-mac-stop-deferred', step: step.id, reason });
        continue;
      }
      // One part's failure holds that part (A-WINDOWS-FAILURE-HOLDS-WINDOWS-ONLY): a Windows step that fails is held by name, loudly, and the release goes on.
      if (windowsStep) { holdDesktop(step.id, reason, cause); continue; }
      stop(step.id, 'graph', reason + (diagnostic ? ` · ${diagnostic} (see ${logPath})` : ''), false, desktopBuild ? cause : undefined);
    } else if (strict && step.id !== 'cli-version' && !PART_STEPS.includes(step.id)) {
      st.status = 'failed';
      log({ kind: 'step-failed', step: step.id, exit, hard: false, noncritical: true });
      const reason = step.id === 'pregate' && (exit === 2 || step.host === 'none' || exit === -1)
        ? `Pregate not run: could not start (exit ${exit}; non-critical refusal · normal profile)`
        : `${step.id} exited ${exit} (non-critical refusal · normal profile)`;
      stop(step.id, 'guard', reason, true);
    } else {
      if (PART_STEPS.includes(step.id)) cause ??= firstErrorLine(readTail(join(logs, `${step.id}.log`), REHEARSAL_FAULT_TAIL_BYTES));
      const causeDetail = cause ? `${causeKind ? `${causeKind}: ` : ''}${cause}` : '';
      st.status = 'done'; st.by = 'graph(soft-fail)';
      st.warnings = [...(st.warnings ?? []), `exit ${exit} waived (advisory step)${causeDetail ? ` — ${causeDetail}` : ''}`];
      log({ kind: 'step-warn', step: step.id, exit, ...(causeKind ? { causeKind } : {}), ...(cause ? { cause } : {}) });
      card(step.id, `soft:${step.id}`, step.id === 'pregate' && (exit === 2 || step.host === 'none' || exit === -1)
        ? `[release graph warning · ${version}] Pregate not run: could not start (exit ${exit}). Log ${join(logs, `${step.id}.log`)}`
        : step.id === PART_BUILD
        ? `[release graph warning · ${version}] Windows install parts could not be made before publication: ${causeDetail || `exit ${exit}`}. The release goes on, and they are made again right after it: until then a first start on a new PC is slow.`
        : step.id === 'install-parts'
        ? `[release graph warning · ${version}] Windows install parts are missing: ${causeDetail || `exit ${exit}`}. The release goes on; the Windows download address remains on the previous version. Repair, then: ${installPartsAgain(state)}; resume desktop-feed-publish.`
        : `[release graph warning · ${version}] ${step.id} exited ${exit}${causeDetail ? ` (${causeDetail})` : ''} — waived and continuing. Log ${join(logs, `${step.id}.log`)}`);
    }
  }

  // A real, successful cut (including REL's detected/marked cut) starts next-release work.
  // Never act on a shadow would-run or rehearsal. Failures retry without modifying the source.
  if (state.kind !== 'rehearsal' && state.steps.cut?.status === 'done' && !state.rolloverAtCutDone && deps.rolloverAtCut) {
    const cutEventId = `cut:${version}:${state.steps.cut.actualAt ?? state.steps.cut.endedAt ?? state.createdAt}`;
    try {
      const copied = deps.rolloverAtCut(version);
      state.rolloverAtCutDone = true;
      state.cutRolloverEventId = cutEventId;
      progress();
      log({ kind: 'cut-rollover', step: 'cut', eventId: cutEventId, copied });
    } catch (error) {
      log({ kind: 'cut-rollover-failed', step: 'cut', eventId: cutEventId, error: String(error) });
    }
  }
  // Advisory evidence only. A new cut completion, even for the same SHA, gets a new run.
  if (mode === 'live' && state.kind !== 'rehearsal' && state.steps.cut?.status === 'done' && deps.desktopAtCut) {
    const home = dirname(state.prepDir);
    try {
      const cut = readFileSync(join(home, 'cut.sha'), 'utf8').trim();
      const candidate = [cut, state.steps.cut.endedAt ?? state.steps.cut.actualAt].join(':');
      if (state.desktopCandidate !== candidate) {
        const table = await deps.desktopAtCut(cut, join(home, 'desktop-scenario-suite'));
        log({ kind: 'desktop-gate-input', step: 'cut', table });
        state.desktopCandidate = candidate;
      }
    } catch {
      log({ kind: 'desktop-gate-unavailable', step: 'cut', reason: 'Check cut.sha and the desktop scenario ledger' });
    }
  }
  // 2b. Board flip (CURRENT-RELEASE-ONE-SOURCE): once publish is REALLY done (graph exit 0 · REL detected · marked — never a
  //     shadow would-run), the tick moves the current board in-process, in both modes (the flip records a fact that already
  //     happened; a hand publish under a shadow graph flips too). Ignores a hard stop: the release is out. A failed write
  //     stays pending and retries next tick (one card); dependents of publish never wait for it.
  for (const step of state.kind === 'rehearsal' ? [] : steps.filter(x => x.inProcess === 'board-flip')) {
    const st = state.steps[step.id]!;
    if (st.status === 'done' || st.status === 'skipped') continue;
    const pub = state.steps.publish;
    if (pub?.status !== 'done') continue;
    if (!deps.flipBoard) {
      st.status = 'done'; st.by = 'graph(unwired)'; st.startedAt = at; st.endedAt = at; st.warnings = [...(st.warnings ?? []), 'no board writer wired'];
      progress(); log({ kind: 'board-flip-unwired', step: step.id }); continue;
    }
    try {
      const evidence = { by: `release-graph:${version}`, cause: `${pub.held ? 'released to the desktop apps and our servers, public copy held:' : 'published'} ${version} (${pub.by ?? 'graph'})`, now };
      const r = deps.flipBoard(version, evidence);
      if (r.kind !== 'refused') {
        if (mode === 'live' && deps.graphConfigPath && !pub.by?.endsWith('(resume)')) {
          const { setGraphVersion } = await import('./release-graph-knob.js');
          // Persist the publish receipt before switching config so a crash can resume this tail.
          state.publishedSuccessor = r.current;
          saveRun(deps.stateRoot, state);
          setGraphVersion({ ...evidence, stateRoot: deps.stateRoot, path: deps.graphConfigPath, published: version,
            ledgerRoot: deps.ledgerRoot ?? deps.stateRoot, version: r.current });
        }
        const rosterRoot = deps.planOptions?.instanceRoot ?? deps.stateRoot;
        const activated = activateRoster(rosterRoot, r.current);
        let board: readonly string[] = [];
        if (activated && deps.boardCells) { try { board = deps.boardCells(r.current); } catch { board = []; } }
        const missing = activated ? rosterOffBoard(readRoster(rosterRoot), r.current, board) : [];
        log({ kind: 'roster-activation', step: step.id, version: r.current, outcome: activated ? 'active' : 'missing', reason: activated ? 'published board advanced' : 'no prepared roster; retain priority order', ...(missing.length ? { missing } : {}) });
        if (missing.length) st.warnings = [...(st.warnings ?? []), `roster ${r.current}: off the board, skipped: ${missing.join(' · ')} (rest of the rank applies)`];
      }
      st.status = 'done'; st.by = 'graph'; st.startedAt ??= at; st.endedAt = at; st.ref = `board ${r.previous ?? '-'} → ${r.current} (${r.kind})`;
      progress();
      log({ kind: 'board-flip', step: step.id, outcome: r.kind, current: r.current, previous: r.previous, ...(r.reason ? { reason: r.reason } : {}), ...(r.announced ? { announced: r.announced } : {}) });
      if (r.kind === 'refused') { st.warnings = [...(st.warnings ?? []), r.reason ?? 'refused']; card(step.id, 'board-flip-refused', `[release graph · ${version}] board flip refused: ${r.reason ?? ''} — the board stays ${r.current}. Hand surgery: eln release current set <v> --by OP --cause <why>`); }
    } catch (e) {
      st.startedAt ??= at; st.warnings = [...(st.warnings ?? []).slice(-4), `flip failed: ${String(e).slice(0, 200)}`];
      log({ kind: 'board-flip-failed', step: step.id, error: String(e) });
      if (!st.lateCarded) { st.lateCarded = true; card(step.id, 'board-flip-failed', `[release graph · ${version}] board flip or next approval failed (${String(e).slice(0, 160)}) — retrying every tick; check eln release current and release.graph.version`); }
    }
  }
  for (const step of state.kind === 'rehearsal' && mode === 'live' ? steps.filter(x => x.inProcess === 'rehearsal-resume') : []) {
    const st = state.steps[step.id]!;
    if (st.status === 'done' || st.status === 'skipped' || st.status === 'failed') continue;
    if (!stepAncestorsSatisfied(state, byId, step, mode, nowMs)) continue;
    const earliest = earliestStart(step, state.clock);
    if (earliest !== null && nowMs < earliest) continue;
    const drillRoot = join(runDir(deps.stateRoot, version), 'resume-drill');
    try {
      rmSync(drillRoot, { recursive: true, force: true });
      const drill = createRun(drillRoot, { version: state.version, quick: true, clock: state.clock, prepDir: join(drillRoot, 'prep') }, now, deps.planOptions);
      for (const id of ['cli-fresh', 'notes', 'roster', 'schedule', 'cut', 'cut-push', 'pregate', 'prebuild', 'prepare']) {
        if (drill.steps[id]) drill.steps[id] = { status: 'done', by: 'graph', exit: 0, endedAt: at };
      }
      drill.steps.publish = { status: 'failed', exit: 1, endedAt: at };
      drill.hardStop = { at, by: 'rehearsal', reason: 'simulated mid-release stop', step: 'publish' };
      saveRun(drillRoot, drill);
      const resumed = resumeFrom(drillRoot, state.version, 'publish', 'rehearsal', now, deps.planOptions);
      const hasResumedRow = readLedger(drillRoot, state.version).some(row => row.kind === 'resumed');
      if (resumed.hardStop !== null || resumed.done || resumed.steps.cut?.status !== 'done' || resumed.steps.publish?.status !== 'pending' || !hasResumedRow) {
        throw new Error('resumeFrom did not reopen stopped release cleanly');
      }
      st.status = 'done'; st.by = 'graph'; st.exit = 0; st.startedAt = at; st.endedAt = at; st.ref = 'resumed isolated mid-release stop once';
      progress();
      log({ kind: 'rehearsal-resume', step: step.id, version: state.version, target: 'publish', ok: true });
    } catch (e) {
      st.status = 'failed'; st.exit = 1; st.startedAt ??= at; st.endedAt = at;
      st.warnings = [...(st.warnings ?? []), `rehearsal resume failed: ${String(e).slice(0, 200)}`];
      progress();
      log({ kind: 'rehearsal-resume-failed', step: step.id, error: String(e) });
    }
  }

  // 3. Ready steps → advisory checks → run (live) or would-run (shadow), under host caps. Repeat to a fixpoint so a gate
  //    that passes this tick releases its dependents in the same tick.
  const running = (host: GoldenHost) => steps.filter(s => s.host === host && state.steps[s.id]!.status === 'running').length;
  for (let changed = true; changed;) {
    changed = false;
    for (const step of steps) {
      const st = state.steps[step.id]!;
      if (st.status !== 'pending') continue;
      // The board flip is the 2b pass's alone; shadow only marks it would-run once publish is virtually through.
      if (step.inProcess) {
        if (mode === 'shadow' && !state.hardStop && ancestorsSatisfied(step)) {
          st.status = 'would-run'; st.wouldRunAt = at; progress(); changed = true; log({ kind: 'would-run', step: step.id, phase: step.phase, host: step.host, cmd: null });
        }
        continue;
      }
      // A non-critical stop (normal profile) waits for the quick-surgery switch: no cleanup (traffic-restore) before publish.
      if (state.hardStop) { if (!step.always || state.hardStop.noncritical) continue; }
      else {
        if (PART_STEPS.includes(step.id) && mode === 'live' && state.steps['desktop-win-sign']?.status === 'failed') {
          st.status = 'done'; st.by = 'graph(soft-fail)'; st.endedAt = at;
          st.warnings = [...(st.warnings ?? []), 'install part not published: Windows signing failed'];
          log({ kind: 'step-warn', step: step.id, reason: 'Windows signing failed' });
          if (step.id !== PART_BUILD) card(step.id, 'soft:install-parts', `[release graph warning · ${version}] Install part not published: Windows signing failed. App release continues.`);
          progress(); changed = true; continue;
        }
        // A waived, failed, or skipped upload is not evidence that the signed part exists.
        // Do this before the ancestor check: a failed upload cannot satisfy it.
        if (step.id === 'desktop-feed-publish' && mode === 'live' && installPartsMissing(state)) {
          st.status = 'skipped'; st.by = 'graph'; st.endedAt = at;
          st.warnings = [...(st.warnings ?? []), 'Windows feed held: install parts not published; previous download address retained'];
          log({ kind: 'desktop-blocked', step: step.id, prerequisite: 'install-parts', reason: 'install parts not published' });
          card(step.id, 'desktop-blocked', `[release graph · ${version}] Windows feed not published: install parts are missing. The previous download address remains. Repair, then: ${installPartsAgain(state)}; resume desktop-feed-publish.`);
          progress(); changed = true; continue;
        }
        if (!ancestorsSatisfied(step)) continue;
        if (PART_STEPS.includes(step.id) && mode === 'live') {
          const signed = state.steps['desktop-win-sign'];
          if (signed?.status !== 'done' || signed.by !== 'graph' || signed.exit !== 0) {
            st.status = 'done'; st.by = 'graph(soft-fail)'; st.endedAt = at;
            st.warnings = [...(st.warnings ?? []), 'install part not published: Windows signing not verified'];
            log({ kind: 'step-warn', step: step.id, reason: 'Windows signing not verified' });
            if (step.id !== PART_BUILD) card(step.id, 'soft:install-parts', `[release graph warning · ${version}] Install part not published: Windows signing not verified. App release continues.`);
            progress(); changed = true; continue;
          }
        }
        // A waived exit can unblock the rest of the release, never a signed feed.
        const desktop = desktopSteps(state.version).find(node => node.id === step.id);
        if (desktop && mode === 'live') {
          const early = desktopEarly(state.version);
          if (state.kind !== 'rehearsal' && desktopRequiresCliVersion(version) && (desktop.public || (!early && step.id === MAC_STEP))) {
            const cli = state.steps['cli-version'];
            if (cli?.status !== 'done' || cli.by !== 'graph' || cli.exit !== 0) {
              st.status = 'skipped'; st.by = 'graph'; st.endedAt = at;
              st.warnings = [...(st.warnings ?? []), 'desktop blocked: published CLI version not verified'];
              log({ kind: 'desktop-blocked', step: step.id, prerequisite: 'cli-version', reason: 'published CLI version not verified' });
              card(step.id, 'desktop-blocked', `[release graph · ${version}] ${step.id} blocked: published CLI version not verified. Fix, then resume cli-version.`);
              progress(); changed = true; continue;
            }
          }
          if (early && desktopLaneBusy(state, step.id)) continue;
          if (early && st.waitPid) { if (deps.alive(st.waitPid)) continue; delete st.waitPid; rmSync(join(logs, `${step.id}.rc`), { force: true }); }
          const last = !early && step.id === MAC_STEP && desktopRequiresCliVersion(version) ? 'cli-version'
            : early && step.id === 'desktop-feed-publish' ? 'desktop-win-feed-stage' : desktop.needs.at(-1)!;
          const need = !early && step.id === 'desktop-win-sign' && state.steps[last]?.deferredMacFailure ? byId.get(MAC_STEP)!.needs[0]! : last;
          const prior = state.steps[need]!;
          // DESKTOP-GATE-RESPECT-VERIFY-SOFTFAIL: verify is advisory — its soft-fail waiver or a hand mark passes the
          // desktop tail unless the verify receipt names a desktop hard cause (graphs/policies/release-desktop-steps.yaml).
          const publishStep = state.kind === 'rehearsal' ? state.steps.rehearsal : state.steps.publish;
          const gate = desktop.public ? desktopPublishGate(publishStep, readVerifyReceipt(logs), desktopPlan.verify_gate)
            : need === 'verify' ? desktopVerifyGate(prior, readVerifyReceipt(logs), desktopPlan.verify_gate) : null;
          const failed = prior.status === 'skipped' || (prior.exit != null && prior.exit !== 0 && !(early && isHandMark(prior)));
          if ((gate && !gate.pass) || (failed && (!gate || desktop.public))) {
            st.status = 'skipped'; st.by = 'graph'; st.endedAt = at;
            if (gate) rmSync(join(logs, DESKTOP_GATE_FILE), { force: true }); // a blocked verdict never leaves an old pass behind
            const reason = gate && !gate.pass ? gate.reason : `${need} ${prior.status === 'skipped' ? 'skipped' : `exited ${prior.exit}`}`;
            st.warnings = [...(st.warnings ?? []), `desktop blocked: ${reason}`];
            log({ kind: 'desktop-blocked', step: step.id, prerequisite: need, reason, ...(gate ? { basis: gate.basis } : {}) });
            // Never silent: one OP card at the root of the block (a chained skip below a skipped desktop step adds none).
            if ((gate && !gate.pass) || prior.status !== 'skipped') card(step.id, 'desktop-blocked', `[release graph · ${version}] desktop tail blocked at ${step.id}: ${reason} — Mac/Windows installers and the update feed are NOT published. Fix, then: eln release graph run ${version} --resume ${step.id}`);
            progress(); changed = true; continue;
          }
          if (gate) {
            try { mkdirSync(logs, { recursive: true }); writeDesktopGate(logs, version, gate); }
            catch (e) { log({ kind: 'desktop-gate-write-failed', step: step.id, error: String(e) }); continue; } // retried next tick
            if (gate.basis !== 'ok') log({ kind: 'desktop-gate-pass', step: step.id, prerequisite: need, basis: gate.basis, reason: gate.reason });
          }
        }
        const earliest = earliestStart(step, state.clock);
        if (earliest !== null && nowMs < earliest) continue;
      }
      // RELEASE-STEP-HEAL: a healed step waits out its retry time; a network retry also waits for the probe (give-up → its
      // normal failure path: the human card is the last rung).
      if (st.retryAfter && mode === 'live') {
        if (nowMs < Date.parse(st.retryAfter)) continue;
        if (st.retryClass === 'network' && deps.networkUp && !deps.networkUp()) {
          const since = Date.parse(st.netWaitSince ?? st.retryAfter);
          if (nowMs - since < heal.network.giveUpAfterMin * 60_000) {
            if (!st.warnings?.includes('network: waiting for the network probe')) { st.warnings = [...(st.warnings ?? []), 'network: waiting for the network probe']; log({ kind: 'heal-net-wait', step: step.id }); }
            continue;
          }
          log({ kind: 'heal-net-give-up', step: step.id, waitedMin: Math.round((nowMs - since) / 60_000) });
          st.status = 'failed'; st.exit = st.exit ?? -1; st.endedAt = at; delete st.retryAfter; progress();
          const netReason = `${step.id}: network did not come back within ${heal.network.giveUpAfterMin} min`;
          if (heldAlone(step.id)) holdDesktop(step.id, netReason);
          else if (step.hard) stop(step.id, 'graph', netReason);
          else { st.status = 'done'; st.by = 'graph(soft-fail)'; card(step.id, `soft:${step.id}`, `[release graph warning · ${version}] ${netReason} — waived and continuing.`); }
          changed = true; continue;
        }
        delete st.retryAfter;
      }
      st.readyAt ??= at;
      // RELEASE-CUT-TRIGGER-OWNER ③ — a cut already in place (hand cut) is the cut: adopt it, never a second worktree add.
      if (step.id === 'cut' && state.kind !== 'rehearsal' && !state.hardStop && deps.handCut) {
        let hc: HandCut | null = null;
        try { hc = deps.handCut(version, state); } catch (e) { stop(step.id, 'hand-cut', `hand cut verification failed: ${String(e)}`); break; }
        if (hc?.kind === 'reject') { stop(step.id, 'hand-cut', hc.reason); break; }
        if (hc?.kind === 'adopt') {
          if (mode === 'live') {
            const cutJson = join(dirname(state.prepDir), 'cut.json');
            if (!existsSync(cutJson)) { mkdirSync(dirname(cutJson), { recursive: true }); writeFileSync(cutJson, `${JSON.stringify({ sha: hc.sha })}\n`); }
          }
          st.status = 'done'; st.by = 'release-graph(adopt-hand-cut)'; st.ref = hc.ref; st.startedAt = at; st.endedAt = at;
          st.actualAt ??= at; st.actualEvidence ??= `hand cut adopted: ${hc.ref}`;
          progress(); changed = true;
          log({ kind: 'cut-adopted', step: step.id, sha: hc.sha, worktree: hc.worktree, reason: 'a cut is already in place for this version — adopted, no second cut' });
          continue;
        }
        if (hc?.kind === 'busy') {
          if (!st.handWaitCarded) {
            st.handWaitCarded = true;
            log({ kind: 'cut-wait-hand', step: step.id, worktree: hc.worktree, reason: hc.reason });
            card(step.id, 'cut-wait-hand', `[release graph · ${version}] cut waits: ${hc.reason} (${hc.worktree}). Finish the hand cut (cut.sha = worktree HEAD → adopted next tick), or remove the worktree so the graph cuts. No second cut is started.`);
          }
          continue;
        }
      }
      const misses: { check: Check; detail: string }[] = [];
      for (const check of state.hardStop ? [] : step.checks) {
        try {
          const r = await evaluatePredicate(check.predicate, deps.probes, { expand: x => x, sinceIso: state.createdAt });
          if (r.blocked) { stop(step.id, 'poll', `explicit NO-GO: ${r.blocked}`); break; }
          if (!r.met) misses.push({ check, detail: r.evidence });
        } catch (e) { misses.push({ check, detail: `could not measure (${String(e)})` }); }
      }
      // RELEASE-PRESIGNED-AUTO — no OP GO vote, but a CEO pre-signature whose signed conditions hold on this cut: that is the GO.
      const goMiss = misses.findIndex(({ check }) => check.id === 'op-go');
      let preauthFailure: string | undefined;
      if (!state.hardStop && goMiss >= 0 && deps.preAuthGo) {
        let pa: Awaited<ReturnType<NonNullable<ExecDeps['preAuthGo']>>>;
        try { pa = await deps.preAuthGo(version, state.profile ?? 'quick-surgery', { record: mode === 'live' }); }
        catch (e) { pa = { ok: false, reason: `preauth gate failed: ${String(e).slice(0, 200)}` }; }
        if (pa.ok) { misses.splice(goMiss, 1); log({ kind: 'preauth-go', step: step.id, id: pa.id, preauthMode: pa.mode, line: pa.line }); }
        else if (pa.reason) preauthFailure = `preauth: ${pa.reason}`;
      }
      if (!state.hardStop && strict) {
        const refusals = misses.filter(({ check }) => check.onMiss === 'strict')
          .map(({ check, detail }) => `${check.id}: ${detail}`);
        if (preauthFailure) refusals.push(preauthFailure);
        if (refusals.length) { stop(step.id, 'guard', `refused: ${refusals.join(' | ')}`, true); continue; }
      }
      const warnings = misses.map(({ check, detail }) => `${check.id}: ${detail} → waived: ${check.waive}`);
      if (preauthFailure) warnings.push(preauthFailure);
      if (state.hardStop && !step.always) { continue; }
      if (step.id === 'cut' && state.kind !== 'rehearsal') {
        // REHEARSAL-FAIL-STOPS-CUT: a product failure named on the rehearsal receipt holds the real cut. A fault of the
        // rehearsal mechanism warns and the cut proceeds. A signed waiver (one line in the release home) releases the hold.
        let receipt: unknown = null;
        try { receipt = deps.probes.readJson(rehearsalReceiptPath(version, deps.stateRoot)); } catch { receipt = null; }
        const verdict = rehearsalCutVerdict(
          receipt,
          (() => { try { return readFileSync(rehearsalWaiverPath(version, deps.stateRoot), 'utf8'); } catch { return null; } })(),
        );
        if (verdict.hold) {
          const reason = `rehearsal product failure at ${verdict.step} — real cut held until a fix or a signed waiver`;
          st.warnings = [...(st.warnings ?? []).filter(w => !w.startsWith('rehearsal product failure at ')), reason];
          log({ kind: 'rehearsal-hold', step: verdict.step ?? undefined, reason });
          stop(step.id, 'rehearsal', reason);
          continue;
        }
        if (verdict.warning) {
          warnings.push(verdict.warning);
          log({ kind: 'advisory', step: step.id, warnings: [verdict.warning] });
          card(step.id, 'adv:rehearsal-fault', `[release graph advisory · ${version}] ${verdict.warning} — continuing.`);
        }
        // DECISION-FENCE-AT-CUT: memory barrier before cut — every required seat must confirm decision epoch N.
        if (deps.checkDecisionFence) {
          let fence: CutFenceVerdict | null = null;
          try { fence = deps.checkDecisionFence(version, state); }
          catch (e) { log({ kind: 'decision-fence-error', step: step.id, error: String(e) }); }
          if (fence) {
            log({
              kind: 'decision-fence',
              step: step.id,
              ok: fence.ok,
              targetEpoch: fence.targetEpoch,
              currentEpoch: fence.currentEpoch,
              confirmed: fence.confirmed.map((c) => c.seat),
              unconfirmed: fence.unconfirmed.map((u) => u.seat),
            });
            if (!fence.ok && fence.warningCard) {
              if (st.fenceWarnedEpoch !== fence.targetEpoch) {
                st.fenceWarnedEpoch = fence.targetEpoch;
                st.warnings = [...(st.warnings ?? []), fence.warningCard.body];
                card(step.id, fence.warningCard.key, fence.warningCard.body);
              }
              continue;
            }
            log({ kind: 'decision-fence-pass', step: step.id, targetEpoch: fence.targetEpoch, confirmedCount: fence.confirmed.length });
          }
        }
      }
      if (warnings.length) { st.warnings = [...(st.warnings ?? []), ...warnings]; log({ kind: 'advisory', step: step.id, warnings }); card(step.id, `adv:${step.id}`, `[release graph advisory · ${version}] ${step.id}: ${warnings.join(' | ')} — continuing.`); }
      if (step.cmd === null) { st.status = 'done'; st.by = 'graph(gate)'; st.startedAt = at; st.endedAt = at; progress(); log({ kind: 'gate-passed', step: step.id }); changed = true; continue; }
      if (mode === 'shadow') {
        st.status = 'would-run'; st.wouldRunAt = at; progress(); changed = true;
        log({ kind: 'would-run', step: step.id, phase: step.phase, host: step.host, cmd: step.cmd });
        continue;
      }
      if (running(step.host) >= (GOLDEN_HOST_CAP[step.host] ?? 1)) { log({ kind: 'host-cap-wait', step: step.id, host: step.host }); continue; }
      let cmd = step.cmd;
      // Only the release graph supplies this journal; manual restore keeps its strict receipt requirement.
      if (step.id === 'traffic-restore') cmd = `export ELANOUS_RELEASE_RESTORE_LEDGER=${q(join(runDir(deps.stateRoot, version), 'ledger.jsonl'))}; ${cmd}`;
      // REHEARSAL-TAKES-THE-NAMED-COMMIT: a rehearsal of the tip says nothing about the commit customers get. Unnamed, it rehearses the tip as before.
      if (step.id === 'cut' && state.kind === 'rehearsal' && deps.cutCommit) {
        let from: import('./cut-commit.js').CutCommit;
        try { from = deps.cutCommit(now, state.version); } catch (e) { from = { wait: String(e).slice(0, 200) }; }
        if ('sha' in from && from.named) {
          cmd = cmd.replace(' origin/main && cd ', ` ${from.sha} && cd `);
          if (cmd === step.cmd) { stop(step.id, 'graph', 'the rehearsal cut command does not name its commit'); continue; }
          st.cutFrom = from.sha;
        }
        log({ kind: 'cut-from', step: step.id, rehearsal: true, ...('sha' in from ? { sha: from.named ? from.sha : from.tip, named: from.named ?? null, ...(from.passedOver ? { passedOver: from.passedOver } : {}) } : { sha: 'origin/main', named: null }) });
      }
      if (step.id === 'cut' && state.kind !== 'rehearsal' && deps.cutCommit) {
        let from: import('./cut-commit.js').CutCommit;
        try { from = deps.cutCommit(now, version); } catch (e) { from = { wait: `the measured commits cannot be read: ${String(e).slice(0, 200)}` }; }
        if ('wait' in from) {
          if (st.cutWaitCarded !== true) {
            st.cutWaitCarded = true; progress();
            log({ kind: 'cut-wait-measured', step: step.id, reason: from.wait });
            card(step.id, 'cut-wait-measured', `[release graph · ${version}] The cut waits: ${from.wait}. It starts by itself with the next such commit. The failure inbox has what is broken (main-web-build, main-desktop-build).`);
          }
          continue;
        }
        cmd = cmd.replace(' origin/main && cd ', ` ${from.sha} && cd `);
        if (cmd === step.cmd) { stop(step.id, 'graph', 'the cut command does not name its commit'); continue; }
        st.cutFrom = from.sha;
        log({ kind: 'cut-from', step: step.id, sha: from.sha, tip: from.tip, behind: from.behind, ...(from.newestGreen ? { newestGreen: from.newestGreen } : {}), ...(from.leftBehind?.length ? { leftBehind: from.leftBehind } : {}), ...(from.leftBehindError ? { leftBehindError: from.leftBehindError } : {}), ...(from.named ? { named: from.named } : {}), ...(from.passedOver ? { passedOver: from.passedOver } : {}) });
        if (from.behind > 0 || from.passedOver || from.leftBehind?.length || from.leftBehindError) {
          card(step.id, 'cut-from', `[release graph · ${version}] The cut takes ${from.named ? `the commit ${from.named.by} named` : 'the newest measured commit'} ${from.sha.slice(0, 12)}, ${from.behind} commits behind main (${from.tip.slice(0, 12)}).${from.passedOver ? ` Not the one that was named: ${from.passedOver}.` : ''}${formatLeftBehind(from)}`);
        }
      }
      mkdirSync(logs, { recursive: true });
      const logPath = join(logs, `${step.id}.log`); const rcPath = join(logs, `${step.id}.rc`);
      rmSync(rcPath, { force: true });
      if (desktopSteps(state.version).some(node => node.id === step.id)) rmSync(join(logs, `${step.id}.receipt.json`), { force: true });
      // DESKTOP-GATE-RESPECT-VERIFY-SOFTFAIL: invalidate stale receipts and verdicts on a new attempt.
      // From 0.4.27 each public step writes its own verdict, so keep a known hard failure until a fresh receipt replaces it.
      if (step.id === 'verify') {
        // A retry must not erase an already observed desktop hard failure before it writes a new receipt.
        const previous = readVerifyReceipt(logs);
        const preserveHardFailure = desktopEarly(state.version) && previous?.causes?.some(cause => desktopPlan.verify_gate.desktop_hard_causes.includes(cause));
        if (!preserveHardFailure) rmSync(join(logs, VERIFY_RECEIPT_FILE), { force: true });
        if (!desktopEarly(state.version)) rmSync(join(logs, DESKTOP_GATE_FILE), { force: true });
      }
      try {
        if (step.id === 'pregate') st.pregateAttemptHost = step.host;
        st.pid = deps.start(step, cmd, logPath, rcPath, join(logs, `${step.id}.security4`));
        if (step.held) st.held = step.held; else delete st.held;
        st.status = 'running'; st.startedAt = at; st.logSize = fileSize(logPath); st.lastOutputAt = at; st.stallWoken = false; progress(); changed = true;
        log({ kind: 'started', step: step.id, pid: st.pid, cmd, host: step.host });
      } catch (e) {
        st.status = 'failed'; st.exit = -1; st.endedAt = at; progress();
        log({ kind: 'start-failed', step: step.id, error: String(e) });
        if (step.id === 'cli-version') { st.status = 'done'; st.by = 'graph(soft-fail)'; }
        if (step.id === 'pregate') card(step.id, 'soft:pregate', `[release graph warning · ${version}] Pregate not run: could not start (${String(e)}).`);
        if (PART_STEPS.includes(step.id)) {
          st.status = 'done'; st.by = 'graph(soft-fail)';
          st.warnings = [...(st.warnings ?? []), 'install part publisher could not start'];
          card(step.id, `soft:${step.id}`, step.id === PART_BUILD ? `[release graph warning · ${version}] Install part builder could not start. The release goes on, and the part is made right after publication.` : `[release graph warning · ${version}] Install part publisher could not start. App release continues; check the release graph logs and retry install-parts.`);
        }
        if (heldAlone(step.id)) holdDesktop(step.id, `${step.id} could not start: ${String(e)}`, String(e));
        else if (step.id === MAC_STEP && step.hard && WINDOWS_STEPS.some(id => state.steps[id]?.status === 'pending')) {
          st.deferredMacFailure = { reason: `${step.id} could not start: ${String(e)}`, cause: String(e) };
          log({ kind: 'desktop-mac-stop-deferred', step: step.id, reason: st.deferredMacFailure.reason });
        }
        else if (step.hard) stop(step.id, 'graph', `${step.id} could not start: ${String(e)}`);
      }
    }
  }

  const mac = state.steps['desktop-build'];
  const held = heldDesktopSteps(state);
  if (mac?.status === 'failed' && mac.deferredMacFailure &&
      (held.size > 0 || ['done', 'skipped'].includes(state.steps['desktop-feed-publish']?.status ?? ''))) {
    stop('desktop-build', 'graph', mac.deferredMacFailure.reason, false, mac.deferredMacFailure.cause);
  }

  // 4. Phase clocks (advisory late cards).
  for (const step of state.hardStop ? [] : steps) {
    const st = state.steps[step.id]!;
    if (st.lateCarded || !st.readyAt || st.status !== 'running') continue;
    if (nowMs >= Date.parse(st.readyAt) + step.maxWaitMin * 60_000) {
      st.lateCarded = true;
      log({ kind: 'phase-late', step: step.id, phase: step.phase, readyAt: st.readyAt, maxWaitMin: step.maxWaitMin });
      card(step.id, `late:${step.id}`, `[release graph late · ${version}] ${step.phase} ${step.id} still running ${step.maxWaitMin}m after ready.`);
    }
  }
  const anyRunning = steps.some(s => state.steps[s.id]!.status === 'running');
  // A failed dev-bump still needs repair after traffic cleanup; keep the release open.
  const finished = state.hardStop
    ? state.hardStop.step !== 'dev-bump' && !state.hardStop.noncritical && !anyRunning
      && steps.filter(s => s.always).every(s => state.steps[s.id]!.status !== 'pending')
    : steps.every(s => ['done', 'skipped'].includes(state.steps[s.id]!.status) || (s.id === state.remeasureStep && state.steps[s.id]!.status === 'failed') || held.has(s.id) || (mode === 'shadow' && satisfied(state.steps[s.id]!, s, mode, nowMs)));
  if (state.hardStop?.step === 'dev-bump' || (state.hardStop?.step === 'publish' && state.hardStop.reason.startsWith('published release missing desktop assets:')) || steps.some(s => state.steps[s.id]?.status === 'failed' && state.steps[s.id]?.invalidDesktopReceipt && s.id !== state.remeasureStep)) {
    // Also correct persisted runs that were marked finished after traffic restore.
    state.done = false;
  } else if (finished && !state.done) {
    state.done = true; log({ kind: 'finished', hardStop: state.hardStop?.reason ?? null });
    if (state.kind === 'rehearsal' && mode === 'live') {
      const remeasured = state.remeasureStep;
      if (remeasured) {
        const result = state.steps[remeasured];
        // An unknown or rehearsal-infrastructure result cannot release an earlier product hold.
        const row = rehearsalReceiptRow(remeasured, result!, readTail(join(logs, `${remeasured}.log`), REHEARSAL_FAULT_TAIL_BYTES));
        if (row.fault !== 'product' && !(row.status === 'done' && row.exit === 0)) {
          result!.status = 'failed'; result!.exit = result!.exit || -1;
          result!.warnings = [...(result!.warnings ?? []), 'Remeasurement did not prove the product failure fixed'];
          // Ensure the receipt keeps the original product hold even if this attempt had a transport fault.
          result!.by = 'remeasure-unverified';
        }
      }
      const rows = steps.map(s => {
        const row = rehearsalReceiptRow(s.id, state.steps[s.id]!, readTail(join(logs, `${s.id}.log`), REHEARSAL_FAULT_TAIL_BYTES));
        return state.steps[s.id]!.by === 'remeasure-unverified' ? { ...row, fault: 'product' as const } : row;
      });
      const productFailures = rows.filter(r => r.fault === 'product').map(r => r.step);
      const rehearsalFaults = rows.filter(r => r.fault === 'rehearsal').map(r => r.step);
      const ok = !state.hardStop && rows.every(r => r.status === 'done' && r.warnings.length === 0 && r.fault === null);
      let cutSha: string | null = null;
      try { cutSha = readFileSync(join(dirname(state.prepDir), 'cut.sha'), 'utf8').trim() || null; } catch { /* no cut */ }
      const receipt = rehearsalReceiptPath(state.version, deps.stateRoot);
      mkdirSync(dirname(receipt), { recursive: true });
      // DESKTOP-SIX-LINES-REAL-APP: record the six measured lines the rehearsal graph itself
      // measured (build · sign on each system) and embed the honest table — every line the
      // rehearsal did not measure stays «못 잼» (no-machine or unmeasured) and blocks ready.
      const sixDir = sixLinesDirFor(releaseHome(state.version));
      for (const record of graphSixLineReceipts(state.steps, state.version, at)) writeSixLineReceipt(sixDir, record);
      const sixLines = renderSixLinesTable(readSixLinesTable(sixDir, state.version));
      writeFileSync(receipt, `${JSON.stringify({ version: state.version, kind: 'rehearsal', at, ok, cutSha, hardStop: state.hardStop?.reason ?? null, productFailures, rehearsalFaults, steps: rows, sixLines }, null, 1)}\n`);
      log({ kind: 'rehearsal-receipt', path: receipt, ok, productFailures, rehearsalFaults, sixLines, ...(remeasured ? { remeasured } : {}) });
      delete state.remeasureStep;
      let waiver: string | null = null;
      try { waiver = readFileSync(rehearsalWaiverPath(state.version, deps.stateRoot), 'utf8'); } catch { /* no waiver */ }
      if (rehearsalCutVerdict({ productFailures, rehearsalFaults }, waiver).hold) {
        const notices: PendingRehearsalNotice[] = [];
        for (const row of rows.filter(r => r.fault === 'product')) {
          const logPath = join(logs, `${row.step}.log`);
          const errorLine = rehearsalStepErrorLine(readTail(logPath, REHEARSAL_FAULT_TAIL_BYTES));
          const details = [...row.warnings, ...(errorLine ? [`cause: ${errorLine}`] : [])];
          notices.push({
            step: row.step,
            body: `[release rehearsal · ${version}] ${row.step} failed (exit ${row.exit ?? 'unknown'}${details.length ? `; ${details.join('; ')}` : ''}); the real cut will be blocked. See ${logPath} and receipt ${receipt}. Remeasure: eln release graph remeasure ${state.version} ${row.step}`,
          });
        }
        if (notices.length > 0) writePendingRehearsalNotices(deps.stateRoot, version, notices);
      }
    }
  }
  const pendingNotices = state.kind === 'rehearsal' && mode === 'live' ? readPendingRehearsalNotices(deps.stateRoot, version) : [];
  if (pendingNotices.length > 0) {
    let alreadyWoken: Set<string> | null = null;
    try {
      const entries = readLedger(deps.stateRoot, version);
      let lastFinishedIdx = -1;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i]?.kind === 'finished') { lastFinishedIdx = i; break; }
      }
      const sinceFinished = lastFinishedIdx >= 0 ? entries.slice(lastFinishedIdx + 1) : entries;
      alreadyWoken = new Set(sinceFinished.filter(e => e.kind === 'wake' && typeof e.step === 'string').map(e => e.step as string));
    } catch { /* A damaged journal must not suppress an owner notification. */ }
    const remaining: PendingRehearsalNotice[] = [];
    for (const notice of pendingNotices) {
      if (alreadyWoken?.has(notice.step)) { progress(); continue; }
      if (wake(notice.step, notice.body)) progress();
      else remaining.push(notice);
    }
    writePendingRehearsalNotices(deps.stateRoot, version, remaining);
  }
  saveRun(deps.stateRoot, state);
  if (mode === 'live' && state.kind !== 'rehearsal') {
    try { recordLandingWindow(deps.stateRoot, deps.planOptions?.repo ?? defaultRepoRoot(), state, now); }
    catch (error) { log({ kind: 'landing-window-unmeasured', reason: String(error) }); }
  }
  return { version, mode, events, done: !!state.done, hardStop: state.hardStop ?? null };
}

// ───────────────────────────── comparison ─────────────────────────────

export interface CompareRow { step: string; phase: Phase; status: StepStatus; graphAt: string | null; relActual: string | null; deltaMin: number | null; by: string | null; cmd: string | null; warnings: number }

/** «graph would-run vs REL actual» per step — the shadow-night deliverable. */
export function compareTable(state: RunState, opts?: PlanOptions): CompareRow[] {
  return stepsFor(state, opts).map(s => {
    const st = state.steps[s.id] ?? { status: 'pending' as const };
    const graphAt = st.wouldRunAt ?? st.startedAt ?? null;
    const delta = graphAt && st.actualAt ? Math.round((Date.parse(st.actualAt) - Date.parse(graphAt)) / 60_000) : null;
    return { step: s.id, phase: s.phase, status: st.status, graphAt, relActual: st.actualAt ?? null, deltaMin: delta, by: st.by ?? null, cmd: s.cmd, warnings: st.warnings?.length ?? 0 };
  });
}

// ───────────────────────────── defaults ─────────────────────────────

/** Admission requires the exact version. A recorded handoff keeps only the published run live under its successor. */
export function configuredMode(version: string, raw: unknown, state?: RunState): Mode {
  const g = (raw as { release?: { graph?: { mode?: unknown; version?: unknown } } } | null)?.release?.graph;
  if (g?.mode !== 'live') return 'shadow';
  if (g.version === version) return 'live';
  return state?.version === version && !state.done && state.kind !== 'rehearsal' && state.steps.publish?.status === 'done'
    && state.publishedSuccessor && state.publishedSuccessor === g.version ? 'live' : 'shadow';
}

const STEWARD_TO_STEP: Record<string, string> = {
  'schedule-row': 'schedule', rehearsal: 'rehearsal', cut: 'cut', gonogo: 'go', publish: 'publish',
  verify: 'verify', rail: 'rail', 'els-restart': 'els-restart',
};

/** KST «2026-11-26 04:00» (steward shadow format) → ISO. */
function stewardTime(s: string): string { const d = Date.parse(s.replace(' ', 'T') + ':00+09:00'); return Number.isNaN(d) ? s : new Date(d).toISOString(); }

/** Read-only detection: the steward shadow's `actual` table (REL-ABSORB-STEWARD) first, then cheap direct probes. */
export function defaultDetect(opts: { seatState: string; repo: string; run?: (cmd: string, args: string[]) => { status: number | null; stdout: string } }) {
  const run = opts.run ?? ((cmd: string, args: string[]) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 45_000 }); return { status: r.status, stdout: String(r.stdout ?? '') }; });
  const cache = new Map<string, { status: number | null; stdout: string }>();
  const once = (cmd: string, args: string[]) => { const k = [cmd, ...args].join(' '); if (!cache.has(k)) cache.set(k, run(cmd, args)); return cache.get(k)!; };
  return async (version: string, step: StepDef, state: RunState): Promise<Detected | null> => {
    const now = new Date().toISOString();
    try {
      const steward = JSON.parse(readFileSync(join(opts.seatState, 'REL', 'evidence', 'steward-shadow', 'state.json'), 'utf8')) as { actual?: Record<string, { at: string; evidence: string }> };
      for (const [k, a] of Object.entries(steward.actual ?? {})) {
        const [v, sid] = k.split(':');
        if (v === version && STEWARD_TO_STEP[sid!] === step.id && !(step.id === 'publish' && desktopEarly(version))) return { at: stewardTime(a.at), evidence: `steward-shadow: ${a.evidence}` };
      }
    } catch { /* steward not running → direct probes */ }
    switch (step.id) {
      case 'cut': case 'cut-push': { const r = once('git', ['-C', opts.repo, 'ls-remote', 'origin', `refs/heads/release/${version}`]); return r.status === 0 && r.stdout.trim() ? { at: now, evidence: `release/${version}=${r.stdout.split(/\s/)[0]!.slice(0, 12)}` } : null; }
      case 'prepare': return state.kind === 'rehearsal' || !existsSync(join(state.prepDir, 'release.json'))
        ? null
        : { at: now, evidence: `prepared: ${join(state.prepDir, 'release.json')}` };
      case 'publish': { const verifyDesktop = desktopEarly(version);
        // The asset list can change during repair; unlike immutable probes, never cache it across ticks.
        const r = run('gh', ['release', 'view', `v${version}`, '--repo', 'ElanvitalAI/elanous', '--json', verifyDesktop ? 'publishedAt,isDraft,assets' : 'publishedAt,isDraft']);
        if (r.status !== 0) return null; const j = JSON.parse(r.stdout) as { publishedAt?: string; isDraft?: boolean; assets?: Array<{ name?: string }> };
        if (!j.publishedAt || j.isDraft) return null;
        const required = [`Elanous-${version}-arm64.dmg`, `Elanous-${version}-windows-x64-setup.exe`];
        const missingDesktopAssets = verifyDesktop ? required.filter(name => !Array.isArray(j.assets) || !j.assets.some(asset => asset?.name === name)) : [];
        return { at: j.publishedAt, evidence: `GH v${version} published`, ...(missingDesktopAssets.length ? { missingDesktopAssets } : {}) }; }
      case 'npm': { const r = once('npm', ['view', `elanous@${version}`, 'version']); return r.status === 0 && r.stdout.trim() === version ? { at: now, evidence: `npm elanous@${version} visible` } : null; }
      case 'dev-bump': { const r = once('git', ['-C', opts.repo, 'show', 'origin/main:package.json']);
        if (r.status !== 0) return null; const pv = (JSON.parse(r.stdout) as { version?: string }).version ?? '';
        const [a, b, c] = version.split('.').map(Number); return pv === `${a}.${b}.${c! + 1}-dev.0` ? { at: now, evidence: `main package.json ${pv}` } : null; }
      default: return null;
    }
  };
}

/** SERVER-BUN-PIN: the kept Bun customers get (`.bun-version`). Our machine may run a newer one; what we ship is not made with it. */
function customerBunDirs(cwd: string, home: string): string[] {
  try {
    const dir = join(home, `.bun-${readFileSync(join(cwd, '.bun-version'), 'utf8').trim()}`);
    return existsSync(join(dir, 'bun')) ? [dir] : [];
  } catch { return []; }
}

export function defaultStart(cwd: string, shell = '/bin/zsh', home = homedir()) {
  return (_step: StepDef, cmd: string, logPath: string, rcPath: string, security4Path: string): number => {
    // The step runs exactly as REL's hand run: the tick's graph-runner context (ELANOUS_GRAPH_*) must not leak in — version-node
    // would otherwise read the tick's run input as its own graph context.
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('ELANOUS_GRAPH_')) delete env[key];
    // The tick runs from cron (PATH=/usr/bin:/bin): give the step the toolchain REL's shell has — this bun, the installed
    // elanous/eln/els shims, Homebrew (gh · npm · git).
    env.PATH = [...customerBunDirs(cwd, home), dirname(process.execPath), join(home, '.local', 'share', 'elanous', 'bin'), join(home, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', env.PATH ?? '/usr/bin:/bin'].join(':');
    env.ELANOUS_ACTOR = releaseChildActor();
    // Redirect before shell startup/parse. Archive the prior attempt so classifiers only see the current failure.
    if (existsSync(logPath)) renameSync(logPath, `${logPath}.${randomUUID()}`);
    const fd = openSync(logPath, 'w');
    appendFileSync(fd, `\n[release-node ${_step.id}] starting\n`);
    try {
      const child = spawn(shell, ['-c', `(${cmd}); rc=$?; printf '\n[release-node exit=%s]\n' "$rc"; printf '%s\n' "$rc" > ${q(rcPath)}; exit "$rc"`], { cwd, detached: true, stdio: ['ignore', fd, fd], env: { ...env, ELANOUS_TRACK: process.env.ELANOUS_TRACK ?? 'REL', [SECURITY4_ENV]: security4Path, [RELEASE_STEP_RECEIPT_ENV]: join(dirname(rcPath), `${_step.id}.receipt.json`) } });
      child.on('error', error => {
        appendFileSync(logPath, `[release-node spawn-error] ${error.message}\n`);
        writeFileSync(rcPath, '-1\n');
      });
      child.unref();
      if (!child.pid) throw new Error('spawn returned no pid');
      return child.pid;
    } finally { closeSync(fd); }
  };
}

export function pidAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
