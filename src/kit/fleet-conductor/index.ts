import { brainAlarmPolicy, type BrainAlarmPolicy } from './brain-alarm.js';
import { outcomeStopPolicy, type OutcomeStopPolicy } from './outcome-stop.js';
import { lendPolicyOf, type LendPolicy } from './lend-policy.js';
import { walkLine } from '../run-table/walks.js';
import { implementAbortClass } from '../../self-implement/implement-budget.js';
import { atLeast } from '../../worker/work-limits.js';
import { readResidence, type ResidenceReceipt } from '../../worker/residence.js';
import type { SchedulerInput } from './subagent-scheduler.js';
import type { NamesPolicy } from './goal-names.js';
import { CAPSULE_MERGE_LIMIT_MS, capsuleBaseSyncPolicy } from '../../worker/fleet-child-harness-worktree.js';
import { boardFirst, namedFirst, readShare, stageOrder, type BoardFirst, type StageShare } from './stage-share.js';
import { classifyCapsuleStage, type CapsuleCode } from '../../worker/capsule-stage.js';
import { failureHead } from '../../worker/last-answer.js';
// FLEET-CONDUCTOR-AS-ELAN (0.4.5 P0 · 대표 12-04) — the fleet conductor's pure verbs (no I/O). The graph
// graphs/triggers/fleet-conductor.yaml runs them through its code nodes (./graph-nodes.ts); every number and every word they
// match on is graphs/policies/fleet-conductor.yaml.
//
// S: a Claude subagent conducted the build fleet from scratch scripts — plannext.py (board → goals) · launch.sh / relaunch.sh
//    (fleet batch on a host · retry on 0 slots) · parse.py / harvest.sh (envelopes → CHILD_RESULT → proof rows → pregate
//    queue) · pgq.sh (light pregate) · onpass.sh / setproof.sh (LIGHT_PASS → ready at the same head → board evidence line).
// C: it handed over every 30–60 min and the logic lived nowhere a reviewer or a sim could reach.
// Q: which parts are pure decisions a scene can pin with literals?
// A: these verbs — candidate pick · route · template fill · goal contract · batch-out parse · envelope harvest · failure class ·
//    pregate verdict · next pregate host · evidence line. The graph nodes only move files and call ports around them.
//
// 세 얼굴: 관측 = each verb returns the reason with the value (route.why · verify errors · failure class) / 판단 근거 = the policy
//          (no constant here) / 수복과 인계 = an unknown failure class or an unparseable batch output is `human`, never a guess.
import { loadReadinessContract } from '../host-readiness/contract.js';
import { bodyRoom, loadFleetPoolPolicy, type BodyFact } from '../../worker/fleet-pool.js';
import { loadHostLayout, resolveHostRef, type HostLayout } from '../../worker/host-layout.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import { parse as parseYaml } from 'yaml';
import { resolveBoardTokensLive } from '../../release-loop/release-line.js';
import { contractDocumentBlock, contractFromDocument, parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { repairCellContract } from '../../land-graph/repair-cell.js';
import type { AgainPolicy } from './start-limit.js';
import type { SameCausePolicy } from './tries.js';
import type { PrereqPolicy } from './goal-prereq.js';
import { parseForeignPrPolicy, type ForeignPrPolicy } from './foreign-pr.js';

export type GoalKind = string;
export type Route = 'goal' | 'decompose' | 'human';
/** `repair` (FLEET-SALVAGE-TO-REPAIR): the failure left an open PR (the class match's first group = its number) — the goal hands its
 *  work to a repair goal on that PR (the repair kind's id) instead of a person's card · no number in the summary = a person's card. */
export type FailureAction = 'retry' | 'organ' | 'human' | 'next' | 'repair';

export interface BoardItem extends SchedulerInput {
  readonly source?: string | null;
  readonly body?: string | null;
  readonly id: string;
  readonly title?: string | null;
  readonly status?: string | null;
  readonly priority?: string | null;
  readonly doneCriterion?: string | null;
  /** the seat that owns the cell (a coordinator · a hand · `OP/claude`) */
  readonly owner?: string | null;
  /** the hand that holds the cell right now (a claim) */
  readonly writer?: { readonly seat?: string; readonly at?: string } | null;
  /** FLEET-SKIP-CLAIMED-CELLS: the cell's current claim from the checklist claim ledger (who · when) — the live board reader
   *  attaches it (src/kit/cell-busy claimsFromHistory) · absent = unknown */
  readonly claim?: { readonly seat: string; readonly at: string; readonly by: string } | null;
  /** the cell's evidence text (`pr:N` names the cell's own PR) */
  readonly evidence?: string | null;
  readonly dispatchKind?: string | null;
  readonly disposition?: string | null;
  /** FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the cell's goal-contract@1 (the cell door's core-edge-proof) — the goal carries it as
   *  its `## CONTRACT` block, because `eln mission run` / `eln fleet batch` refuse a goal without one at launch */
  readonly contract?: unknown;
  /** ROSTER-SUPPLY-FOLLOW-RANK: cells that must be green/done first (this board or another version) */
  readonly predecessors?: readonly string[] | null;
}

export interface Candidate extends SchedulerInput {
  readonly repairKey?: string;
  readonly split?: { parent: string; files: string[]; text: string };
  /** ROSTER-SUPPLY-FOLLOW-RANK: the cell's place on OP's roster (lifted · 0 = first) — the goal row keeps it so write ⊕ place keep the
   *  roster order · absent = unranked */
  readonly rosterRank?: number;
  readonly id: string;
  readonly version: string;
  readonly priority: string;
  readonly title: string;
  readonly done: string;
  readonly kind: GoalKind;
  readonly world: string;
  /** Board-declared scope for this goal. */
  readonly scenesOnly?: true;
  /** the cell's complete goal-contract@1 · absent = the cell has none (the verify node refuses the goal — never a launch) */
  readonly contract?: GoalContract;
}

export interface RouteRule { readonly route: Route; readonly id?: RegExp; readonly text?: RegExp; readonly why: string }
export type FailureOutcome = 'preflight' | 'brain' | 'worktree' | 'agent-fail' | 'timeout';
export interface FailureClassRule { readonly outcome?: FailureOutcome; readonly cls: string; readonly match: RegExp; readonly action: FailureAction; readonly organ: string | null;
  /** CARDED-NO-PR-RECARD: `judge` = before the retry, a main commit naming the cell hands it to the judge butler's path (that PR as
   *  the cell's evidence · the goal ends · never done) — only a cell main does not name is re-authored */
  readonly onMain?: 'judge';
  /** CARDED-NO-PR-RECARD: the retry leaves the host it failed on (its account / brain pin) — the next placement takes another */
  readonly avoidHost?: boolean }

export interface FleetConductorPolicy {
  readonly repair: { readonly factsKeptMax: number };
  readonly sceneFollowup: { readonly readMaxPerHarvest: number; readonly unreadRetryMin: number };
  readonly pregateFailureNodeId?: string;
  readonly board: {
    /** future boards read after the working board (release line order · the same walk `eln work next` uses) */
    readonly lookahead: number;
    /** hard ceiling on goals one tick writes, whatever the deficit says */
    readonly goalsPerTickMax: number;
    /** DSP-KPI-PICKABLE-HONEST: ended goals' PRs confirmed (one gh view each · cached for good) per tick · 0 = none */
    readonly confirmClosedPerTick: number;
    /** DSP-KPI-PICKABLE-HONEST: ended rows kept per retaken cell (newest first) */
    readonly retakenHistoryMax: number;
    /** the throughput controller's lands-per-hour row older than this = unmeasured (room decides alone) */
    readonly throughputFreshMin: number;
    /** cell fields that say «not for a fleet capsule» (owner · claim · dispatch kind · disposition) — never a cell id list */
    readonly eligible: {
      readonly dispatchKinds: readonly string[];
      readonly unsetDispatchKind: boolean;
      readonly skipOwner: RegExp | null;
      readonly skipDispositions: readonly string[];
      readonly claimFreshMin: number;
    };
    readonly setArgv: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly timeoutSec: number;
    readonly priorities: readonly string[];
    readonly statuses: readonly string[];
    /** id prefixes of follow-up work, placed after the release line's own cells */ readonly followUpPrefixes: readonly string[];
    /** ids of goals that repair main as a whole: before every other goal, outside the limits for single red tests */ readonly mainBrokenIds: readonly RegExp[];
    /** BOARD-FIRST: cells that stand first among new work, and how much of it they may hold */ readonly first?: BoardFirst; /** ASKED-GOAL-TERMS */ readonly askMinutesMax?: number;
    /** ASKS-KEEP-TO-SHARE: how much of the running new work asked goals may hold while other new work waits */ readonly askShare?: number;
    /** OWN-REPAIR-FIRST: how many repairs the owner ordered in the own chat may go first at once */ readonly ownRepairsMax?: number;
    /** MEASURE-COUNTS-AS-ROSTER: how much of it goals that measure roster cells may hold while other new work waits */ readonly measureShare?: number; /** the least that goals to build hold while one of them waits */ readonly buildShareMin?: number;
    /** id prefixes held until their cause is known · empty while the switch is off */ readonly causeFirst: readonly string[]; /** how many of them that name a file or an error may be in the line at once */ readonly causeFirstAtOnce?: number;
    readonly evidenceMarker: string;
    readonly skip: readonly string[];
    /** `repairsPr` = the id ends with the number of the open PR this kind repairs (the capsule works on that PR's branch). */
    readonly kinds: readonly { readonly prefix: string; readonly kind: GoalKind; readonly repairsPr: boolean }[];
    readonly defaultKind: GoalKind;
    readonly worlds: readonly (readonly [string, string])[];
    readonly defaultWorld: string;
    /** ROSTER-SUPPLY-FOLLOW-RANK — OP's roster (`eln work roster`) leads the pick: ranked cells (and their open predecessors,
     *  lifted to just before them) before priority · a cell with an open predecessor is not goaled · the top ranked cells no path
     *  can take are named on a `roster-blocked` row · a top ranked cell carded/failed without a PR goes back once (revive). null =
     *  no roster section (priority-only pick, the pre-roster conductor). */
    readonly roster: {
      readonly follow: boolean;
      readonly predecessorGate: boolean;
      readonly blockedTop: number;
      readonly reviveTop: number;
      readonly reviveAfterH: number;
      readonly reviveMax: number;
    } | null;
  };
  readonly route: { readonly rules: readonly RouteRule[]; readonly default: Route };
  readonly cards: { readonly from: string; readonly to: string };
  readonly harvestFunnel: { readonly recountHours: number; readonly keepHours: number };
  /** ended-batches.ts: 0 = every batch stays in the ledger */ readonly ledger?: { readonly endedBatchHours: number };
  readonly write: { readonly role: string; readonly instruction: string; readonly perTick: number; readonly concurrency: number; readonly brainTimeoutSec: number; readonly factsMaxChars: number; readonly decisionsMax: number; readonly names: NamesPolicy; readonly oldStep: { readonly starts: string; readonly says: string } };
  readonly verify: { readonly mustContain: readonly string[]; readonly rejected: { readonly after: number; readonly windowHours: number; readonly owner: string; readonly severity: string } };
  readonly placement: {
    readonly purpose: string;
    readonly batchGoalsUnmeasured: number;
    readonly retryMax: number;
    readonly account: {
      readonly env: string; readonly use: string; readonly provider: string;
      /** SPOT-IMPLEMENT-ROLE: a preemptible host (resource fact `preemptible`) never gets the codex pin — the same llm-accounts route
       *  is asked for `provider` there and the capsule's brain rides `providerEnv` ⊕ `modelEnv` (the key arrives by `eln secret lease`). */
      readonly preemptible: { readonly provider: string; readonly providerEnv: string; readonly modelEnv: string; readonly fallbackProvider?: string };
    };
    /** the host's fleet checkout (`~/…` = under the remote $HOME) — made on first launch when missing */
    readonly remoteRepo: string;
    /** cloned when the host has no HQ bare repository (resource-facts DEFAULT_HQ_REPO_SEGMENTS) to take a worktree of */
    readonly repoUrl: string;
    /** a launch that failed moves to the next host; no new host is started past this many seconds of the place node */
    readonly placeBudgetSec: number;
    /** what a pass reads before its first start may take this long; the budget above counts from that start */
    readonly prepMaxSec: number;
    /** A load reading older than this is taken again on that host before a start there. */
    readonly loadMaxAgeMin: number;
    /** a cap or a freeze that cannot be read any more counts as read last for this many minutes */
    readonly lastReadMaxMin: number;
    /** one goal per failure cause: how long an open PR of the first one holds the others */
    readonly sameFailureWaitHours: number;
    /** new work waits this long for an open PR that changes the same files */
    readonly openPrHoldsFilesHours: number;
    readonly lightAgainHours: number;
    /** CLASH-IS-ITS-OWN-CAUSE: how many conflicts with main are repaired at once */
    readonly clashRepairsMax: number;
    /** A repair with a clear review that waits longer than this is named in the round */
    readonly clearRepairWaitsH: number;
    /** AGAIN-NEEDS-A-CAUSE (start-limit.ts) */
    readonly again: AgainPolicy;
    readonly sameCause: SameCausePolicy;
    /** SPOT-HAND-FLEET-BODY: on a spot, batch room may follow RAM (÷ spotGibPerBatch) when that exceeds the CPU room. */
    readonly spotGibPerBatch: number;
    /** FLEET-HOST-MULTI-BATCH: placed batches one host runs at once — min(hostBatchesMax, ⌊ncpu ÷ hostCoresPerBatch⌋), ≥ 1 */
    readonly hostBatchesMax: number;
    readonly hostCoresPerBatch: number;
    readonly remoteWork: string;
    readonly sshArgv: readonly string[];
    readonly scpArgv: readonly string[];
    readonly launchTimeoutSec: number;
    /** PREPARED-AFTER-THE-PLACE-IS-TAKEN: how long the fetching of saved work and the check of the texts may take for one start · 0 = both are done while the ledger is held */
    readonly launchPrepareSec: number;
    readonly launchConcurrency: number;
    readonly repairStartsMax: number;
    readonly repairSizeConcurrency: number;
    readonly readTimeoutSec: number;
    /** HARVEST-READS-AHEAD: questions one host answers at the same time · no new question after this long */
    readonly readAhead: { readonly perHost: number; readonly budgetSec: number };
    readonly spawnMaxBufferBytes: number;
    /** FLEET-SPOT-IDLE-LOST-BATCH: a placed batch whose host left the route purpose (a reclaimed spot) and is older than this is lost —
     *  its goals are placed again without an attempt and its host is never read again */
    readonly lostAfterMin: number;
    /** BODY-LEASE: a body stops itself after stopMin without a renewal; its goal moves after moveMin, or oldBuildMin for a build that does not obey the mark */
    readonly bodyLease: { readonly stopMin: number; readonly moveMin: number; readonly oldBuildMin: number };
    /** FLEET-BATCH-LIVENESS: harvest ticks in a row a host may not answer before its batch is lost */
    readonly unreachableTicks: number;
    /** FLEET-ROOM-EXCLUDE-STUCK: a place-stuck list older than this (a few place ticks) no longer counts — the goals take room again */
    readonly stuckTtlMin: number;
    /** LAUNCH-WAIT: a goal says why it was not launched after sayAfterMin; at most firstMax goals somebody waits for go first at a time */
    readonly launchWait: { readonly sayAfterMin: number; readonly firstMax: number };
    readonly roomWait: { readonly windowMs: number; readonly gapMs: number };
    /** BODY-WRAP-SHIP: seconds for one host's «which bodies ended» read (the minute node) */
    readonly endedReadSec: number;
    /** FLEET-CANDIDATES-TRUTH: hold code → the owner who clears it and that owner's door */
    readonly holdOwners: Readonly<Record<string, { readonly owner: string; readonly door: string }>>;
  };
  /** SPOT-SHIP-VIA-HQ: a preemptible host's capsule never pushes or opens a PR — HQ fetches its branch, pushes it, opens the draft PR */
  readonly ship: {
    readonly env: Readonly<Record<string, string>>;
    /** group 1 = the branch to ship (first match on the envelope summary) */
    readonly branchLines: readonly RegExp[];
    /** a refused mission shipment: 1 = branch, 2 = checkout on its host */
    readonly refusedLine: RegExp;
    readonly goalRewrite: readonly { readonly match: RegExp; readonly replace: string }[];
    /** Extra goal lines rewritten on a host whose readiness probe got no type-check slot (CAPSULE-REMOTE-TYPECHECK). */
    readonly noTypecheckEnv: Readonly<Record<string, string>>;
    readonly noTypecheckRewrite: readonly { readonly match: RegExp; readonly replace: string }[];
    readonly cwd: string;
    readonly gitSsh: string;
    /** The most that HQ sends to a host for one light repair */ readonly repairSeedMaxBytes: number;
    /** How long a conflict waits for a host whose main shows it */ readonly repairMainWaitMin: number;
    readonly fetchRefPrefix: string;
    readonly remote: string;
    readonly base: string;
    readonly labels: readonly string[];
    readonly titlePrefix: string;
    /** A ship failure of HQ itself (no `gh`, login lost, disk): never a try of the goal · the owner is told */
    readonly hqFault: { readonly owner: string; readonly patterns: readonly RegExp[]; readonly prAbsent: RegExp; readonly readWaitMin: number };
    readonly retryMax: number;
    readonly timeoutSec: number;
    /** FLEET-SPOT-IDLE-LOST-BATCH: no new ship starts past this many seconds of the harvest node (the rest ship next tick) */
    readonly budgetSec: number;
    readonly concurrency: number;
    readonly loopSec: number;
    readonly everySec: number;
    readonly ticketStaleSec: number;
    readonly retryWaitSec: number;
    /** FLEET-GATE-IN-A-MINUTE: how often the ship loop looks at the gates, and about how long one look holds the ledger */
    readonly gateEverySec: number;
    readonly gateHoldSec: number;
  };
  /** recardPerTick: carded goals the current classes re-route per tick (FLEET-UNCLASSIFIED-RECLASSIFY) */
  readonly autopsy: { readonly causeUnnamedRetryHours: number; readonly classes: readonly FailureClassRule[]; readonly defaultAction: FailureAction; readonly recardPerTick: number; /** CARDED-NO-PR-RECARD: main subjects an on_main class reads */ readonly onMainScan: number; readonly splitWhenSpent: readonly string[]; readonly splitNow: readonly string[]; /** FLEET-GOAL-PREREQ-GATE · absent = off */ readonly prerequisite?: PrereqPolicy;
    /** REAUTHOR-INHERITS-GOAL-CONTRACT: autopsy.reauthor_max — re-authorings (recard · rewrite_on_retry) one goal row (one cell · one
     *  LAND-REPAIR PR) gets in total. Cumulative: a revive or a new head never resets it · spent = a card. Absent = unbounded. */
    readonly reauthorMax?: number;
    /** CUT-BODY-GOES-ON: bodies that may go on with a cut body's work before the goal becomes a repair item. Absent = nobody goes on. */
    readonly takeoverMax?: number;
    readonly findingMaxChars?: number };
  /** FLEET-INFRA-FAILURE-NO-ATTEMPT: a capsule that died of its host (disk full · git spawn · ssh) is a host failure, not a goal
   *  failure — it never spends `placement.retry_max`, the host leaves placement for `hostCooldownMin`, the goal is placed again
   *  (at most `requeueMax` such re-places, then one card). */
  readonly infraFailure: { readonly patterns: readonly RegExp[]; readonly noHoldPatterns: readonly RegExp[]; readonly legacyTrySegment: RegExp; readonly hostCooldownMin: number; readonly requeueMax: number };
  /** BODY-ENVIRONMENT-ERROR: what counts as a body without a working environment, and how long that body then rests */
  readonly environment: { readonly patterns: readonly RegExp[]; readonly burstGoals: number; readonly burstMinutes: number; readonly holdMin: number };
  /** LAUNCH-REFUSED-REWRITE: autopsy.rewrite_on_retry — retry classes whose goal text itself was refused → retried from `routed`
   *  (rewritten), not `verified` */
  readonly autopsyRewriteOnRetry: readonly string[];
  readonly pregate: {
    readonly purpose: string;
    readonly script: string;
    readonly cwd: string;
    readonly timeoutSec: number;
    readonly timeoutExit: number;
    readonly requeueExits: readonly number[];
    readonly requeueMax: number;
    readonly passStatus: string;
    readonly redStatus: string;
    /** FLEET-PREGATE-MERGED-IS-DONE: the pregate's «PR not open» line (group 1 = the PR state) and the states that mean done */
    readonly notOpen: RegExp;
    readonly doneStates: readonly string[];
    /** FLEET-PREGATE-RED-REPAIR-CHECKLIST-ELAN: which board kind a pregate row's version names (first match) — the repair cell goes through that kind's writer */
    readonly repairBoards: readonly { readonly kind: string; readonly version: RegExp }[];
  };
  /** FLEET-YIELD-CAPACITY: free hand hosts 0 while goals wait under the land target → one capacity ask on the spot path */
  readonly capacity: { readonly ask: { readonly maxExtra: number; readonly ttlMin: number } };
  /** FLEET-YIELD-MIX: under the land target this share of each batch (and of the waiting queue) is new board cells, never all repairs */
  readonly mix: { readonly featureShare: number; /** how much of the repairs at work goes to the ones that waited longest */ readonly oldestRepairShare?: number; readonly stageShare?: StageShare };
  readonly pass: { readonly evidenceLine: string };
  readonly notify: { readonly from: string; readonly to: string };
  readonly lock: { readonly staleMin: number; /** the longest a ledger node waits for its turn (turn.ts) */ readonly turnWaitSec: number; /** THE-TURN-GOES-IN-ORDER: the one that waits longest goes next */ readonly turnInOrder: boolean };
  readonly brainAlarm?: BrainAlarmPolicy;
  readonly outcomeStop?: OutcomeStopPolicy;
  readonly breaker: { readonly window: number; readonly failRatio: number };
  /** FLEET-PLACE-IN-TWO-MINUTES (refill.ts) */
  readonly move: import('./spot-move.js').MovePolicy;
  readonly refill: { readonly loopSec: number; readonly everySec: number; readonly roomSec: number; readonly placeBudgetSec: number; readonly otherShare: number; readonly turnWaitSec: number; readonly launchWaitSec: number; readonly leavingSec: number; readonly leaseSec: number; readonly probeTimeoutSec: number; readonly probeMaxWaitSec: number; readonly jobsSec: number; readonly aheadWaitSec: number; readonly aheadSide: number; readonly openPrsMaxAgeSec: number };
  /** GRID-CAPTAIN-BORROWS-RESIDENCES: how long a seat is lent at a time, and how many */
  readonly grid: { readonly seatMin: number; readonly captainShare: number; readonly allShare: number; readonly residencePlaces: number; readonly lend: LendPolicy };
  /** FLEET-YIELD-KPI: the implement funnel the report node writes for the owner's KPI (agent home `home` · file `file`) */
  readonly missionDoor: { readonly probeTimeoutSec: number; readonly launchWaitSec: number; readonly depsTimeoutSec: number; readonly fetchTimeoutSec: number; readonly historyDays: number; readonly leaseArgv: readonly string[] };
  readonly yield: { readonly windowMin: number; readonly prWindowMin: number; readonly shortWindowMin: number; readonly explorationShare: number; readonly capsuleShare: number; readonly capsuleRamp: CapsuleRampPolicy; readonly subagentShare: number; readonly heavyRepairMax: number; readonly subagentHardEvery: number; readonly subagentHardMax: number; readonly subagentCodeMax: number; readonly subagentBatchMax: number; readonly spotSubagentFirst: boolean; readonly spotBatchMax: number; readonly subagentHostMax: number; readonly subagentBrainMax: number; readonly subagentKinds: readonly string[]; readonly flipMargin: number; readonly noReplyMin: number; readonly maxSilentMissions: number; readonly missionDeadlineMin: number; readonly missionRelay: boolean; readonly relayMissionsMax: number; readonly forcedCapsule: boolean; readonly home: string; readonly file: string };
  readonly milestones: MilestonesPolicy;
  readonly templates: Readonly<Record<string, string>>;
  /** FLEET-NO-PUSH-FOREIGN-PR: who may push to a repaired PR's branch (src/kit/fleet-conductor/foreign-pr.ts) */
  readonly foreignPr: ForeignPrPolicy;
}

/** FLEET-CAPSULE-SHARE-RAMP-KEYS: fleet-conductor.yaml yield.capsule_ramp (thresholds are ops-value keys · rungs stay YAML). */
export interface CapsuleRampPolicy { readonly rungs: readonly number[]; readonly raiseRatio: number; readonly lowerRatio: number; readonly minGoals: number }
export type MilestoneSource = 'yield' | 'fleet_lead' | 'throughput';
export type MilestoneOp = 'at_least' | 'at_most';
export type MilestoneStatus = 'met' | 'not met' | 'not measured';

export interface MilestoneSpec {
  readonly id: string;
  readonly source: MilestoneSource;
  readonly metric: string;
  readonly op: MilestoneOp;
  readonly target: number;
  readonly whenMet: string;
  readonly whenNotMet: string;
  readonly whenNotMeasured: string;
}

export interface MilestonesPolicy {
  readonly freshMin: number;
  readonly ledgerFile: string;
  readonly lastFile: string;
  readonly items: readonly MilestoneSpec[];
}

export interface MilestoneJudgementItem {
  readonly id: string;
  readonly source: MilestoneSource;
  readonly metric: string;
  readonly op: MilestoneOp;
  readonly target: number;
  readonly measured: number | null;
  readonly status: MilestoneStatus;
  readonly nextAction: string;
  readonly reason: string;
}

export interface FleetMilestoneJudgement {
  readonly schema: 1;
  readonly hour: string;
  readonly at: string;
  readonly run: string;
  readonly judge: 'fleet-conductor';
  readonly claudeUsed: false;
  readonly summary: {
    readonly met: number;
    readonly notMet: number;
    readonly notMeasured: number;
  };
  readonly milestones: readonly MilestoneJudgementItem[];
}

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
function rec(v: unknown, at: string): Rec { if (!isRec(v)) throw new Error(`fleet-conductor policy: ${at} must be a mapping`); return v; }
function str(d: Rec, k: string, at: string): string {
  const v = d[k]; if (typeof v !== 'string' || !v) throw new Error(`fleet-conductor policy: ${at}.${k} must be a non-empty string`); return v;
}
function rosterOf(raw: unknown): FleetConductorPolicy['board']['roster'] {
  if (raw === undefined || raw === null) return null;
  const r = rec(raw, 'board.roster');
  const flag = (k: string): boolean => { if (typeof r[k] !== 'boolean') throw new Error(`fleet-conductor policy: board.roster.${k} must be true or false`); return r[k] as boolean; };
  return { follow: flag('follow'), predecessorGate: flag('predecessor_gate'), blockedTop: num(r, 'blocked_top', 'board.roster', false),
    reviveTop: num(r, 'revive_top', 'board.roster', false), reviveAfterH: num(r, 'revive_after_h', 'board.roster', false), reviveMax: num(r, 'revive_max', 'board.roster', false) };
}
function prereqPolicyOf(p: Rec): PrereqPolicy {
  const at = 'autopsy.prerequisite';
  return { patterns: strs(p, 'patterns', at).map((x) => re(`(?i)${x}`, `${at}.patterns`)), newIdSegmentsMin: num(p, 'new_id_segments_min', at), to: str(p, 'to', at),
    ...(p.cause_wait_hours === undefined ? {} : { causeWaitHours: num(p, 'cause_wait_hours', at) }) };
}
function num(d: Rec, k: string, at: string, positive = true): number {
  const v = d[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (positive && v === 0)) throw new Error(`fleet-conductor policy: ${at}.${k} must be a ${positive ? 'positive' : 'non-negative'} number`);
  return v;
}
function strs(d: Rec, k: string, at: string, allowEmpty = false): string[] {
  const v = d[k];
  if (!Array.isArray(v) || (!allowEmpty && v.length === 0) || v.some(x => typeof x !== 'string' || !x)) throw new Error(`fleet-conductor policy: ${at}.${k} must be a ${allowEmpty ? '' : 'non-empty '}string list`);
  return v as string[];
}
function re(v: unknown, at: string): RegExp {
  if (typeof v !== 'string' || !v) throw new Error(`fleet-conductor policy: ${at} must be a regex string`);
  // a leading (?i) is the YAML way to say «case-insensitive» (JS has no inline flag)
  const ci = v.startsWith('(?i)');
  try { return new RegExp(ci ? v.slice(4) : v, ci ? 'iu' : 'u'); } catch (e) { throw new Error(`fleet-conductor policy: ${at}: ${(e as Error).message}`); }
}
const ROUTES: readonly Route[] = ['goal', 'decompose', 'human'];
function eligibleOf(e: Rec): FleetConductorPolicy['board']['eligible'] {
  if (typeof e.unset_dispatch_kind !== 'boolean') throw new Error('fleet-conductor policy: board.eligible.unset_dispatch_kind must be true or false');
  return {
    dispatchKinds: strs(e, 'dispatch_kinds', 'board.eligible'), unsetDispatchKind: e.unset_dispatch_kind,
    skipOwner: e.skip_owner === undefined || e.skip_owner === null ? null : re(e.skip_owner, 'board.eligible.skip_owner'),
    skipDispositions: strs(e, 'skip_dispositions', 'board.eligible', true), claimFreshMin: num(e, 'claim_fresh_min', 'board.eligible'),
  };
}
const ACTIONS: readonly FailureAction[] = ['retry', 'organ', 'human', 'next', 'repair'];

/** `layout` = the host layout `{host: kind}` paths resolve through (graphs/policies/elan-workdir.yaml · HOST-LAYOUT-YAML). */
export function parseFleetConductorPolicy(doc: unknown, layout?: HostLayout): FleetConductorPolicy {
  const fleet = loadReadinessContract().placement?.actions['fleet-goal'];
  if (!fleet?.batches_max || !fleet.cores_per_batch || !fleet.spot_gib_per_batch) throw new Error('Missing fleet-goal batch limits');
  const d = rec(doc, 'root');
  if (d.schema !== 1) throw new Error('fleet-conductor policy: schema must be 1');
  const b = rec(d.board, 'board');
  const kinds = (Array.isArray(b.kinds) ? b.kinds : []).map((k, i) => {
    const r = rec(k, `board.kinds[${i}]`);
    if (r.repairs_pr !== undefined && typeof r.repairs_pr !== 'boolean') throw new Error(`fleet-conductor policy: board.kinds[${i}].repairs_pr must be true or false`);
    return { prefix: str(r, 'prefix', `board.kinds[${i}]`), kind: str(r, 'kind', `board.kinds[${i}]`), repairsPr: r.repairs_pr === true };
  });
  const worlds = (Array.isArray(b.worlds) ? b.worlds : []).map((w, i) => {
    if (!Array.isArray(w) || w.length !== 2 || w.some(x => typeof x !== 'string' || !x)) throw new Error(`fleet-conductor policy: board.worlds[${i}] must be [substring, world]`);
    return [w[0], w[1]] as const;
  });
  const envRaw = isRec(b.env) ? b.env : {};
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(envRaw)) { if (typeof v !== 'string') throw new Error(`fleet-conductor policy: board.env.${k} must be a string`); env[k] = v; }
  const r = rec(d.route, 'route');
  const rules = (Array.isArray(r.rules) ? r.rules : []).map((x, i): RouteRule => {
    const at = `route.rules[${i}]`; const o = rec(x, at);
    const route = o.route as Route;
    if (!ROUTES.includes(route)) throw new Error(`fleet-conductor policy: ${at}.route must be one of ${ROUTES.join('|')}`);
    if (o.id === undefined && o.text === undefined) throw new Error(`fleet-conductor policy: ${at} needs id or text`);
    return { route, ...(o.id !== undefined ? { id: re(o.id, `${at}.id`) } : {}), ...(o.text !== undefined ? { text: re(o.text, `${at}.text`) } : {}), why: str(o, 'why', at) };
  });
  const routeDefault = r.default as Route;
  if (!ROUTES.includes(routeDefault)) throw new Error('fleet-conductor policy: route.default must be a route');
  const c = rec(d.cards, 'cards');
  const w = rec(d.write, 'write');
  const v = rec(d.verify, 'verify');
  const rj = rec(v.rejected, 'verify.rejected');
  const p = rec(d.placement, 'placement');
  const acc = rec(p.account, 'placement.account');
  const sh = rec(d.ship, 'ship'), hq = rec(sh.hq_fault, 'ship.hq_fault');
  const plainEnv = (key: string) => {
    const env = rec(sh[key], `ship.${key}`);
    for (const [k, x] of Object.entries(env)) if (typeof x !== 'string' || !/^[A-Za-z0-9_]+$/.test(k) || !/^[A-Za-z0-9._:/-]+$/.test(x)) throw new Error(`fleet-conductor policy: ship.${key}.${k} must be a plain value`);
    return env as Record<string, string>;
  };
  const rewrites = (key: string) => (Array.isArray(sh[key]) ? sh[key] as unknown[] : []).map((x, i) => {
    const at = `ship.${key}[${i}]`, o = rec(x, at); return { match: re(o.match, `${at}.match`), replace: str(o, 'replace', at) };
  });
  const ship: FleetConductorPolicy['ship'] = {
    env: plainEnv('env'), noTypecheckEnv: plainEnv('no_typecheck_env'),
    branchLines: strs(sh, 'branch_lines', 'ship').map((x, i) => re(x, `ship.branch_lines[${i}]`)),
    refusedLine: re(str(sh, 'refused_line', 'ship'), 'ship.refused_line'),
    goalRewrite: rewrites('goal_rewrite'), noTypecheckRewrite: rewrites('no_typecheck_rewrite'),
    cwd: str(sh, 'cwd', 'ship'), gitSsh: str(sh, 'git_ssh', 'ship'), repairSeedMaxBytes: num(sh, 'repair_seed_max_bytes', 'ship'), repairMainWaitMin: num(sh, 'repair_main_wait_min', 'ship'), fetchRefPrefix: str(sh, 'fetch_ref_prefix', 'ship'), remote: str(sh, 'remote', 'ship'),
    base: str(sh, 'base', 'ship'), labels: strs(sh, 'labels', 'ship', true), titlePrefix: str(sh, 'title_prefix', 'ship'),
    retryMax: num(sh, 'retry_max', 'ship'), timeoutSec: num(sh, 'timeout_sec', 'ship'), budgetSec: num(sh, 'budget_sec', 'ship'),
    concurrency: num(sh, 'concurrency', 'ship'), loopSec: num(sh, 'loop_sec', 'ship'), everySec: num(sh, 'every_sec', 'ship'), ticketStaleSec: num(sh, 'ticket_stale_sec', 'ship'), retryWaitSec: num(sh, 'retry_wait_sec', 'ship'), gateEverySec: num(sh, 'gate_every_sec', 'ship'), gateHoldSec: num(sh, 'gate_hold_sec', 'ship'),
    hqFault: { owner: str(hq, 'owner', 'ship.hq_fault'), patterns: strs(hq, 'patterns', 'ship.hq_fault').map((x, i) => re(x, `ship.hq_fault.patterns[${i}]`)),
      prAbsent: re(str(hq, 'pr_absent', 'ship.hq_fault'), 'ship.hq_fault.pr_absent'), readWaitMin: num(hq, 'read_wait_min', 'ship.hq_fault') },
  };
  if (!/^refs\/[A-Za-z0-9._/-]+\/$/.test(ship.fetchRefPrefix)) throw new Error('fleet-conductor policy: ship.fetch_ref_prefix must be refs/…/');
  const a = rec(d.autopsy, 'autopsy');
  const classes = (Array.isArray(a.classes) ? a.classes : []).map((x, i): FailureClassRule => {
    const at = `autopsy.classes[${i}]`; const o = rec(x, at);
    const action = o.action as FailureAction;
    if (!ACTIONS.includes(action)) throw new Error(`fleet-conductor policy: ${at}.action must be one of ${ACTIONS.join('|')}`);
    if (o.on_main !== undefined && o.on_main !== 'judge') throw new Error(`fleet-conductor policy: ${at}.on_main must be judge`);
    if (o.avoid_host !== undefined && typeof o.avoid_host !== 'boolean') throw new Error(`fleet-conductor policy: ${at}.avoid_host must be a boolean`);
    if ((o.on_main !== undefined || o.avoid_host !== undefined) && action !== 'retry') throw new Error(`fleet-conductor policy: ${at}.on_main / avoid_host need action retry`);
    if (o.outcome !== undefined && !['preflight', 'brain', 'worktree', 'agent-fail', 'timeout'].includes(String(o.outcome))) throw new Error(`${at}.outcome invalid`);
    return { outcome: o.outcome as FailureOutcome | undefined, cls: str(o, 'class', at), match: re(o.match, `${at}.match`), action, organ: typeof o.organ === 'string' && o.organ ? o.organ : null,
      ...(o.on_main === 'judge' ? { onMain: 'judge' as const } : {}), ...(o.avoid_host === true ? { avoidHost: true } : {}) };
  });
  const defaultAction = a.default_action as FailureAction;
  if (!ACTIONS.includes(defaultAction)) throw new Error('fleet-conductor policy: autopsy.default_action must be an action');
  const g = rec(d.pregate, 'pregate');
  const requeueExits = Array.isArray(g.requeue_exits) && g.requeue_exits.every(x => Number.isInteger(x)) ? g.requeue_exits as number[] : null;
  if (!requeueExits) throw new Error('fleet-conductor policy: pregate.requeue_exits must be a list of exit codes');
  const ps = rec(d.pass, 'pass');
  const capAsk = rec(rec(d.capacity, 'capacity').ask, 'capacity.ask');
  const share = num(rec(d.mix, 'mix'), 'feature_share', 'mix', false);
  if (share > 1) throw new Error('fleet-conductor policy: mix.feature_share must be between 0 and 1');
  const n = rec(d.notify, 'notify');
  const l = rec(d.lock, 'lock');
  const t = rec(d.templates, 'templates');
  const templates: Record<string, string> = {};
  for (const [k, x] of Object.entries(t)) { if (typeof x !== 'string' || !x) throw new Error(`fleet-conductor policy: templates.${k} must be text`); templates[k] = x; }
  const lease = rec(p.body_lease, 'placement.body_lease');
  const bodyLease = { stopMin: num(lease, 'stop_min', 'placement.body_lease'), moveMin: num(lease, 'move_min', 'placement.body_lease'), oldBuildMin: num(lease, 'old_build_min', 'placement.body_lease') };
  // The old body must have stopped before the new one starts, whatever the ledger says.
  if (bodyLease.moveMin <= bodyLease.stopMin) bodyLease.moveMin = bodyLease.stopMin + 5;
  const defaultKind = str(b, 'default_kind', 'board');
  for (const k of [defaultKind, ...kinds.map(x => x.kind)]) if (!templates[k]) throw new Error(`fleet-conductor policy: templates.${k} missing`);
  return {
    repair: { factsKeptMax: num(rec(d.repair, 'repair'), 'facts_kept_max', 'repair') },
    board: {
      lookahead: num(b, 'lookahead', 'board', false), goalsPerTickMax: num(b, 'goals_per_tick_max', 'board'), confirmClosedPerTick: num(b, 'confirm_closed_per_tick', 'board'), retakenHistoryMax: num(b, 'retaken_history_max', 'board'), throughputFreshMin: num(b, 'throughput_fresh_min', 'board'), eligible: eligibleOf(rec(b.eligible, 'board.eligible')),
      setArgv: strs(b, 'set_argv', 'board'), env,
      timeoutSec: num(b, 'timeout_sec', 'board'), priorities: strs(b, 'priorities', 'board'), statuses: strs(b, 'statuses', 'board'), mainBrokenIds: strs(b, 'main_broken_ids', 'board').map(x => new RegExp(x, 'u')), followUpPrefixes: strs(b, 'follow_up_prefixes', 'board', true),
      evidenceMarker: str(b, 'evidence_marker', 'board'), skip: strs(b, 'skip', 'board', true), causeFirst: rec(b.cause_first, 'board.cause_first').on === true ? strs(rec(b.cause_first, 'board.cause_first'), 'prefixes', 'board.cause_first') : [], causeFirstAtOnce: num(rec(b.cause_first, 'board.cause_first'), 'at_once', 'board.cause_first', false),
      kinds, defaultKind, worlds, defaultWorld: str(b, 'default_world', 'board'),
      roster: rosterOf(b.roster),
      first: boardFirst(String(rec(b.first ?? {}, 'board.first').cells ?? ''), Number(rec(b.first ?? {}, 'board.first').share ?? 0)),
      askMinutesMax: num(b, 'ask_minutes_max', 'board', false),
      askShare: num(b, 'ask_share', 'board', false),
      ownRepairsMax: num(b, 'own_repairs_max', 'board', false),
      measureShare: num(b, 'measure_share', 'board', false),
      buildShareMin: num(b, 'build_share_min', 'board', false),
    },
    route: { rules, default: routeDefault },
    cards: { from: str(c, 'from', 'cards'), to: str(c, 'to', 'cards') },
    // The rounds themselves walk back this far: no value takes a batch out before that.
    ledger: { endedBatchHours: ((hours: number) => hours > 0 ? Math.max(hours, num(rec(d.harvest_funnel, 'harvest_funnel'), 'recount_hours', 'harvest_funnel'), num(rec(p.again, 'placement.again'), 'window_hours', 'placement.again'), num(rec(d.yield, 'yield'), 'pr_window_min', 'yield', true) / 60) : 0)(
      d.ledger === undefined ? 0 : num(rec(d.ledger, 'ledger'), 'ended_batch_hours', 'ledger')) },
    harvestFunnel: { recountHours: num(rec(d.harvest_funnel, 'harvest_funnel'), 'recount_hours', 'harvest_funnel'), keepHours: num(rec(d.harvest_funnel, 'harvest_funnel'), 'keep_hours', 'harvest_funnel') },
    write: { role: str(w, 'role', 'write'), instruction: str(w, 'instruction', 'write'), perTick: num(w, 'per_tick', 'write'), concurrency: num(w, 'concurrency', 'write'), brainTimeoutSec: num(w, 'brain_timeout_sec', 'write'), factsMaxChars: num(w, 'facts_max_chars', 'write'), decisionsMax: num(w, 'decisions_max', 'write', false),
      oldStep: { starts: str(rec(w.old_step, 'write.old_step'), 'starts', 'write.old_step'), says: str(rec(w.old_step, 'write.old_step'), 'says', 'write.old_step') },
      names: { candidatesMax: num(rec(w.names, 'write.names'), 'candidates_max', 'write.names'), filesMax: num(rec(w.names, 'write.names'), 'files_max', 'write.names'), testsMax: num(rec(w.names, 'write.names'), 'tests_max', 'write.names'), instruction: str(rec(w.names, 'write.names'), 'instruction', 'write.names') } },
    verify: { mustContain: strs(v, 'must_contain', 'verify'), rejected: { after: num(rj, 'after', 'verify.rejected'), windowHours: num(rj, 'window_hours', 'verify.rejected'), owner: str(rj, 'owner', 'verify.rejected'), severity: str(rj, 'severity', 'verify.rejected') } },
    placement: {
      purpose: str(p, 'purpose', 'placement'), batchGoalsUnmeasured: num(p, 'batch_goals_unmeasured', 'placement'), retryMax: num(p, 'retry_max', 'placement', false),
      account: { env: str(acc, 'env', 'placement.account'), use: str(acc, 'use', 'placement.account'), provider: str(acc, 'provider', 'placement.account'),
        preemptible: ((pe) => ({ provider: str(pe, 'provider', 'placement.account.preemptible'), providerEnv: str(pe, 'provider_env', 'placement.account.preemptible'),
          modelEnv: str(pe, 'model_env', 'placement.account.preemptible'),
          ...(pe.fallback_provider !== undefined ? { fallbackProvider: str(pe, 'fallback_provider', 'placement.account.preemptible') } : {}) }))(rec(acc.preemptible, 'placement.account.preemptible')), },
      remoteRepo: resolveHostRef(p.remote_repo, 'fleet-conductor policy: placement.remote_repo', layout), repoUrl: str(p, 'repo_url', 'placement'),
      placeBudgetSec: num(p, 'place_budget_sec', 'placement'), prepMaxSec: num(p, 'prep_max_sec', 'placement'), loadMaxAgeMin: num(p, 'load_max_age_min', 'placement'), lastReadMaxMin: num(p, 'last_read_max_min', 'placement'), sameFailureWaitHours: num(p, 'same_failure_wait_hours', 'placement'), openPrHoldsFilesHours: num(p, 'open_pr_holds_files_hours', 'placement'), lightAgainHours: num(p, 'light_again_hours', 'placement'), clashRepairsMax: num(p, 'clash_repairs_max', 'placement'), clearRepairWaitsH: num(p, 'clear_repair_waits_h', 'placement'),
      again: (a => ({ max: num(a, 'max', 'placement.again'), windowHours: num(a, 'window_hours', 'placement.again'), timeMax: num(a, 'time_max', 'placement.again'),
        freeClasses: strs(a, 'free_classes', 'placement.again'), freeCauses: strs(a, 'free_causes', 'placement.again'), timeCauses: strs(a, 'time_causes', 'placement.again') }))(rec(p.again, 'placement.again')),
      sameCause: (a => ({ anotherWayAt: num(a, 'another_way_at', 'placement.same_cause'), personAfterWays: num(a, 'person_after_ways', 'placement.same_cause'), textMax: num(a, 'text_max', 'placement.same_cause') }))(rec(p.same_cause, 'placement.same_cause')),
      hostBatchesMax: fleet.batches_max, spotGibPerBatch: fleet.spot_gib_per_batch, hostCoresPerBatch: fleet.cores_per_batch, remoteWork: resolveHostRef(p.remote_work, 'fleet-conductor policy: placement.remote_work', layout),
      sshArgv: strs(p, 'ssh_argv', 'placement'), scpArgv: strs(p, 'scp_argv', 'placement'),
      launchTimeoutSec: num(p, 'launch_timeout_sec', 'placement'), launchPrepareSec: num(p, 'launch_prepare_sec', 'placement', false), launchConcurrency: num(p, 'launch_concurrency', 'placement'), repairStartsMax: num(p, 'repair_starts_max', 'placement'), repairSizeConcurrency: num(p, 'repair_size_concurrency', 'placement'), readTimeoutSec: num(p, 'read_timeout_sec', 'placement'),
      readAhead: { perHost: num(rec(p.read_ahead, 'placement.read_ahead'), 'per_host', 'placement.read_ahead'), budgetSec: num(rec(p.read_ahead, 'placement.read_ahead'), 'budget_sec', 'placement.read_ahead') },
      spawnMaxBufferBytes: num(p, 'spawn_max_buffer_bytes', 'placement'), lostAfterMin: num(p, 'lost_after_min', 'placement'), bodyLease, unreachableTicks: num(p, 'unreachable_ticks', 'placement'), stuckTtlMin: num(p, 'stuck_ttl_min', 'placement'), endedReadSec: num(p, 'ended_read_sec', 'placement'),
      roomWait: { windowMs: num(rec(p.room_wait, 'placement.room_wait'), 'window_min', 'placement.room_wait') * 60_000, gapMs: num(rec(p.room_wait, 'placement.room_wait'), 'gap_min', 'placement.room_wait') * 60_000 },   // not-policy: minutes to milliseconds
      launchWait: { sayAfterMin: num(rec(p.launch_wait, 'placement.launch_wait'), 'say_after_min', 'placement.launch_wait'), firstMax: num(rec(p.launch_wait, 'placement.launch_wait'), 'first_max', 'placement.launch_wait') },
      holdOwners: Object.fromEntries(Object.entries(rec(p.hold_owners, 'placement.hold_owners')).map(([code, v]) => { const at = `placement.hold_owners.${code}`; const o = rec(v, at); return [code, { owner: str(o, 'owner', at), door: str(o, 'door', at) }]; })),
    },
    ship,
    autopsy: { causeUnnamedRetryHours: num(a, 'cause_unnamed_retry_hours', 'autopsy'), classes, defaultAction, recardPerTick: num(a, 'recard_per_tick', 'autopsy'), onMainScan: num(a, 'on_main_scan', 'autopsy'), splitWhenSpent: strs(a, 'split_when_spent', 'autopsy', true), splitNow: strs(a, 'split_now', 'autopsy', true),
      ...(a.prerequisite === undefined ? {} : { prerequisite: prereqPolicyOf(a.prerequisite as Rec) }),
      ...(a.reauthor_max === undefined ? {} : { reauthorMax: num(a, 'reauthor_max', 'autopsy', false) }),
      ...(a.takeover_max === undefined ? {} : { takeoverMax: num(a, 'takeover_max', 'autopsy', false) }),
      ...(a.finding_max_chars === undefined ? {} : { findingMaxChars: num(a, 'finding_max_chars', 'autopsy') }) },
    infraFailure: ((x) => ({ patterns: strs(x, 'patterns', 'infra_failure').map((v, i) => re(v, `infra_failure.patterns[${i}]`)),
      noHoldPatterns: (x.no_hold_patterns === undefined ? [] : strs(x, 'no_hold_patterns', 'infra_failure', true))
        .map((v, i) => re(v, `infra_failure.no_hold_patterns[${i}]`)),
      legacyTrySegment: re(x.legacy_try_segment, 'infra_failure.legacy_try_segment'),
      hostCooldownMin: num(x, 'host_cooldown_min', 'infra_failure'), requeueMax: num(x, 'requeue_max', 'infra_failure', false) }))(rec(d.infra_failure, 'infra_failure')),
    environment: ((x) => ({ patterns: strs(x, 'patterns', 'environment').map((v, n) => re(v, `environment.patterns[${n}]`)), burstGoals: num(x, 'burst_goals', 'environment'),
      burstMinutes: num(x, 'burst_minutes', 'environment'), holdMin: num(x, 'hold_min', 'environment') }))(rec(d.environment, 'environment')),
    autopsyRewriteOnRetry: strs(a, 'rewrite_on_retry', 'autopsy', true),
    pregate: {
      purpose: str(g, 'purpose', 'pregate'), script: str(g, 'script', 'pregate'), cwd: str(g, 'cwd', 'pregate'),
      timeoutSec: num(g, 'timeout_sec', 'pregate'), timeoutExit: num(g, 'timeout_exit', 'pregate'), requeueExits,
      requeueMax: num(g, 'requeue_max', 'pregate', false), passStatus: str(g, 'pass_status', 'pregate'), redStatus: str(g, 'red_status', 'pregate'),
      notOpen: re(g.not_open, 'pregate.not_open'), doneStates: strs(g, 'done_states', 'pregate'),
      repairBoards: (Array.isArray(g.repair_boards) ? g.repair_boards : []).map((b, i) => ({ kind: str(rec(b, `pregate.repair_boards[${i}]`), 'kind', `pregate.repair_boards[${i}]`), version: re(rec(b, `pregate.repair_boards[${i}]`).version, `pregate.repair_boards[${i}].version`) })),
    },
    capacity: { ask: { maxExtra: num(capAsk, 'max_extra', 'capacity.ask'), ttlMin: num(capAsk, 'ttl_min', 'capacity.ask') } },
    mix: { featureShare: share, oldestRepairShare: num(rec(d.mix, 'mix'), 'oldest_repair_share', 'mix', false), stageShare: readShare(rec(d.mix, 'mix').stage_share) },
    pass: { evidenceLine: str(ps, 'evidence_line', 'pass') },
    notify: { from: str(n, 'from', 'notify'), to: str(n, 'to', 'notify') },
    lock: { staleMin: num(l, 'stale_min', 'lock'), turnWaitSec: num(l, 'turn_wait_sec', 'lock'), turnInOrder: l.turn_in_order !== false },
    grid: (g => ({ seatMin: num(g, 'seat_min', 'grid'), captainShare: num(g, 'captain_share', 'grid'), allShare: num(g, 'all_share', 'grid'), residencePlaces: num(g, 'residence_places', 'grid'), lend: lendPolicyOf(rec(g.lend, 'grid.lend')) }))(rec(d.grid, 'grid')),
    refill: (r => ({ loopSec: num(r, 'loop_sec', 'refill'), everySec: num(r, 'every_sec', 'refill'), roomSec: num(r, 'room_sec', 'refill'), placeBudgetSec: num(r, 'place_budget_sec', 'refill'), otherShare: num(r, 'other_share', 'refill'), turnWaitSec: num(r, 'turn_wait_sec', 'refill'), launchWaitSec: num(r, 'launch_wait_sec', 'refill'), leavingSec: num(r, 'leaving_sec', 'refill'), leaseSec: num(r, 'lease_sec', 'refill'), probeTimeoutSec: num(r, 'probe_timeout_sec', 'refill'), probeMaxWaitSec: num(r, 'probe_max_wait_sec', 'refill'), jobsSec: num(r, 'jobs_sec', 'refill'), aheadWaitSec: num(r, 'ahead_wait_sec', 'refill'), aheadSide: num(r, 'ahead_side', 'refill'), openPrsMaxAgeSec: num(r, 'open_prs_max_age_sec', 'refill') }))(rec(d.refill, 'refill')),
    move: (m => ({ loopSec: num(m, 'loop_sec', 'move'), handoverSec: num(m, 'handover_sec', 'move'), saveSec: num(m, 'save_sec', 'move'), retrySec: num(m, 'retry_sec', 'move'), afterSec: num(m, 'after_sec', 'move'), turnSec: num(m, 'turn_sec', 'move'), lineSec: num(m, 'line_sec', 'move'), silentSec: num(m, 'silent_sec', 'move'), relaySec: num(m, 'relay_sec', 'move', false),
      restart: num(m, 'restart', 'move'), perHour: (Array.isArray(m.per_hour) && m.per_hour.length ? m.per_hour : [Number.NaN]).map(Number), goodToWiden: num(m, 'good_to_widen', 'move'),
      ...(m.aws ? { aws: (a => ({ region: str(a, 'region', 'move.aws'), queue: str(a, 'queue', 'move.aws'), waitSec: num(a, 'wait_sec', 'move.aws'), retrySec: num(a, 'retry_sec', 'move.aws'), lostSec: num(a, 'lost_sec', 'move.aws'),
        staleSec: num(a, 'stale_sec', 'move.aws'), noticeSec: num(a, 'notice_sec', 'move.aws'), adviceMin: num(a, 'advice_min', 'move.aws') }))(rec(m.aws, 'move.aws')) } : {}) }))(rec(d.move, 'move')),
    yield: ((y) => {
      const file = str(y, 'file', 'yield'); const home = str(y, 'home', 'yield');
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.json$/.test(file) || !/^[a-z][a-z0-9-]*$/.test(home)) throw new Error('fleet-conductor policy: yield.home must be an agent id and yield.file a JSON file name');
      const missionRelay = y.mission_relay ?? y.spot_mission_relay; // Legacy key for one release.
      if (typeof missionRelay !== 'boolean') throw new Error('fleet-conductor policy: yield.mission_relay must be boolean');
      const relayMissionsMax = num(y, 'relay_missions_max', 'yield');
      if (!Number.isSafeInteger(relayMissionsMax)) throw new Error('fleet-conductor policy: relay_missions_max must be an integer');
      // FLEET-ROUTE-MISSION-FIRST: absent = true (a goal a host cannot run as a mission still goes there as a capsule, as before).
      const forcedCapsule = y.forced_capsule ?? true;
      if (typeof forcedCapsule !== 'boolean') throw new Error('fleet-conductor policy: yield.forced_capsule must be boolean');
      const capsuleShare = num(y, 'capsule_share', 'yield', true);
      // FLEET-CAPSULE-SHARE-RAMP-KEYS: the rungs FLEET-LEAD's ramp node may write and the capsule/mission ratios that move it.
      const r = (y.capsule_ramp ?? {}) as Rec;
      const rungs = Array.isArray(r.rungs) ? r.rungs : [];
      if (!rungs.length || rungs.some((v, i) => typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v >= 0.5 || (i > 0 && v <= (rungs[i - 1] as number))))
        throw new Error('fleet-conductor policy: yield.capsule_ramp.rungs must be ascending numbers in (0, 0.5)');
      const capsuleRamp: CapsuleRampPolicy = { rungs: rungs as number[], raiseRatio: num(r, 'raise_ratio', 'yield.capsule_ramp', false),
        lowerRatio: num(r, 'lower_ratio', 'yield.capsule_ramp', false), minGoals: num(r, 'min_goals', 'yield.capsule_ramp', true) };
      if (capsuleRamp.lowerRatio > capsuleRamp.raiseRatio || !Number.isSafeInteger(capsuleRamp.minGoals) || capsuleRamp.minGoals < 1)
        throw new Error('fleet-conductor policy: yield.capsule_ramp needs lower_ratio <= raise_ratio and an integer min_goals >= 1');
      const explorationShare = num(y, 'exploration_share', 'yield', false);
      const subagentShare = typeof y.subagent_share === 'number' && Number.isFinite(y.subagent_share) ? Math.max(0, Math.min(1, y.subagent_share)) : 0;
      const subagentCodeMax = typeof y.subagent_code_max === 'number' && Number.isFinite(y.subagent_code_max) ? Math.max(0, Math.trunc(y.subagent_code_max)) : 0;
      const heavyRepairMax = typeof y.heavy_repair_max === 'number' && Number.isFinite(y.heavy_repair_max) ? Math.max(0, Math.trunc(y.heavy_repair_max)) : 0;
      const subagentBatchMax = typeof y.subagent_batch_max === 'number' && Number.isFinite(y.subagent_batch_max) ? Math.max(1, Math.trunc(y.subagent_batch_max)) : 1;
      const spotSubagentFirst = y.spot_subagent_first === true, spotBatchMax = typeof y.spot_batch_max === 'number' && Number.isFinite(y.spot_batch_max) ? Math.max(1, Math.trunc(y.spot_batch_max)) : 1;
      const share = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0;
      const subagentHostMax = share(y.subagent_host_max), subagentBrainMax = share(y.subagent_brain_max);
      const subagentHardEvery = share(y.subagent_hard_every), subagentHardMax = share(y.subagent_hard_max);
      const subagentKinds = Array.isArray(y.subagent_kinds) ? y.subagent_kinds.filter((v): v is string => typeof v === 'string') : [];
      const flipMargin = num(y, 'flip_margin', 'yield');
      if (capsuleShare >= 0.5 || explorationShare >= 0.5 || flipMargin > 1) throw new Error('fleet-conductor policy: invalid capsule share, exploration share or flip margin');
      const maxSilentMissions = num(y, 'max_silent_missions', 'yield', true);
      if (!Number.isSafeInteger(maxSilentMissions)) throw new Error('fleet-conductor policy: max_silent_missions must be an integer');
      const noReplyMin = num(y, 'no_reply_min', 'yield', true);
      const missionDeadlineMin = atLeast(num(y, 'mission_deadline_min', 'yield', true), 'body_wall_min');
      if (missionDeadlineMin <= noReplyMin) throw new Error('fleet-conductor policy: mission deadline must exceed no-reply threshold');
      return { windowMin: num(y, 'window_min', 'yield', true), prWindowMin: num(y, 'pr_window_min', 'yield', true), shortWindowMin: num(y, 'short_window_min', 'yield'),
        explorationShare, capsuleShare, capsuleRamp, subagentShare, subagentHardEvery, subagentHardMax, subagentCodeMax, heavyRepairMax, subagentBatchMax, spotSubagentFirst, spotBatchMax, subagentHostMax, subagentBrainMax, subagentKinds, flipMargin, noReplyMin, maxSilentMissions, missionDeadlineMin, missionRelay, relayMissionsMax, forcedCapsule, home, file };
    })(rec(d.yield, 'yield')),
    missionDoor: ((door) => {
      const leaseArgv = strs(door, 'lease_argv', 'mission_door');
      if (leaseArgv.filter(arg => arg === '{host}').length !== 1 || leaseArgv[0] === '{host}') {
        throw new Error('fleet-conductor policy: mission_door.lease_argv requires a {host} argument');
      }
      return { leaseArgv, probeTimeoutSec: num(door, 'probe_timeout_sec', 'mission_door'), launchWaitSec: num(door, 'launch_wait_sec', 'mission_door', true), depsTimeoutSec: num(door, 'deps_timeout_sec', 'mission_door', true), fetchTimeoutSec: num(door, 'fetch_timeout_sec', 'mission_door', true), historyDays: num(door, 'history_days', 'mission_door', true) };
    })(rec(d.mission_door, 'mission_door')),
    templates,
    milestones: ((m) => {
      if (m === undefined) return { freshMin: 60, ledgerFile: 'milestone-judgements.jsonl', lastFile: 'last-milestone-judgement.json', items: [] };
      const r = rec(m, 'milestones');
      const itemsRaw = Array.isArray(r.items) ? r.items : [];
      const items: MilestoneSpec[] = itemsRaw.map((entry, i) => {
        const at = `milestones.items[${i}]`;
        const o = rec(entry, at);
        const source = str(o, 'source', at) as MilestoneSource;
        if (source !== 'yield' && source !== 'fleet_lead' && source !== 'throughput') {
          throw new Error(`fleet-conductor policy: ${at}.source must be yield|fleet_lead|throughput`);
        }
        const op = str(o, 'op', at) as MilestoneOp;
        if (op !== 'at_least' && op !== 'at_most') {
          throw new Error(`fleet-conductor policy: ${at}.op must be at_least|at_most`);
        }
        return {
          id: str(o, 'id', at),
          source,
          metric: str(o, 'metric', at),
          op,
          target: num(o, 'target', at, false),
          whenMet: str(o, 'when_met', at),
          whenNotMet: str(o, 'when_not_met', at),
          whenNotMeasured: str(o, 'when_not_measured', at),
        };
      });
      return {
        freshMin: num(r, 'fresh_min', 'milestones'),
        ledgerFile: str(r, 'ledger_file', 'milestones'),
        lastFile: str(r, 'last_file', 'milestones'),
        items,
      };
    })(d.milestones),
    sceneFollowup: ((s) => ({ readMaxPerHarvest: num(s, 'read_max_per_harvest', 'scene_followup', true), unreadRetryMin: num(s, 'unread_retry_min', 'scene_followup', true) }))(rec(d.scene_followup, 'scene_followup')),
    foreignPr: parseForeignPrPolicy(d.foreign_pr),
    ...(d.brain_alarm === undefined ? {} : { brainAlarm: brainAlarmPolicy(d.brain_alarm) }),
    ...(d.outcome_stop === undefined ? {} : { outcomeStop: outcomeStopPolicy(d.outcome_stop) }),
    breaker: ((b) => {
      const rawWin = isRec(b) && typeof b.window === 'number' && Number.isFinite(b.window) ? Math.floor(b.window) : 10;
      const rawRatio = isRec(b) && typeof b.fail_ratio === 'number' && Number.isFinite(b.fail_ratio) ? b.fail_ratio : 0.5;
      return { window: Math.max(1, Math.min(200, rawWin)), failRatio: Math.max(0.05, Math.min(1, rawRatio)) };
    })(d.breaker),
    ...(d.pregate_failure_node_id === undefined ? {} : { pregateFailureNodeId: str(d, 'pregate_failure_node_id', 'root') }),
  };
}

const FAILURE_SHAPES: readonly (readonly [RegExp, string])[] = [
  [/terminal aborted/i, 'terminal aborted'],
  [/no commit reached/i, 'no commit reached'],
  [/stranded/i, 'stranded'],
  [/fetch timed out|timed out|timeout/i, 'fetch timed out'],
  [/gate-failed/i, 'gate-failed'],
];

/** Short failure-shape key for breaker cards and events. */
export function failureShapeKey(summary: string): string {
  for (const [pattern, key] of FAILURE_SHAPES) if (pattern.test(summary)) return key;
  return 'other';
}

/** Rolling-window breaker evaluation over recent goal outcomes. */
export function evaluateBreaker(
  outcomes: readonly { readonly ok: boolean; readonly shape?: string }[],
  breaker: FleetConductorPolicy['breaker'],
): { tripped: boolean; failRatio: number; total: number; failed: number; topShape: string } {
  const win = outcomes.slice(-breaker.window);
  if (!win.length) return { tripped: false, failRatio: 0, total: 0, failed: 0, topShape: 'other' };
  const failedRows = win.filter(o => !o.ok);
  const failed = failedRows.length;
  const failRatio = failed / win.length;
  const tripped = (win.length >= breaker.window || failed > breaker.window * breaker.failRatio) && failRatio > breaker.failRatio;
  const counts = new Map<string, number>();
  for (const row of failedRows) {
    const key = row.shape || 'other';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let topShape = 'other';
  let topCount = 0;
  for (const [key, n] of counts) if (n > topCount) { topShape = key; topCount = n; }
  return { tripped, failRatio, total: win.length, failed, topShape };
}

/** RELEASE-LINE-SINGLE-SOURCE: board tokens (`{board.working}` · `{board.next:N}` …) resolve at load against the one release line
 *  (src/release-loop/release-line.ts) — a version bump never edits this policy. `resolveBoard` injects the line (tests · sims). */
export const parseFleetConductorPolicyText = (text: string, resolveBoard: (doc: unknown) => unknown = resolveBoardTokensLive): FleetConductorPolicy =>
  parseFleetConductorPolicy(resolveBoard(parseYaml(text)));

// ── read: board → candidates (plannext.py) ──────────────────────────────────────────────────────────────────────────
export function kindOf(id: string, p: FleetConductorPolicy): GoalKind {
  return p.board.kinds.find(k => id.startsWith(k.prefix))?.kind ?? p.board.defaultKind;
}
/** CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the open PR a cell's goal repairs — its kind rule says `repairs_pr` and the id ends with the
 *  number (`LAND-REPAIR-40568` → 40568) · null = not a repair goal. */
export function repairPrOf(id: string, p: FleetConductorPolicy): number | null {
  const k = p.board.kinds.find(x => id.startsWith(x.prefix));
  if (!k?.repairsPr) return null;
  const m = /^(\d+)(?:-SCENE-[A-Za-z0-9_-]+)?$/.exec(id.slice(k.prefix.length));
  return m ? Number(m[1]) : null;
}
/** The pull request whose end makes this waiting repair pointless. Also for a piece of a repair (`LAND-REPAIR-7-CLASH-1227`, `LAND-REPAIR-7-1`): its number
 *  comes first. What a merged one left to do (`-REST-REMAINING`) is still to do, so only a closed one ends that. */
export function repairSubject(id: string, p: FleetConductorPolicy): { readonly pr: number; readonly left: boolean } | null {
  const k = p.board.kinds.find(x => id.startsWith(x.prefix)), m = k?.repairsPr ? /^(\d+)(?:-|$)/.exec(id.slice(k.prefix.length)) : null;
  return m ? { pr: Number(m[1]), left: id.includes('-REST-REMAINING') } : null;
}
export function worldOf(id: string, p: FleetConductorPolicy): string {
  return p.board.worlds.find(([sub]) => id.includes(sub))?.[1] ?? p.board.defaultWorld;
}

/** Why a cell is not for a fleet capsule, from its own fields · null = eligible. A hand's fresh claim (writer) · an owner the
 *  policy keeps away (a hand seat · `OP/claude`) · a dispatch kind that is not code work · a blocked / moved disposition. */
export function ineligibleWhy(x: BoardItem, p: FleetConductorPolicy, nowMs: number): string | null {
  const e = p.board.eligible;
  if (x.writer?.seat) {
    const at = x.writer.at ? Date.parse(x.writer.at) : Number.NaN;
    if (!Number.isFinite(at) || nowMs - at < e.claimFreshMin * 60_000) return `claimed by ${x.writer.seat}`;
  }
  if (x.owner && e.skipOwner?.test(x.owner)) return `owner ${x.owner}`;
  if (x.dispatchKind ? !e.dispatchKinds.includes(x.dispatchKind) : !e.unsetDispatchKind) return `dispatch kind ${x.dispatchKind ?? 'unset'}`;
  if (x.disposition && e.skipDispositions.includes(x.disposition)) return `disposition ${x.disposition}`;
  return null;
}

/** CAUSE-FIRST-HOLD: this id names a repeated failure whose cause is not known yet. */
export const causeFirst = (id: string, p: FleetConductorPolicy): boolean => (p.board.causeFirst ?? []).some(s => id.startsWith(s));

function hasPassEvidence(done: string, marker: string, sceneRef?: string): boolean {
  return done.split(/\r?\n| · (?=완료)/u).some(part => part.includes(marker) && /\(sim 장면 PR #\d+\b[^)]*\)/u.test(part)
    && (sceneRef === undefined || Array.from(part.matchAll(/eln sim run[ \t]+([^\s]+)/gu)).some(match => match[1] === sceneRef)));
}

/** BOARD-FIRST: a cell named in the order is read whatever its priority is; the priority itself stays the owner's. */
const priorityRead = (x: BoardItem, p: FleetConductorPolicy): boolean => p.board.priorities.includes(x.priority ?? '') || namedFirst(x.id, p.board.first);
/** A priority outside the list comes after the listed ones, never before P0. */
const priorityPlace = (priority: string | null | undefined, p: FleetConductorPolicy): number => { const i = p.board.priorities.indexOf(priority ?? ''); return i < 0 ? p.board.priorities.length : i; };

export function boardCandidateEligible(x: BoardItem, taken: ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): boolean {
  return priorityRead(x, p) && p.board.statuses.includes(x.status ?? '')
    && !hasPassEvidence(x.doneCriterion ?? '', p.board.evidenceMarker)
    && !taken.has(x.id) && !causeFirst(x.id, p) && !p.board.skip.some(s => x.id.includes(s)) && ineligibleWhy(x, p, nowMs) === null;
}

export const CONTRACTLESS_CELL_REASON = 'Skipped (missing contract)';
/** GOAL-CONTRACT-AT-REGISTRATION: the reason a skipped contractless cell carries on candidates.json — the BRD supply queue's name */
export const NEEDS_CONTRACT_REASON = 'needs-contract';

export type ExcludedContractCandidate = { id: string; reason: string };

const HOLD_DISPOSITIONS = new Set(['security hold', 'hold', 'block', 'move']);

/** A safety/coordinator hold or a decision/umbrella cell stays with its owner — never an automatic BRD release. */
export function autoReleaseExcluded(reason: string, item?: Pick<BoardItem, 'disposition' | 'dispatchKind'>): boolean {
  if (item?.dispatchKind === 'decision' || item?.dispatchKind === 'umbrella') return false;
  if (item?.disposition && HOLD_DISPOSITIONS.has(item.disposition)) return false;
  return !/^disposition (security hold|hold|block|move)$/.test(reason)
    && !/^dispatch kind (decision|umbrella)$/.test(reason);
}

/** Report contractless cells excluded before admission without changing dispatch eligibility. */
export function excludedContractCandidates(items: readonly BoardItem[], taken: ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): ExcludedContractCandidate[] {
  const out: ExcludedContractCandidate[] = [];
  for (const item of items) {
    if (boardCandidateEligible(item, taken, p, nowMs)) continue;
    if (cellContractOf(item) || inheritedContract({ id: item.id, kind: kindOf(item.id, p) }, p)) continue;
    const reason = ineligibleWhy(item, p, nowMs)
      ?? (!p.board.priorities.includes(item.priority ?? '') ? `priority ${item.priority ?? 'unset'}`
        : !p.board.statuses.includes(item.status ?? '') ? `status ${item.status ?? 'unset'}`
          : (item.doneCriterion ?? '').includes(p.board.evidenceMarker) ? 'evidence-complete'
            : taken.has(item.id) ? 'already-taken'
              : p.board.skip.some(s => item.id.includes(s)) ? 'policy-skip'
                : 'ineligible');
    out.push({ id: item.id, reason });
  }
  return out;
}

/** SUPPLY-KPI-PICKABLE-PER-IDLE — why the read node does not pick one board cell (its OWN admission, in the order it applies) · null =
 *  pickable on the board (the busy check — a live claim / an open PR — is the read node's, on top). `taken:<status>` names the
 *  conductor ledger goal holding the cell (a done / carded goal holds it too — the DSP-KPI-PICKABLE-HONEST input). Pure. */
export type BoardCellWhy = 'status' | 'priority' | 'evidence' | `taken:${string}` | 'skip-id' | `ineligible:${string}` | 'contract';
export function boardCellWhy(x: BoardItem, goals: Readonly<Record<string, { readonly status?: string }>> | ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): BoardCellWhy | null {
  if (!priorityRead(x, p)) return 'priority';
  if (!p.board.statuses.includes(x.status ?? '')) return 'status';
  if (hasPassEvidence(x.doneCriterion ?? '', p.board.evidenceMarker)) return 'evidence';
  const held = goals instanceof Set ? (goals.has(x.id) ? 'goal' : null) : (goals as Record<string, { status?: string }>)[x.id] ? ((goals as Record<string, { status?: string }>)[x.id]!.status ?? 'goal') : null;
  if (held) return `taken:${held}`;
  if (causeFirst(x.id, p) || p.board.skip.some(s => x.id.includes(s))) return 'skip-id';
  const why = ineligibleWhy(x, p, nowMs);
  if (why !== null) return `ineligible:${why.split(' ')[0]}`;
  if (!cellContractOf(x) && !inheritedContract({ id: x.id, kind: kindOf(x.id, p) }, p)) return 'contract';
  return null;
}

/** Reject otherwise eligible code cells before either the general or feature candidate slots are assigned. `needsContract` names
 *  every skipped cell (GOAL-CONTRACT-AT-REGISTRATION — a bare count hid which cells BRD has to supply). */
export function admitBoardCells(items: readonly BoardItem[], taken: ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): { eligible: BoardItem[]; contractless: number; needsContract: string[]; excludedContractCandidates: ExcludedContractCandidate[] } {
  const eligible: BoardItem[] = [];
  const needsContract: string[] = [];
  const excluded = excludedContractCandidates(items, taken, p, nowMs);
  let contractless = 0;
  for (const item of items) {
    // the one admission (boardCellWhy) — the supply KPI reads the same verdicts (SUPPLY-KPI-PICKABLE-PER-IDLE)
    const why = boardCellWhy(item, taken, p, nowMs);
    if (why === 'contract') { contractless++; needsContract.push(item.id); continue; }
    if (why !== null) continue;
    eligible.push(item);
  }
  return { eligible, contractless, needsContract, excludedContractCandidates: excluded };
}

// A decomposition lane owns this goal until harvest. Supply refill must not inject a second, generic goal for it.
export function splitOf(x: Pick<BoardItem, 'source' | 'body'>): Candidate['split'] {
  const parent = /^parent:(\S+) \(FLEET-GOAL-AUTO-DECOMPOSE\)/.exec(x.source ?? '')?.[1];
  if (!parent) return undefined;
  const body = /^Split files: (.+)\n([\s\S]+)$/.exec(x.body ?? '');
  if (!body) return undefined;
  try {
    const files: unknown = JSON.parse(body[1]!);
    if (Array.isArray(files) && files.every(f => typeof f === 'string')) return { parent, files, text: body[2]! };
  } catch { /* unstructured board text */ }
  return undefined;
}

/** ROSTER-SUPPLY-FOLLOW-RANK: ranked before unranked, then by rank · 0 when neither is ranked (the priority order stands). */
/** ROSTER-SUPPLY-FOLLOW-RANK: goal rows by their kept roster place (ranked first) · 0 when neither carries one. */
export function rosterRowCmp(a: { rosterRank?: number }, b: { rosterRank?: number }): number {
  const ra = a.rosterRank ?? Number.POSITIVE_INFINITY; const rb = b.rosterRank ?? Number.POSITIVE_INFINITY;
  return ra === rb ? 0 : ra < rb ? -1 : 1;
}
export function rosterCmp(rank: ReadonlyMap<string, number> | undefined, a: string, b: string): number {
  if (!rank?.size) return 0;
  const ra = rank.get(a) ?? Number.POSITIVE_INFINITY; const rb = rank.get(b) ?? Number.POSITIVE_INFINITY;
  return ra === rb ? 0 : ra < rb ? -1 : 1;
}

/** Rank board cells within the given limit. The read node admits cells before ranking. */
export function pickCandidates(version: string, items: readonly BoardItem[], taken: ReadonlySet<string>, p: FleetConductorPolicy, limit: number, nowMs = Date.now(), rank?: ReadonlyMap<string, number>): Candidate[] {
  const prio = (x: BoardItem): number => priorityPlace(x.priority ?? undefined, p);
  const kindRank = (x: BoardItem): number => { const k = p.board.kinds.findIndex(k => x.id.startsWith(k.prefix)); return k < 0 ? p.board.kinds.length : k; };
  const ordered = items
    .filter(x => boardCandidateEligible(x, taken, p, nowMs))
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rosterCmp(rank, a.x.id, b.x.id) || prio(a.x) - prio(b.x) || kindRank(a.x) - kindRank(b.x) || a.i - b.i);
  return stageOrder(ordered, p.mix.stageShare, a => kindOf(a.x.id, p), a => rank?.has(a.x.id) ? a.x.id : String(prio(a.x)))
    .slice(0, Math.max(0, limit))
    .map(({ x }) => {
      const contract = cellContractOf(x);
      const split = splitOf(x);
      const rr = rank?.get(x.id);
      const minutes = /^Expected minutes:\s*(\d+(?:\.\d+)?)$/mi.exec(x.body ?? '')?.[1];
      return { ...(x.difficulty === 'hard' || /^Difficulty:\s*hard$/mi.test(x.body ?? '') ? { difficulty: 'hard' as const } : {}), isolationTags: x.isolationTags ?? /^Isolation tags:\s*(.+)$/mi.exec(x.body ?? '')?.[1]?.split(',').map(t => t.trim()).filter(Boolean), verb: x.verb, expectedMinutes: x.expectedMinutes ?? (minutes ? Number(minutes) : undefined), ...(split ? { split } : {}), ...(rr !== undefined ? { rosterRank: rr } : {}), id: x.id, version, priority: x.priority ?? '', title: (x.title ?? '').trim(), done: (x.doneCriterion ?? '').trim(),
        kind: kindOf(x.id, p), world: worldOf(x.id, p), ...(/^rest of \S+$/u.test(x.source ?? '') && /^Asks for: scenes only[\t ]*\r?$/mu.test(x.body ?? '') ? { scenesOnly: true as const } : {}), ...(contract ? { contract } : {}) };
    });
}

/** FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the board cell's goal-contract@1 when it is complete (sim ⊕ edges ⊕ universe — what the
 *  launch lint asks) · null = none or incomplete (the goal is refused at verify, before any host is spent on it). */
export function cellContractOf(x: Pick<BoardItem, 'contract'>): GoalContract | null {
  if (x.contract === undefined || x.contract === null) return null;
  const r = parseGoalContract(x.contract);
  return 'value' in r && !r.legacy && !r.incomplete?.length ? r.value : null;
}

/** REAUTHOR-INHERITS-GOAL-CONTRACT: the complete goal-contract@1 a stored goal text carries in its ## CONTRACT section · null = none or
 *  incomplete. supply-refill and LAND-REPAIR rows carry the contract only there (no `row.contract`) — read it before the text is dropped. */
export function goalTextContract(goal: string | undefined): GoalContract | null {
  if (!goal) return null;
  const r = contractFromDocument(goal);
  return 'value' in r && !r.legacy && !r.incomplete?.length ? r.value : null;
}

export type ContractSource = 'goal' | 'board' | 'template';
/** REAUTHOR-INHERITS-GOAL-CONTRACT (12-12 감사: 24h goal-rejected 135 · 38 = a recard / rewrite_on_retry that dropped the goal text and
 *  read the contract only from the board — dsp-supply-refill 18 · LAND-REPAIR 20). The contract a re-authored goal keeps, in order:
 *  ① the one its stored goal text carried · ② the row's board-cell contract · ③ the common template of its kind (a repair kind
 *  with its PR in the id → the same repairCellContract a LAND-REPAIR cell carries). null = none (the verify node refuses it, naming
 *  the cell — never a silent drop). Pure. */
export function inheritedContract(g: { id: string; kind: string; goal?: string; contract?: GoalContract; cls?: string }, p: FleetConductorPolicy): { contract: GoalContract; source: ContractSource } | null {
  const fromGoal = goalTextContract(g.goal);
  if (fromGoal) return { contract: fromGoal, source: 'goal' };
  if (g.contract) return { contract: g.contract, source: 'board' };
  const k = p.board.kinds.find(x => x.kind === g.kind && x.repairsPr);
  const pr = k && g.id.startsWith(k.prefix) ? Number(g.id.slice(k.prefix.length)) : NaN;
  if (Number.isSafeInteger(pr) && pr > 0) return { contract: repairCellContract(g.id, pr, g.cls ?? 'land-repair'), source: 'template' };
  return null;
}

/** Candidates from several boards (working board first, then the future boards in release order) → one list: priority first
 *  across every board (all P0 before any P1), then board order, then each board's own order · ≤ limit. Each keeps its board. */
export function mergeBoards(perBoard: ReadonlyArray<readonly Candidate[]>, p: FleetConductorPolicy, limit: number, rank?: ReadonlyMap<string, number>): Candidate[] {
  const prio = (c: Candidate): number => priorityPlace(c.priority, p);
  const seen = new Set<string>();
  const ordered = perBoard.flatMap((cs, b) => cs.map((c, i) => ({ c, b, i })))
    .sort((x, y) => rosterCmp(rank, x.c.id, y.c.id) || prio(x.c) - prio(y.c) || x.b - y.b || x.i - y.i)
    .filter(({ c }) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  return stageOrder(ordered, p.mix.stageShare, x => x.c.kind, x => rank?.has(x.c.id) ? x.c.id : String(prio(x.c)))
    .slice(0, Math.max(0, limit)).map(({ c }) => c);
}

/** How many new goals one tick writes. Room = the sum of free host batch slots − goals already waiting to be placed. The
 *  free room is filled at any land rate: the target says how far behind we are (`deficit`), it does not slow the fleet once reached
 *  (12-24 06:00: 70 lands against 50 wrote 3 goals into 22 free slots) · never past goals_per_tick_max. */
export function goalsWanted(input: { hostSlots: readonly number[]; queued: number; landsLastHour: number | null; landTarget: number | null }, p: FleetConductorPolicy): { want: number; room: number; deficit: number | null } {
  const room = Math.max(0, input.hostSlots.reduce((sum, n) => sum + n, 0) - input.queued);
  const deficit = input.landsLastHour === null || input.landTarget === null ? null : Math.max(0, input.landTarget - input.landsLastHour);
  return { want: Math.min(room, p.board.goalsPerTickMax), room, deficit };
}

/** A repair goal (its kind rule says `repairs_pr`) — the rest are new board work (implement · sim-scene · main-red). */
export const isRepairKind = (kind: GoalKind, p: FleetConductorPolicy): boolean => p.board.kinds.some(k => k.kind === kind && k.repairsPr);

/** FLEET-YIELD-MIX (12-04 22:0x: 37 of 44 waiting goals were LAND-REPAIR · every batch since 619 was repairs · 1 fleet PR landed
 *  today). The queue keeps `mix.feature_share` × one batch per hand host of new board cells: the new cells
 *  this tick reads on top of the room (0 when enough new cells already wait) · the same at any land rate. */
export function featureWant(input: { hostSlots: readonly number[]; queuedFeatures: number }, p: FleetConductorPolicy): number {
  const floor = Math.ceil(p.mix.featureShare * input.hostSlots.reduce((sum, n) => sum + n, 0));
  return Math.min(p.board.goalsPerTickMax, Math.max(0, floor - input.queuedFeatures));
}

/** One batch from the waiting queue (already in placement order): the first ⌈feature_share × size⌉ new-work goals, then the rest in
 *  queue order — a queue of repairs never starves the features behind it. Returns the batch in queue order. */
export function mixBatch<T>(queue: readonly T[], size: number, isFeature: (x: T) => boolean, p: FleetConductorPolicy): T[] {
  const nFeat = Math.ceil(p.mix.featureShare * size);
  const pick = new Set<T>(queue.filter(isFeature).slice(0, nFeat));
  for (const x of queue) { if (pick.size >= size) break; pick.add(x); }
  return queue.filter(x => pick.has(x)).slice(0, size);
}

/** Why the room is what it is: the hand hosts the resource facts route `placement.purpose` to, the busy ones (the batch each holds
 *  and its age) and the goals waiting — written next to the numbers so «room 0» is never a bare zero. */
export function roomWhy(input: { hosts: readonly string[]; busy: ReadonlyArray<{ host: string; batch: string; at: string }>; queued: number; room: number; full?: readonly string[] }, p: FleetConductorPolicy, now: Date): string {
  const busyOn = input.busy.filter(b => input.hosts.includes(b.host));
  // FLEET-HOST-MULTI-BATCH: a host with a batch running is still free while it has batch room (`full` = the hosts with none left)
  const free = input.hosts.filter(h => input.full ? !input.full.includes(h) : !busyOn.some(b => b.host === h));
  const head = input.hosts.length === 0 ? `no host for ${p.placement.purpose} in the resource facts`
    : `${p.placement.purpose} hosts ${input.hosts.join(',')} · free ${free.length ? free.join(',') : 'none'}`;
  const busy = busyOn.map(b => `${b.host} batch ${b.batch} ${Math.round((now.getTime() - Date.parse(b.at)) / 60_000)}m`).join(' · ');
  return `${head}${busy ? ` · busy ${busy}` : ''} · waiting ${input.queued} goals`;
}

/** FLEET-YIELD-CAPACITY: no free hand host, goals waiting and the federation under its land target → ask for hosts on the existing
 *  spot path (kpi-capacity spot-ask · guardian-spot-workers keeps every budget guard) · null = no ask (with nothing silent: the
 *  read node logs the room line either way). */
export function capacityAskOf(input: { deficit: number | null; freeHosts: number; waiting: number; hostSlots: readonly number[] }, p: FleetConductorPolicy, now: Date): { extra: number; why: string; until: string } | null {
  if (input.deficit === null || input.deficit <= 0 || input.freeHosts > 0 || input.waiting <= 0) return null;
  // one asked host ≈ the mean batch of the hosts that have slots · none measured above 0 → the unmeasured batch size (the old basis)
  const open = input.hostSlots.filter(n => n > 0);
  const perHost = open.length ? open.reduce((sum, n) => sum + n, 0) / open.length : p.placement.batchGoalsUnmeasured;
  const extra = Math.min(p.capacity.ask.maxExtra, Math.ceil(input.waiting / Math.max(1, perHost)));
  return { extra, why: `fleet-conductor ${p.placement.purpose} 0 free · ${input.waiting} goals waiting · lands deficit ${input.deficit}/h`, until: new Date(now.getTime() + p.capacity.ask.ttlMin * 60_000).toISOString() };
}
/** The spot ask file holds one ask: ours is written only when no fresh ask already wants at least as many (the KPI capacity
 *  controller's own ask is never lowered) · null = keep the file as is. */
export function mergeCapacityAsk(existing: { extra: number } | null, mine: { extra: number; why: string; until: string }): { extra: number; why: string; until: string } | null {
  return existing && existing.extra >= mine.extra ? null : mine;
}

// ── route (decision) ────────────────────────────────────────────────────────────────────────────────────────────────
export function routeCandidate(c: Pick<Candidate, 'id' | 'title' | 'done'>, p: FleetConductorPolicy): { route: Route; why: string } {
  const text = `${c.title}\n${c.done}`;
  for (const r of p.route.rules) {
    if (r.id && !r.id.test(c.id)) continue;
    if (r.text && !r.text.test(text)) continue;
    return { route: r.route, why: r.why };
  }
  return { route: p.route.default, why: 'small cell — one capsule' };
}

// ── write ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export const branchOf = (c: Pick<Candidate, 'id' | 'kind'>, suffix = ''): string => {
  const base = `fleet/${c.kind}-${c.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  const safeSuffix = suffix.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return safeSuffix ? `${base}-${safeSuffix}` : base;
};

/** `{{name}}` → vars[name] (an unknown name stays visible — the verify node refuses a goal that still has one). */
export function fillTemplate(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? vars[k]! : m));
}

/** The brain's brief on one line · empty/absent → the cell's own title (never an empty Task line). */
export function briefOf(brain: string | null, c: Pick<Candidate, 'title' | 'done'>): string {
  const lines = (brain ?? '').split('\n').map(l => l.trim()).filter(Boolean);
  return lines.length ? lines.join(' ') : (c.title || c.done || '(no title)');
}

// The core sim proof names the scene for both the goal and the post-merge evidence.
function sceneRefFor(cell: string, world: string, contract?: GoalContract | null): string {
  const proof = contract?.core[0]?.proof;
  return proof?.kind === 'sim' && /^[a-z0-9-]+\/[A-Z][A-Z0-9-]*$/u.test(proof.ref)
    ? proof.ref : `${world}/${cell}`;
}

/** What `elanGoalId('ask', run)` starts every asked goal's id with. */
export const ASKED_GOAL = 'ELAN-ASK-';
/** The contract as goal `id` carries it. A PR repair takes over the claims and proofs of the cell that made the PR, but answers under
 *  its own id: with the original's name on it verify refused every such goal (12-20 → 12-23: 410 repairs, all silent). So does a piece of a
 *  split goal, `<goal>-<n>`: it carries the claims of the whole, and no piece ever started (12-23). ASKED-GOAL-KEEPS-ITS-CLAIMS: so does an
 *  asked goal, whose contract names the cell it is about: written anew or split, every one was refused (12-25: 7 asked goals). A `goal` with
 *  a space in it is what the cell is for, not a cell's name, so the cell's own id takes its place (12-26: 28 cells never started). */
export function contractFor(id: string, contract: GoalContract, p: FleetConductorPolicy): GoalContract {
  return contract.goal && contract.goal !== id && (/\s/.test(contract.goal.trim()) || repairPrOf(id, p) !== null || id.startsWith(ASKED_GOAL) || id.startsWith(`${contract.goal}-`) && /^\d+$/.test(id.slice(contract.goal.length + 1))) ? { ...contract, goal: id } : contract;
}

export function writeGoal(c: Candidate, brief: string, p: FleetConductorPolicy, hint = '', branch = branchOf(c)): string {
  const vars: Record<string, string> = {
    id: c.id, version: c.version, priority: c.priority, title: c.title || '(none)', done: c.done || '(none written — derive 2–4 observable done-when lines from the title)',
    scene_ref: sceneRefFor(c.id, c.world, c.contract),
    world: c.world, branch, repair_key: c.repairKey ?? '', brief, rules: p.templates.rules ?? '',
    checkout: c.kind === 'implement' || c.kind === 'sim-scene' || c.scenesOnly
      ? `git checkout -B ${branch} origin/main && git checkout -b ${branch}-$(bun -e 'process.stdout.write(crypto.randomUUID())')`
      : `git checkout -B ${branch} origin/main`,
    publish_branch: c.kind === 'implement' || c.kind === 'sim-scene' || c.scenesOnly ? '$(git branch --show-current)' : branchOf(c),
    publish_action: `base=$(git branch --show-current); b=$base; h=$(git rev-parse --short=12 HEAD); i=0; while :; do r=$(git ls-remote --refs origin refs/heads/$b) || exit 1; if [ -z "$r" ]; then if git push -u origin HEAD:refs/heads/$b; then break; fi; r=$(git ls-remote --refs origin refs/heads/$b) || exit 1; [ -n "$r" ] || exit 1; fi; i=$((i+1)); [ "$i" -le 100 ] || exit 1; b=$base-retry-$h-$i; git switch -c "$b" || exit 1; done`,
  };
  const change = c.kind === 'main-red' ? `Before changing the test, find whether the behaviour changed deliberately: search git log -S'<the product text the test speaks of>' -- <product files the test imports> and git log -- <file>. Decide whether the change was deliberate. Put exactly one standalone line in the pull request body: Behaviour changed by: #<number> — <product file> — <the changed line, as it stands on main>, or Behaviour changed by: none found. If none found, repair the product, never the test.` : '';
  const goal = [fillTemplate((c.scenesOnly ? p.templates['sim-scene'] : p.templates[c.kind]) ?? p.templates[p.board.defaultKind]!, vars), c.kind === 'sim-scene' || c.scenesOnly ? 'Asks for: scenes only' : '', change, hint].filter(Boolean).join('\n\n');
  // FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT (12-11: 27 hand missions and every capsule LAND-REPAIR goal refused at launch by
  // principles-lint core-edge-proof «Add one ## CONTRACT section» — the cell had the contract, the goal text dropped it)
  return c.contract ? `${goal.trimEnd()}\n\n${contractDocumentBlock(contractFor(c.id, c.contract, p))}\n` : goal;
}

/** OLD-GOAL-TEXT-STOPS-BODIES: a goal keeps the text it was written with, so one written before a step of the template changed still tells
 *  its body the old rule. That one step is replaced by the template's step of today; every other line stays. null = nothing old in it. */
export function withCurrentStep(id: string, goal: string, p: Pick<FleetConductorPolicy, 'write' | 'templates'>): string | null {
  const { starts, says } = p.write.oldStep, old = goal.split('\n').find(line => line.startsWith(starts) && line.includes(says));
  const now = Object.values(p.templates).flatMap(t => t.split('\n')).find(line => line.startsWith(starts));
  return old && now && !now.includes(says) ? goal.replace(old, () => fillTemplate(now, { id })) : null;
}

// ── verify (goal contract) ──────────────────────────────────────────────────────────────────────────────────────────
export function verifyGoal(id: string, goal: string, p: FleetConductorPolicy): string[] {
  const errors: string[] = [];
  for (const need of p.verify.mustContain) {
    const want = fillTemplate(need, { id });
    if (!goal.includes(want)) errors.push(`missing «${want}»`);
  }
  const left = goal.match(/\{\{[a-z][a-z0-9_]*\}\}/g);
  if (left) errors.push(`unfilled ${[...new Set(left)].join(' ')}`);
  // FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the launch lint (principles-lint core-edge-proof @launch) refuses a goal without a complete
  // contract on the host — refuse it here instead, one row naming the cell, before a host slot and a launch are spent
  const contract = contractFromDocument(goal);
  if ('error' in contract) errors.push(`contract: ${contract.error} — the cell has no complete goal-contract@1 on the board`);
  else if (contract.legacy || contract.incomplete?.length) errors.push(`contract: incomplete ${(contract.incomplete ?? []).join(', ')}`);
  else if (contract.value.goal && contract.value.goal !== id) errors.push(`contract: goal ${contract.value.goal} does not match ${id}`);
  return errors;
}

// ── harvest (parse.py · harvest.sh) ─────────────────────────────────────────────────────────────────────────────────
export interface BatchEnvelopeLite extends Partial<CapsuleCode> { readonly reportedReason?: string; readonly graphRunId?: string; readonly stageTimings?: readonly import('../../worker/child-harness-graph.js').CapsuleStageTiming[]; readonly id: string; readonly state: string; readonly summary: string; readonly reply?: string; readonly refusal?: string; readonly body?: string; readonly residence?: ResidenceReceipt; readonly rssPeakMb?: number; readonly toolCalls?: number; readonly measurement?: { driver?: string; rss_mb?: number | null; body_mb?: number; check_mb?: number; minutes?: number; tool_calls?: number | null };
  /** the launcher ran the goal's test on main itself: the envelope came from no brain */ readonly testedGreen?: true;
  /** the brain-supply receipt's brain name: what the capsule really thought with */ readonly brainRan?: string;
  /** a subagent asks for no brain by name: it says who answered it. The brain is then the one of its batch */ readonly answered?: true; /** what it did on its graph */ readonly walk?: string }
export interface BatchOut { readonly slots: number | null; readonly envelopes: readonly BatchEnvelopeLite[] }

/** `eln fleet batch --json` output (noise before the first `{` allowed) → slots ⊕ envelopes · null = not a batch result. */
export function parseBatchOut(text: string): BatchOut | null {
  const i = text.indexOf('{');
  if (i < 0) return null;
  let d: unknown;
  try { d = JSON.parse(text.slice(i)); } catch { return null; }
  if (!isRec(d) || !Array.isArray(d.envelopes)) return null;
  const plan = isRec(d.plan) ? d.plan : {};
  const slotsRec = isRec(plan.slots) ? plan.slots : {};
  const slots = typeof slotsRec.slots === 'number' ? slotsRec.slots : null;
  const envelopes = d.envelopes.filter(isRec).map(e => ({ ...(typeof e.graphRunId === 'string' && /^[A-Za-z0-9._-]+$/.test(e.graphRunId) ? { graphRunId: e.graphRunId } : {}), ...(Array.isArray(e.stageTimings) && e.stageTimings.length <= 200 && e.stageTimings.every((v: unknown) => isRec(v) && typeof v.node === 'string' && ['implement', 'gate', 'review', 'rework', 'main-sync', 'regate', 'open-pr'].includes(v.node) && typeof v.startedAt === 'string' && Number.isFinite(Date.parse(v.startedAt)) && (v.endedAt === null && v.minutes === null || typeof v.endedAt === 'string' && Number.isFinite(Date.parse(v.endedAt)) && typeof v.minutes === 'number' && Number.isFinite(v.minutes) && v.minutes >= 0 && Math.abs(v.minutes * 60000 - (Date.parse(v.endedAt) - Date.parse(v.startedAt))) < 1)) ? { stageTimings: e.stageTimings as unknown as import('../../worker/child-harness-graph.js').CapsuleStageTiming[] } : {}), ...classifyCapsuleStage(e), reportedReason: typeof e.reason === 'string' ? e.reason : '', body: typeof e.body === 'string' ? e.body : undefined, ...(e.testedGreen === true || (e.lane === 'launch' && e.workerId === null) ? { testedGreen: true as const } : {}), ...(Array.isArray(e.answeredBy) && e.answeredBy.length ? { answered: true as const } : {}), ...(isRec(e.selectedBrain) && typeof e.selectedBrain.name === 'string' ? { brainRan: e.selectedBrain.name } : {}), rssPeakMb: typeof e.rssPeakMb === 'number' ? e.rssPeakMb : undefined, ...(typeof e.toolCalls === 'number' ? { toolCalls: e.toolCalls } : {}), measurement: isRec(e.measurement) ? e.measurement : undefined, residence: readResidence(e.residence), ...(typeof e.refusal === 'string' ? { refusal: e.refusal } : {}), ...(walkLine(e.reply) ? { walk: walkLine(e.reply)! } : {}), id: String(e.id ?? ''), state: String(e.state ?? ''), summary: String(e.summary ?? ''), ...(typeof e.reply === 'string' ? { reply: e.reply } : {}) }));
  return { slots, envelopes };
}

export interface ChildResult { readonly id: string; readonly pr: number | null; readonly head: string | null; readonly world: string | null; readonly cell: string | null }

/** The `CHILD_RESULT <id> pr=<n> head=<sha> … [evidence=eln sim run <world>/<cell>]` line of an envelope summary · null = none. */
export function childResultOf(summary: string): ChildResult | null {
  const m = /CHILD_RESULT (\S+) pr=(\d+|none)(?: head=(\S+))?/.exec(summary);
  if (!m) return null;
  const ev = /evidence=eln sim run ([a-z0-9-]+)\/(\S+?)(?:\s|$)/.exec(summary.slice(m.index));
  return { id: m[1]!, pr: m[2] === 'none' ? null : Number(m[2]), head: m[3] ?? null, world: ev?.[1] ?? null, cell: ev && m[1]!.startsWith('SCENE-AUTHOR-') ? m[1]! : ev?.[2] ?? null };
}

/** FLEET-HARVEST-GRAPH-PR (12-04 live: the fleet's first PR #42746 came back `done` as «graph pr-opened … pr <url>» — the graph
 *  engine's own summary, no CHILD_RESULT line — and was carded «unclassified» instead of queued for pregate). A done envelope whose
 *  graph opened its PR answers the same result; the goal row supplies the board cell (repair goals carry no cell). */
export function graphOpenedPrOf(summary: string, goal: { readonly id: string; readonly world: string }, isCell: boolean): ChildResult | null {
  if (!/\bgraph pr-opened\b/.test(summary)) return null;
  const m = /\bpr https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)\b/.exec(summary);
  if (!m) return null;
  return { id: goal.id, pr: Number(m[1]), head: null, world: isCell && goal.world ? goal.world : null, cell: isCell ? goal.id : null };
}

// ── ship (SPOT-SHIP-VIA-HQ) ─────────────────────────────────────────────────────────────────────────────────────────
const safeBranch = (b: string): boolean => /^[A-Za-z0-9._/-]+$/.test(b) && !b.includes('..') && !b.startsWith('/') && !b.endsWith('/') && !b.endsWith('.lock');
/** Finished work whose shipment HQ refused: the branch it kept, and the checkout when the mission named it. */
export function refusedShipment(summary: string, p: FleetConductorPolicy): { branch: string; repo?: string; expectedHead?: string } | null {
  const m = p.ship.refusedLine.exec(summary);
  if (!m?.[1] || !safeBranch(m[1])) return null;
  const head = /(?:^|\s)head=([a-f0-9]{40})(?=\s|$)/i.exec(summary.slice(m.index + m[0].length))?.[1];
  return { branch: m[1], ...(m[2] ? { repo: m[2] } : {}), ...(head ? { expectedHead: head.toLowerCase() } : {}) };
}

/** The branch a preemptible capsule left for HQ to ship (first `ship.branch_lines` match) · null = nothing to ship. Ref-safe only. */
export function shipBranchOf(summary: string, p: FleetConductorPolicy): string | null {
  for (const r of p.ship.branchLines) {
    const b = r.exec(summary)?.[1];
    if (b && b !== 'none' && b !== 'HEAD' && safeBranch(b)) return b;   // «branch=none» is a body saying it left nothing
  }
  return null;
}

/** A goal placed on a preemptible host: the push / `gh pr create` step becomes «commit only — HQ ships it» (`ship.goal_rewrite`). */
export function shipGoalText(goal: string, p: FleetConductorPolicy, noTypecheck = false): string {
  return [...(noTypecheck ? p.ship.noTypecheckRewrite : []), ...p.ship.goalRewrite].reduce((g, r) => g.replace(r.match, r.replace), goal);
}

// ── autopsy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** FLEET-INFRA-FAILURE-NO-ATTEMPT (pure): the infra pattern a failure text matches (the pattern's source) · null = a goal failure. */
export function infraFailureOf(text: string, p: FleetConductorPolicy): string | null {
  const head = failureHead(text);
  for (const r of p.infraFailure.patterns) if (r.test(head)) return r.source;
  return null;
}

export function classifyEnvelope(summary: string, p: FleetConductorPolicy, row?: Partial<CapsuleCode>): { cls: string; action: FailureAction; organ: string | null; pr?: number; onMain?: 'judge'; avoidHost?: boolean } {
  if (row && (!row.reason || row.reason === 'ok')) Object.assign(row, classifyCapsuleStage(summary));
  const head = failureHead(summary);   // the brain's quoted answer never picks a class (RELAY-LAST-ANSWER-IN-REASON)
  for (const c of p.autopsy.classes) {
    const m = c.match.exec(head);
    if (!m) continue;
    if (c.action !== 'repair') return { cls: c.cls, action: c.action, organ: c.organ, ...(c.onMain ? { onMain: c.onMain } : {}), ...(c.avoidHost ? { avoidHost: true } : {}) };
    // FLEET-SALVAGE-TO-REPAIR: the PR the failure left (first group) — none readable → a person's card under the same class
    const pr = Number(m[1]);
    return Number.isInteger(pr) && pr > 0 ? { cls: c.cls, action: 'repair', organ: c.organ, pr } : { cls: c.cls, action: 'human', organ: c.organ };
  }
  return { cls: 'unclassified', action: p.autopsy.defaultAction, organ: null };
}

/** Snapshot at harvest; later retries must not rewrite an earlier body's failure. */
export function fleetAbortRows(envelopes: readonly BatchEnvelopeLite[]) {
  return envelopes.filter(e => e.state !== 'done' && !childResultOf(e.summary)?.pr).map(e => ({
    id: e.id, body: e.body ?? (typeof e.measurement?.driver === 'string' ? e.measurement.driver : 'unknown'),
    reason: /\bimplement-abort=([a-z-]+)/.exec(e.summary)?.[1] ?? implementAbortClass(e.summary),
  }));
}

/** FLEET-YIELD-KPI (대표 12-06 23:4x «공급·구현 단계가 연방에 의해 돌아가게»): the implement funnel over the window — capsule runs
 *  harvested (envelopes) → PRs the conductor queued for pregate (local push ⊕ HQ ship) — and the top failure classes of the goals those
 *  batches ran. The owner (liaison-map 구현-공급 · DSP) reads `kpi.*` as its KPI; a breach names the top class (the prescription the
 *  autopsy classes already act on). null ratio = no run in the window (unmeasured, never a false zero). */
export function fleetYield(input: { events: ReadonlyArray<{ ts?: string; kind?: string; batch?: string; envelopes?: number; triageOnly?: boolean; aborts?: ReturnType<typeof fleetAbortRows> }>;
  batches: Readonly<Record<string, { goals: readonly string[]; outcomes?: ReadonlyArray<{ goal: string; class: string; failureClass?: string }> }>>; goals: Readonly<Record<string, { cls?: string; pr?: number | null }>>;
  pregates: ReadonlyArray<{ at?: string }> }, p: FleetConductorPolicy, now: Date) {
  const since = (min: number): string => new Date(now.getTime() - min * 60_000).toISOString();
  const w = since(p.yield.windowMin); const s = since(p.yield.shortWindowMin);
  const harvested = input.events.filter(e => e.kind === 'batch-harvested' && !e.triageOnly && (e.ts ?? '') >= w);
  const runs = harvested.reduce((n, e) => n + (e.envelopes ?? 0), 0);
  const prs = input.pregates.filter(x => (x.at ?? '') >= w).length;
  const prs30 = input.pregates.filter(x => (x.at ?? '') >= s).length;
  const abortsByBody: Record<string, Record<string, number>> = {};
  for (const e of harvested) for (const row of e.aborts ?? []) {
    const reasons = abortsByBody[row.body] ??= {};
    reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
  }
  const drops: Record<string, number> = {};
  for (const e of harvested) {
    const batch = input.batches[e.batch ?? ''];
    for (const id of batch?.goals ?? []) {
      const g = input.goals[id]; if (!g || g.pr) continue;
      const outcome = batch?.outcomes?.find(o => o.goal === id);
      if (outcome ? outcome.class === 'environment' : g.cls === 'environment') continue;
      const k = outcome ? outcome.failureClass ?? 'unclassified' : g.cls ?? 'unclassified';
      drops[k] = (drops[k] ?? 0) + 1;
    }
  }
  const top = Object.entries(drops).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cls, n]) => ({ cls, n }));
  return { at: now.toISOString(), windowMin: p.yield.windowMin, kpi: { goals_to_pr_ratio: runs > 0 ? Math.round((prs / runs) * 1000) / 1000 : null, prs_short: prs30, runs, prs, abort_reasons_by_body: abortsByBody, abort_batches_measured: harvested.filter(e => e.aborts !== undefined).length }, top_drops: top };
}

/** FLEET-MILESTONE-JUDGED-BY-CONDUCTOR: compare measured fleet results with each policy milestone without calling Claude. */
export function judgeMilestones(
  specs: readonly MilestoneSpec[],
  measures: Partial<Record<MilestoneSource, Readonly<Record<string, unknown>> | null>>,
  targets: Partial<Record<string, number | null>>,
  now: Date,
  runId: string,
): FleetMilestoneJudgement {
  let met = 0;
  let notMet = 0;
  let notMeasured = 0;
  const milestones: MilestoneJudgementItem[] = specs.map((spec) => {
    const sourceMap = measures[spec.source] ?? null;
    const raw = sourceMap ? sourceMap[spec.metric] : null;
    const measured = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const override = targets[spec.id];
    const target = typeof override === 'number' && Number.isFinite(override) && override > 0 ? override : spec.target;
    if (measured === null) {
      notMeasured++;
      return {
        id: spec.id,
        source: spec.source,
        metric: spec.metric,
        op: spec.op,
        target,
        measured: null,
        status: 'not measured',
        nextAction: spec.whenNotMeasured,
        reason: `${spec.source}.${spec.metric} unavailable`,
      };
    }
    const ok = spec.op === 'at_least' ? measured >= target : measured <= target;
    if (ok) {
      met++;
      return {
        id: spec.id,
        source: spec.source,
        metric: spec.metric,
        op: spec.op,
        target,
        measured,
        status: 'met',
        nextAction: spec.whenMet,
        reason: `${measured} ${spec.op === 'at_least' ? '>=' : '<='} ${target}`,
      };
    }
    notMet++;
    return {
      id: spec.id,
      source: spec.source,
      metric: spec.metric,
      op: spec.op,
      target,
      measured,
      status: 'not met',
      nextAction: spec.whenNotMet,
      reason: `${measured} ${spec.op === 'at_least' ? '<' : '>'} ${target}`,
    };
  });
  return {
    schema: 1,
    hour: now.toISOString().slice(0, 13),
    at: now.toISOString(),
    run: runId,
    judge: 'fleet-conductor',
    claudeUsed: false,
    summary: { met, notMet, notMeasured },
    milestones,
  };
}

/** FLEET-SALVAGE-TO-REPAIR (12-06 23:2x 대표 «공급도 무한하게»: 17 salvaged drafts sat carded to a person — the capsule had pushed its
 *  work to a draft PR when its own gate / review / merge failed, and nobody continued them). The repair goal for that PR: the repair
 *  kind's id (`LAND-REPAIR-<pr>` · the capsule starts on the PR head), the cell's board/priority/world, and a done-when that carries
 *  the cell's own done-when · null = the policy has no repair kind. */
export function salvageRepairOf(g: Pick<Candidate, 'id' | 'version' | 'priority' | 'title' | 'done' | 'world'>, pr: number, cls: string, p: FleetConductorPolicy): Candidate | null {
  const k = p.board.kinds.find(x => x.repairsPr);
  if (!k) return null;
  const id = `${k.prefix}${pr}`;
  return {
    id, version: g.version, priority: g.priority, kind: k.kind, world: g.world,
    title: `${cls} #${pr} of ${g.id} — ${g.title}`.slice(0, 300),
    done: `#${pr} passes the light pregate at its head and leaves draft · ${g.id} done-when: ${g.done}`,
    // the same contract a LAND-REPAIR cell carries on the board (land-graph repair-cell) — the launch lint asks for it
    contract: repairCellContract(id, pr, cls),
  };
}

// ── pregate (pgq.sh · onpass.sh) ────────────────────────────────────────────────────────────────────────────────────
export type PregateVerdict = 'pass' | 'red' | 'timeout' | 'requeue' | 'error' | 'merged' | 'closed';

/** One finished light pregate: its exit code ⊕ its last output line → verdict ⊕ the head it judged. */
export function pregateVerdict(rc: number, lastLine: string, p: FleetConductorPolicy): { verdict: PregateVerdict; head: string | null; why: string } {
  let status = ''; let head: string | null = null;
  const i = lastLine.indexOf('{');
  if (i >= 0) {
    try { const j = JSON.parse(lastLine.slice(i)) as Rec; status = typeof j.status === 'string' ? j.status : ''; head = typeof j.head === 'string' ? j.head : null; } catch { /* not JSON */ }
  }
  const why = lastLine.trim().slice(0, 160);
  // FLEET-PREGATE-MERGED-IS-DONE (12-04 #42746: «PREGATE_PR_NOT_OPEN pr=42746 state=MERGED» exit 3 was requeued on 4 gate hosts):
  // a PR that is no longer open is never pregated again — merged = done, closed = closed.
  const notOpen = p.pregate.notOpen.exec(lastLine)?.[1];
  if (notOpen) return { verdict: p.pregate.doneStates.includes(notOpen) ? 'merged' : 'closed', head, why };
  if (rc === p.pregate.timeoutExit) return { verdict: 'timeout', head, why: `exit ${rc} (timeout)` };
  if (rc === 0 && status === p.pregate.passStatus && head) return { verdict: 'pass', head, why: status };
  if (status === p.pregate.redStatus) {
    // PREGATE-INFRA-RED-NOT-REUSED (12-08 #44174: a host-fault RED was sealed as a final verdict — a same-head resubmit
    // never redispatched): a real focused RED reports the worker's receipt pointer (receipt · receiptSha256, the shape every
    // worker summary carries); an infra RED (release-worker-failed · a summary that never reached a receipt) has a reason
    // but no receipt pointer. A red that points at no receipt is unmeasured — a host fault, not a code verdict → requeue.
    const reason = (lastLine.slice(i >= 0 ? i : 0).match(/"reason"\s*:\s*"([^"]+)"/) ?? [])[1];
    const hasReceipt = /"(?:receipt|receiptSha256)"\s*:/.test(lastLine);
    if (!hasReceipt) return { verdict: 'requeue', head, why: `infra red: ${reason ?? why}` };
    return { verdict: 'red', head, why: status };
  }
  if (p.pregate.requeueExits.includes(rc)) return { verdict: 'requeue', head, why };
  // PREGATE-INFRA-RED-NOT-REUSED (same cell): a run that ended with no receipt pointer at all (RECEIPT_SYNC_RED · a
  // dead launcher's rc-only result) is unmeasured — never a sealed error. It requeues like the requeue exits above.
  if (status === 'RECEIPT_SYNC_RED' || (status === '' && !lastLine.trim())) return { verdict: 'requeue', head, why: `infra red: ${why || status || 'no output'}` };
  // The gate itself says it measured nothing (server too busy, base not measured, a step out of time): another server is asked, the head is not judged.
  if (status === 'ERROR') return { verdict: 'requeue', head, why };
  return { verdict: 'error', head, why: why || `exit ${rc}` };
}

export interface PregateHostFacts { readonly cpus: number; readonly load1: number; readonly ramFreeMb: number; readonly observedAt?: string }
/** Guardian memory is rounded GiB; stale or incomplete readings cannot justify extra gates. */
export function pregateFactsFromResource(f: { readonly ncpu?: number | null; readonly load1?: number | null; readonly loadAt?: string | null; readonly memAvailGb?: number | null } | undefined, nowMs: number, maxAgeMin: number): PregateHostFacts | null {
  const at = f?.loadAt ? Date.parse(f.loadAt) : NaN;
  if (!f || !Number.isFinite(at) || at > nowMs || (nowMs - at) / 60000 > maxAgeMin || typeof f.ncpu !== 'number' || typeof f.load1 !== 'number' || typeof f.memAvailGb !== 'number') return null;
  return { cpus: f.ncpu, load1: f.load1, ramFreeMb: f.memAvailGb * 1024, observedAt: f.loadAt! };
}
/** Conservative fallback for missing facts preserves progress without inventing capacity. */
export function pregateRoom(host: string, running: number, facts?: PregateHostFacts | null): { room: number; why: string } {
  if (!facts || !Number.isFinite(facts.cpus) || facts.cpus <= 0 || !Number.isFinite(facts.load1) || facts.load1 < 0 || !Number.isFinite(facts.ramFreeMb) || facts.ramFreeMb < 0)
    return { room: Math.max(0, 1 - running), why: 'missing resource facts · progress fallback one at a time' };
  const p = loadFleetPoolPolicy();
  const cost = p.bodies.gate;
  const f: BodyFact = { id: host, host, kind: 'gate', universe: 'prod', online: true, cpus: facts.cpus, load1: facts.load1, ramFreeMb: facts.ramFreeMb };
  const load = { ramMb: running * cost.rssMb, cpu: running * cost.cpu, byBody: {} };
  const room = bodyRoom(f, load, p);
  return { room, why: `room ${room} (ram ${facts.ramFreeMb}MB − reserved ${load.ramMb}MB; cpu ${facts.cpus} − load ${facts.load1} − reserved ${load.cpu})` };
}
/** Select only an eligible, untried host with gate room. */
export function nextPregateHost(eligible: readonly string[], tried: readonly string[], running: Readonly<Record<string, number>>, facts: Readonly<Record<string, PregateHostFacts | null>> = {}): string | null {
  return eligible.find(h => !tried.includes(h) && pregateRoom(h, running[h] ?? 0, facts[h]).room > 0) ?? null;
}

/** setproof.sh: the board done-criterion with the evidence command appended · null = it already names it. */
export function evidenceDone(current: string, cell: string, world: string, pr: number, p: FleetConductorPolicy, contract?: GoalContract | null): string | null {
  const ref = sceneRefFor(cell, world, contract);
  if (hasPassEvidence(current, 'eln sim run', ref)) return null;
  const line = fillTemplate(p.pass.evidenceLine, { world, cell, scene_ref: ref, pr: String(pr) });
  return current.trim() ? `${current.trim()} · ${line}` : line;
}

// ── place (launch.sh) ───────────────────────────────────────────────────────────────────────────────────────────────
/** One shell word, single-quoted. */
export const shellQuote = (v: string): string => `'${v.replaceAll("'", "'\\''")}'`;
/** SERVER-SHELL-IS-BASH: ssh gives a command to the login shell of the account. That of a Mac is zsh, which ends a whole script at a pattern that
 *  matches no file, so a captain at work there «did not answer» (12-28 21:47). What HQ sends is read by bash on every server. */
export const inBash = (script: string): string => `exec bash -c ${shellQuote(script)}`;
/** `~/x` → "$HOME"/'x' (the remote home, never this host's) · anything else quoted as is. */
export const remoteHomePath = (v: string): string => (v === '~' ? '"$HOME"' : v.startsWith('~/') ? `"$HOME"/${shellQuote(v.slice(2))}` : shellQuote(v));
export const sshArgvFor = (argv: readonly string[], hasInput: boolean): readonly string[] =>
  hasInput ? argv.filter((arg) => arg !== '-n') : argv;

/** The remote shell that makes sure the host's fleet checkout exists and sits on origin/main — a worktree of the host's HQ bare
 *  repository when it has one (no second object store), otherwise a fresh clone — then cds into it. Idempotent: an existing
 *  checkout is only fetched and detached. Every failing step names itself on stderr. */
/** FLEET-CHECKOUT-RACE-LOCK (12-21 07:5x KST: 106 «checkout-race» drops in 3 h — up to 5 missions on one host ran this bootstrap at
 *  once against the ONE fleet checkout: «cannot lock ref 'refs/remotes/origin/main': is at X but expected Y» · «invalid reference:
 *  FETCH_HEAD» · the judge butler's scene-author goals spent their retries on the same race). One host-wide lock (a mkdir — flock is
 *  missing on macOS) serialises the shared steps: create/move the fleet checkout, fetch, and (for a mission) add its own worktree.
 *  An old lock is recovered only when its recorded local holder is absent; ownerless legacy locks require manual inspection. */
export const fleetCheckoutLockLines = (p: FleetConductorPolicy): string[] => fleetLockLines(p, 'checkout-lock');
function fleetLockLines(p: FleetConductorPolicy, name: 'checkout-lock' | 'deps-lock'): string[] {
  // the lock sits beside the fleet checkout (placement.remote_repo) — no new home path
  return [
  `fleet_lock=${remoteHomePath(p.placement.remoteRepo)}'.${name}'`,
  'mkdir -p "$(dirname "$fleet_lock")" || { echo "fleet checkout: cannot create lock parent $fleet_lock" >&2; exit 83; }',
  'fleet_gate="$fleet_lock.guard"',
  // source: 내부 문서 `SIMKIT` and the existing 15-minute checkout lock bound above.
  'fleet_gate_enter() { fleet_gate_n=0; until mkdir "$fleet_gate" 2>/dev/null; do fleet_gate_n=$((fleet_gate_n + 1)); [ "$fleet_gate_n" -ge 900 ] && { echo "fleet checkout: cannot acquire lock guard $fleet_gate" >&2; return 1; }; sleep 1; done; }', // Wait for another contender's short, serialized lock inspection.
  'fleet_gate_leave() { rmdir "$fleet_gate" || { echo "fleet checkout: cannot release lock guard $fleet_gate" >&2; exit 83; }; }',
  'fleet_unlock() { fleet_gate_enter || return 1; if [ -f "$fleet_lock/owner.$$" ]; then rm "$fleet_lock/owner.$$" && rmdir "$fleet_lock" || echo "fleet checkout: cannot release lock $fleet_lock" >&2; fi; fleet_gate_leave; }',
  'fleet_lock_n=0',
  'while :; do',
  '  fleet_gate_enter || exit 83',
  '  if mkdir "$fleet_lock" 2>/dev/null; then',
  '    if ! : > "$fleet_lock/owner.$$"; then rmdir "$fleet_lock" 2>/dev/null; fleet_gate_leave; echo "fleet checkout: cannot record lock owner $fleet_lock" >&2; exit 83; fi',
  '    fleet_gate_leave; break',
  '  fi',
  '  if [ ! -d "$fleet_lock" ]; then fleet_gate_leave; echo "fleet checkout: cannot inspect lock $fleet_lock" >&2; exit 83; fi',
  // stat -c is GNU; stat -f is BSD/macOS. Neither failed read may become a timestamp.
  '  fleet_mtime=$(stat -c %Y "$fleet_lock" 2>/dev/null) || fleet_mtime=$(stat -f %m "$fleet_lock" 2>/dev/null) || { fleet_gate_leave; echo "fleet checkout: cannot read lock age $fleet_lock" >&2; exit 83; }',
  '  fleet_now=$(date +%s) || { fleet_gate_leave; echo "fleet checkout: cannot read clock" >&2; exit 83; }',
  '  case "$fleet_mtime:$fleet_now" in *[!0-9:]*|:*|*:) fleet_gate_leave; echo "fleet checkout: invalid lock age $fleet_lock" >&2; exit 83;; esac',
  // source: src/kit/fleet-conductor/index.ts — the existing 15-minute stale-lock threshold.
  '  if [ "$((fleet_now - fleet_mtime))" -gt 900 ]; then',
  '    fleet_owner_file=; for fleet_candidate in "$fleet_lock"/owner.*; do [ -f "$fleet_candidate" ] || continue; if [ -n "$fleet_owner_file" ]; then fleet_gate_leave; echo "fleet checkout: multiple lock owners $fleet_lock" >&2; exit 83; fi; fleet_owner_file=$fleet_candidate; done',
  '    if [ -z "$fleet_owner_file" ]; then fleet_gate_leave; echo "fleet checkout: old lock has no identifiable owner $fleet_lock; drain this host before manual recovery: docs/manual/MANUAL-fleet-checkout-lock-recovery.md" >&2; exit 83; fi',
  '    fleet_owner=${fleet_owner_file##*/owner.}',
  '    case "$fleet_owner" in ""|*[!0-9]*) fleet_gate_leave; echo "fleet checkout: invalid lock owner $fleet_lock" >&2; exit 83;; esac',
  '    fleet_pids=$(ps -e -o pid=) || { fleet_gate_leave; echo "fleet checkout: cannot inspect lock owner $fleet_lock" >&2; exit 83; }',
  '    fleet_alive=no; fleet_self=no; for fleet_pid in $fleet_pids; do case "$fleet_pid" in *[!0-9]*) fleet_gate_leave; echo "fleet checkout: invalid process list for $fleet_lock" >&2; exit 83;; esac; [ "$fleet_pid" = "$fleet_owner" ] && fleet_alive=yes; [ "$fleet_pid" = "$$" ] && fleet_self=yes; done',
  '    if [ "$fleet_self" != yes ]; then fleet_gate_leave; echo "fleet checkout: incomplete process list for $fleet_lock" >&2; exit 83; fi',
  '    if [ "$fleet_alive" = no ]; then',
  '      rm "$fleet_owner_file" && rmdir "$fleet_lock" || { fleet_gate_leave; echo "fleet checkout: could not remove stale lock $fleet_lock" >&2; exit 83; }',
  '    fi',
  '  fi',
  '  fleet_gate_leave',
  '  fleet_lock_n=$((fleet_lock_n + 1))',
  '  [ "$fleet_lock_n" -ge 900 ] && { echo "fleet checkout: lock $fleet_lock held over 15 min" >&2; exit 83; }',
  '  sleep 1', // Wait between lock attempts rather than busy-looping while a holder works.
  'done',
  ];
}

export function fleetCheckoutScript(p: FleetConductorPolicy, hqRepo = `~/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}`, headSha?: string, legacyRepo: string | undefined = loadHostLayout().current.repo): string {
  if (headSha) return pinnedFleetCheckout(p, hqRepo, headSha, legacyRepo);
  return [...fleetCheckoutLockLines(p), fleetCheckoutBody(p, hqRepo, legacyRepo), 'fleet_unlock'].join('\n');
}

function legacyRepoLinkLines(repo: string, remoteRepo: string, legacyRepo?: string): string[] {
  if (!legacyRepo || legacyRepo === remoteRepo) return [];
  const old = remoteHomePath(legacyRepo);
  return [
    `if [ ! -e ${repo}/.git ] && [ -e ${old}/.git ]; then`,
    `  if [ -d ${repo} ] && [ ! -L ${repo} ]; then rmdir ${repo} 2>/dev/null || true; fi`,
    `  if [ ! -e ${repo} ]; then mkdir -p "$(dirname ${repo})" && ln -s ${old} ${repo}; fi`,
    'fi',
  ];
}

/** A dispatched capsule borrows the warm mirror without moving the shared checkout or remote refs. */
function pinnedFleetCheckout(p: FleetConductorPolicy, hqRepo: string, sha: string, legacyRepo?: string): string {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid dispatched head SHA');
  const repo = remoteHomePath(p.placement.remoteRepo), mirror = remoteHomePath(hqRepo);
  const policy = capsuleBaseSyncPolicy();
  const fetch = `timeout ${policy.timeoutMs / 1000} git fetch -q --no-tags --no-write-fetch-head --refmap= ${shellQuote(policy.remote)} ${sha}`;
  return [
    // A finished checkout is only used here, so there is nothing to wait for (12-29: an answer of 45 seconds stood 9 minutes in line behind the worktrees of other work).
    // Finished = the last entry of its commit is there: git writes them in order, and a repository without a commit has none.
    `fleet_last=$(git -C ${repo} ls-tree --name-only HEAD 2>/dev/null | tail -1 || true)`,
    `if [ -z "$fleet_last" ] || [ ! -e ${repo}/"$fleet_last" ]; then`,
    ...fleetCheckoutLockLines(p),
    ...legacyRepoLinkLines(repo, p.placement.remoteRepo, legacyRepo),
    `if [ ! -e ${repo}/.git ]; then`,
    `  if [ -d ${mirror} ]; then`,
    `    cd ${mirror} || { fleet_unlock; exit 81; }`,
    `  else`,
    `    git init -q ${repo} && cd ${repo} && git remote add ${shellQuote(policy.remote)} ${shellQuote(p.placement.repoUrl)} || { fleet_unlock; exit 81; }`,
    `  fi`,
    // Use the same common-repository mkdir/owner protocol as acquireBaseFetchLock.
    `  fleet_common=$(git rev-parse --git-common-dir) && fleet_common=$(cd "$fleet_common" && pwd -P) || { fleet_unlock; exit 81; }`,
    '  fleet_base_lock="$fleet_common/elanous-fetch-coalesce/repository-fetch.lock"',
    '  mkdir -p "$fleet_common/elanous-fetch-coalesce" || { fleet_unlock; exit 81; }',
    '  fleet_base_unlock() { rm -f "$fleet_base_lock/owner.json"; rmdir "$fleet_base_lock" 2>/dev/null || true; }',
    '  fleet_base_n=0',
    '  while :; do',
    '    if [ ! -e "$fleet_base_lock.recovery" ] && mkdir "$fleet_base_lock" 2>/dev/null; then',
    '      printf \'{"pid":%s,"token":"%s"}\' "$$" "$$" > "$fleet_base_lock/owner.json"',
    '      if [ ! -e "$fleet_base_lock.recovery" ]; then break; fi',
    '      fleet_base_unlock',
    '    fi',
    '    fleet_base_n=$((fleet_base_n + 1))',
    `    [ "$fleet_base_n" -ge ${Math.ceil(policy.lockMs / 1000)} ] && { echo 'git worktree base sync failed — repository lock timed out' >&2; fleet_unlock; exit 82; }`,
    '    sleep 1',
    '  done',
    "  trap 'fleet_base_unlock; fleet_unlock' EXIT",
    `  git cat-file -e ${sha}^{commit} 2>/dev/null || ${fetch} || ${fetch} || { echo 'git worktree base sync failed — pinned bootstrap fetch' >&2; exit 82; }`,
    `  if [ -d ${mirror} ]; then git worktree add -q --detach ${repo} ${sha}; else git checkout -q --detach ${sha}; fi`,
    `  [ "$?" = 0 ] || { echo 'git worktree base sync failed — pinned bootstrap worktree' >&2; exit 82; }`,
    '  fleet_base_unlock',
    '  trap - EXIT',
    `fi`,
    'fleet_unlock',
    'fi',
    `cd ${repo} || exit 81`,
  ].join('\n');
}

/** The checkout steps without the lock (callers hold fleetCheckoutLockLines · every failing exit releases it). */
function fleetCheckoutBody(p: FleetConductorPolicy, hqRepo = `~/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}`, legacyRepo?: string): string {
  const repo = remoteHomePath(p.placement.remoteRepo); const src = remoteHomePath(hqRepo);
  const main = `'+refs/heads/main:refs/remotes/origin/main'`;
  const githubRepo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(p.placement.repoUrl)?.[1];
  return [
    // The lock here holds back our own launches only. Another program that fetches into the same repository moves origin/main under
    // this fetch («cannot lock ref … is at X but expected Y», 12-23 minim5); the next fetch finds the moved ref and passes.
    // One fetch gets this long, then git and everything it started ends with it: killed alone, git left its check of all objects running without a parent.
    `fleet_git() { fleet_timeout=$(command -v timeout || command -v gtimeout || true); \${fleet_timeout:+$fleet_timeout -k 5 ${p.missionDoor.fetchTimeoutSec}} git "$@"; }`,
    // A second and third try serve a moved ref. A fetch that ran out of time is not tried again: this server cannot do it now, another one can.
    'fleet_fetch() { for fleet_try in 1 2 3; do fleet_rc=0; fleet_git "$@" || fleet_rc=$?; case $fleet_rc in 0) return 0 ;; 124|137) echo "mission workspace preparation failed: git did not finish a fetch in time" >&2; return 1 ;; esac; done; return 1; }',
    // $1 = a branch of origin, $2 = the local ref for it. True when its commit already lies here, sent by HQ: then nothing is fetched. In a store that
    // leaves file contents out, git answers such a fetch by hashing every object it has (12-31, a Mac: over 16 min, 6 GB, a core for each body).
    'fleet_there() { fleet_tip=$(fleet_git ls-remote origin "$1" 2>/dev/null | cut -f1); [ -n "$fleet_tip" ] && GIT_NO_LAZY_FETCH=1 git cat-file -e "$fleet_tip^{tree}" 2>/dev/null && { [ -z "${2:-}" ] || git update-ref "$2" "$fleet_tip"; }; }',
    // An SSH agent can authenticate a headless checkout, including Git's own
    // lazy fetch subprocesses. Scope the rewrite to this repository and launch.
    // Only when the host's own HTTPS login fails: a forwarded agent dies with the launching ssh, and on a partial clone the
    // checkout then loses its missing blobs and holds index.lock for minutes (12-22 minim5, 11 launches in 3 h).
    ...(githubRepo ? [
      `if [ -S "\${SSH_AUTH_SOCK:-}" ] && [ -z "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}" ] && ! GIT_TERMINAL_PROMPT=0 git ls-remote -q ${shellQuote(p.placement.repoUrl)} HEAD >/dev/null 2>&1; then`,
      '  fleet_git_config=${GIT_CONFIG_COUNT:-0}',
      `  export "GIT_CONFIG_KEY_$fleet_git_config=url.ssh://git@github.com/${githubRepo}.insteadOf"`,
      `  export "GIT_CONFIG_VALUE_$fleet_git_config=https://github.com/${githubRepo}"`,
      '  export GIT_CONFIG_COUNT=$((fleet_git_config + 1))',
      'fi',
    ] : []),
    ...legacyRepoLinkLines(repo, p.placement.remoteRepo, legacyRepo),
    `if [ ! -e ${repo}/.git ]; then`,
    `  if [ -d ${src} ]; then`,
    `    mkdir -p "$(dirname ${repo})"`,
    `    { { (cd ${src} && fleet_there refs/heads/main refs/remotes/origin/main) || fleet_fetch --git-dir=${src} fetch -q origin ${main}; } && git --git-dir=${src} worktree prune && git --git-dir=${src} worktree add -q --detach ${repo} origin/main; } || { echo "fleet checkout: worktree add from ${hqRepo} failed" >&2; fleet_unlock; exit 81; }`,
    `  else`,
    `    mkdir -p "$(dirname ${repo})" && git clone -q ${shellQuote(p.placement.repoUrl)} ${repo} || { echo "fleet checkout: clone into ${p.placement.remoteRepo} failed" >&2; fleet_unlock; exit 81; }`,
    `  fi`,
    `fi`,
    `cd ${repo} && { fleet_there refs/heads/main refs/remotes/origin/main || fleet_fetch fetch -q origin ${main}; } && git checkout -q --detach origin/main || { echo "fleet checkout: ${p.placement.remoteRepo} could not move to origin/main" >&2; fleet_unlock; exit 82; }`,
  ].join('\n');
}

/** MISSION-WORKSPACE-DEPS (12-22): this door never gave a folder its dependencies, so a body met «Cannot find package» on its first test.
 *  Of the 29 missions of that day whose folder remained and whose answer was «needs decomposition», 28 had none. Before the agent starts the
 *  folder now goes through the door a subagent folder uses (worker/capsule-dependencies.ts of the host's installed build): a link to the
 *  host's sealed store for this lockfile, installed once when the store has not seen it. One mission at a time: eight installs at once took
 *  90–153 s each on a 16-core spot. A host whose build lacks that door installs into the folder. A failure names itself and is a host
 *  fault (infra_failure.patterns): the goal goes to another host and spends no attempt. */
function missionDependencyLines(p: FleetConductorPolicy): string[] {
  // The store is keyed by the lockfile alone, so a PR that changed only package.json would get a link that lacks its new package.
  const attach = 'const door = process.env.FLEET_DEPS_DOOR, tree = process.env.FLEET_DEPS_TREE; (await import(door)).attachCapsuleDependencies(tree, tree); '
    + 'const { missingManifestDependencies } = await import(door.replace("worker/capsule-dependencies", "git-fs/worktree")); '
    + 'if (missingManifestDependencies(`${tree}/node_modules`, `${tree}/package.json`).length) throw Error("the store lacks a declared package");';
  return [
    'if [ -f bun.lock ]; then',
    ...fleetLockLines(p, 'deps-lock'),
    `  fleet_limit=$(command -v timeout || command -v gtimeout || true); fleet_limit=\${fleet_limit:+$fleet_limit -k 10 ${p.missionDoor.depsTimeoutSec}}`,
    '  FLEET_DEPS_DOOR="$HOME/.local/share/elanous/current/node_modules/elanous/src/worker/capsule-dependencies.ts"; FLEET_DEPS_TREE=$PWD; export FLEET_DEPS_DOOR FLEET_DEPS_TREE',
    // called from the home folder: called from the checkout, the build would take the checkout for its own universe and write its state there
    `  fleet_said=$({ [ -f "$FLEET_DEPS_DOOR" ] && cd "$HOME" && $fleet_limit bun -e ${shellQuote(attach)}; } 2>&1 >/dev/null) || rm -rf node_modules apps/pwa/node_modules`, // never a half-filled folder
    '  for fleet_tree in . apps/pwa; do',
    '    [ -f "$fleet_tree/package.json" ] && [ -f "$fleet_tree/bun.lock" ] && [ ! -d "$fleet_tree/node_modules" ] || continue',
    // the second form serves a repair whose PR changed package.json without its lockfile · it never writes the lockfile
    '    fleet_said=$(cd "$fleet_tree" && { $fleet_limit bun install --frozen-lockfile || $fleet_limit bun install --no-save; } 2>&1 >/dev/null) && [ -d "$fleet_tree/node_modules" ] || {',
    // a repair may be here to resolve these very files: nobody else can make them installable
    `      ! { [ -s "$w/conflicts.txt" ] && grep -qE '(^|/)(bun\\.lock|package\\.json)$' "$w/conflicts.txt"; } || continue`,
    `      printf 'mission workspace preparation failed: dependencies of %s: %s\\n' "$fleet_tree" "$(printf %s "$fleet_said" | tail -n 3 | tr '\\n' ' ')" >&2; fleet_unlock; exit 84; }`,
    '  done',
    '  fleet_unlock',
    'fi',
  ];
}

/** REPAIR-HISTORY-DEEPEN (12-22 minim5: «refusing to merge unrelated histories»). Three hosts keep a shallow store whose main began on
 *  12-20 or later, so a repair of an older PR could not merge main. A missing branch point is fetched once, under the checkout lock.
 *  Still missing = this host's fault (infra_failure.patterns): no agent starts, no attempt is spent, another host takes it. */
function repairHistoryLines(p: FleetConductorPolicy, repairPr: number): string[] {
  return [
    `if ! git merge-base origin/main "$repair_head" >/dev/null; then`,
    `  git fetch -q --no-tags --no-write-fetch-head --shallow-since=${shellQuote(`${p.missionDoor.historyDays} days ago`)} origin '+refs/heads/main:refs/remotes/origin/main' || true`, // main alone: asked together with the PR head, git kept the old boundary
    `  git merge-base origin/main "$repair_head" >/dev/null || {`,
    `    echo "mission workspace preparation failed: PR ${repairPr} left main before the history of this host begins" >&2; fleet_unlock; exit 85; }`,
    'fi',
  ];
}

/** FLEET-CHECKOUT-CLONE — the work folder of one mission (`$w/tree`), made while the checkout lock is held and the shell stands in the
 *  host's fleet checkout, which the steps above have just moved to origin/main.
 *  S: every mission got a full checkout by `git worktree add`: 771 MB and 77,220 files each (01-01, a Mac of our own: 75 in one day, 56 GB;
 *     the disk went from 926 GB to 62 GB free and nothing removed them).
 *  C: the files of all those folders are the same files. On APFS a copy can share its blocks with the original until one side changes one.
 *  Q: how does a mission get its own registered worktree at exactly the asked commit without a second copy of every file?
 *  A: on a Mac, when the asked commit is the one the fleet checkout stands on and that checkout has no changed tracked file: register the
 *     worktree without files (`--no-checkout`), clone the tracked top entries of the fleet checkout into it (`cp -c`: blocks shared, a write
 *     on either side touches only that side), give it the checkout's index, let git re-read the files, and remove whatever the fleet checkout
 *     held that git does not track. Kept only when HEAD is the asked commit and `git status` with ignored files is empty; in every other
 *     case, and on every other system, the worktree is made the plain way as before. Measured 01-01 on that Mac: the same tree cost 97 MB
 *     cloned against 871 MB copied.
 *  세 얼굴: 관측 = `$w/checkout.how` (clone | plain, and why plain) / 판단 근거 = the four conditions in these lines / 수복과 인계 = any doubt
 *  takes the plain way; a failed clone is removed together with its registration first. */
export function fleetTreeLines(ref: string, detach = true): string[] {
  const plain = `git worktree add -q ${detach ? '--detach ' : ''}"$w/tree" ${ref} || { fleet_unlock; exit 1; }`;
  if (!detach || ref !== 'origin/main') return [plain, 'echo "plain: the asked commit is not the one the fleet checkout stands on" > "$w/checkout.how" 2>/dev/null || true'];
  return [
    'fleet_how=plain; fleet_why="this system does not share blocks between copies"',
    'if [ "$(uname -s)" = Darwin ]; then',
    '  fleet_sha=$(git rev-parse --verify -q "origin/main^{commit}") || fleet_sha=',
    '  if [ -z "$fleet_sha" ] || [ "$(git rev-parse --verify -q HEAD)" != "$fleet_sha" ]; then fleet_why="the fleet checkout does not stand on the asked commit"',
    '  elif [ -n "$(git status --porcelain --untracked-files=no 2>&1)" ]; then fleet_why="the fleet checkout has a changed file"',
    '  elif ! git worktree add -q --detach --no-checkout "$w/tree" "$fleet_sha" 2>/dev/null; then fleet_why="the worktree could not be registered"',
    '  else',
    '    fleet_why="the clone did not come out equal to the commit"',
    '    fleet_index=$(git rev-parse --path-format=absolute --git-path index) && fleet_tree_index=$(git -C "$w/tree" rev-parse --path-format=absolute --git-path index) &&',
    // -z: a name that is not plain ASCII comes quoted otherwise, and cp finds no such file (01-01: the first measured run fell back for one Korean file name)
    '      git ls-tree --name-only -z HEAD | xargs -0 -I{} cp -Rc "./{}" "$w/tree/" &&',
    '      cp "$fleet_index" "$fleet_tree_index" && { git -C "$w/tree" update-index -q --refresh >/dev/null 2>&1; git -C "$w/tree" clean -fdxq >/dev/null 2>&1; } &&',
    '      [ "$(git -C "$w/tree" rev-parse --verify -q HEAD)" = "$fleet_sha" ] && [ -z "$(git -C "$w/tree" status --porcelain --ignored 2>&1)" ] && fleet_how=clone',
    '    if [ "$fleet_how" != clone ]; then git worktree remove --force "$w/tree" >/dev/null 2>&1; rm -rf "$w/tree"; git worktree prune; fi',
    '  fi',
    'fi',
    `if [ "$fleet_how" != clone ]; then ${plain}; fi`,
    'if [ "$fleet_how" = clone ]; then echo clone > "$w/checkout.how"; else echo "plain: $fleet_why" > "$w/checkout.how"; fi 2>/dev/null || true',
  ];
}

/** The mission runs in its own worktree and inherits the bootstrap's Git transport. */
export function fleetMissionCheckoutScript(policy: FleetConductorPolicy, repairPr: number | null, hqRepo?: string, resume?: string, expectedHead?: string,
  mergeLimitMs = CAPSULE_MERGE_LIMIT_MS): string {
  if (resume && !/^(?:park\/[A-Za-z0-9._-]+\/[a-f0-9]{12}|capsule-base\/[a-f0-9]{40})$/.test(resume)) throw Error('Invalid resume branch');
  if (expectedHead && (!repairPr || !/^[a-f0-9]{40}$/i.test(expectedHead))) throw Error('Invalid pinned head');
  return [
    ...fleetCheckoutLockLines(policy),
    ...(resume?.startsWith('capsule-base/') && !repairPr ? [
      `cd ${remoteHomePath(policy.placement.remoteRepo)} && git cat-file -e ${resume}^{commit} || { echo 'seeded base unavailable' >&2; fleet_unlock; exit 1; }`,
    ] : [fleetCheckoutBody(policy, hqRepo)]),
    ...(repairPr ? [
      `if fleet_there refs/pull/${repairPr}/head; then repair_head=$fleet_tip; else`,
      `  fleet_fetch fetch -q origin pull/${repairPr}/head || { fleet_unlock; exit 1; }`,
      '  repair_head=$(git rev-parse --verify FETCH_HEAD) || { fleet_unlock; exit 1; }',
      'fi',
    ] : []),
    ...(expectedHead ? [`test "$repair_head" = '${expectedHead}' || { fleet_unlock; exit 1; }`] : []),
    ...(repairPr ? repairHistoryLines(policy, repairPr) : []),
    ...fleetTreeLines(repairPr ? 'origin/main' : resume ?? 'origin/main', !(resume && !repairPr && !resume.startsWith('capsule-base/'))),
    'fleet_unlock',
    'cd "$w/tree" || exit 1',
    ...(repairPr ? [
      // LAND-REPAIR-CONFLICT-HANDOFF: resolving a conflict with fresh main IS the repair goal's work. Keep the conflicted merge
      // (markers in the tree, MERGE_HEAD set) and hand its file list to the brain as $w/conflicts.txt. Any other merge failure
      // still stops before launch. Non-repair goals never reach this branch: they start on fresh main as before.
      // One second try for a merge that did not end or that failed without a conflict: git can ask the remote for a file the merge itself has just written, and
      // then that file is there. A merge that does not end twice was not measured here: the goal goes to another server and no try is counted.
      `fleet_merge_once() { \${fleet_timeout:+$fleet_timeout -k 5 ${Math.ceil(mergeLimitMs / 1000)}} git -c user.name=elanous-capsule -c user.email=capsule@elanous.invalid merge -q --no-edit "$1" >&2; }`,
      'fleet_merge() {',
      '  fleet_timeout=$(command -v timeout || command -v gtimeout || true)',
      '  for fleet_try in 1 2; do',
      '    fleet_rc=0; fleet_merge_once "$1" || fleet_rc=$?',
      '    [ "$fleet_rc" = 0 ] && return 0',
      '    case $fleet_rc in 124|137) ;; *) git diff --name-only --diff-filter=U > "$w/conflicts.txt" || return 1; [ -s "$w/conflicts.txt" ] && return 0 ;; esac',
      '    rm -f "$(git rev-parse --git-path index.lock)"',
      '    ${fleet_timeout:+$fleet_timeout -k 5 60} git reset -q --hard >&2 || break',
      '  done',
      '  case $fleet_rc in 124|137) echo "mission workspace preparation failed: the merge of $1 did not end in time on this server: not measured" >&2; exit 84 ;; esac',
      '  return 1',
      '}',
      'fleet_merge "$repair_head" || exit 1',
      ...(resume ? [`[ -s "$w/conflicts.txt" ] || { fleet_merge ${resume} && [ ! -s "$w/conflicts.txt" ]; } || exit 1`] : []),
    ] : []),
    ...missionDependencyLines(policy),
  ].join('\n');
}

/** LAND-REPAIR-CONFLICT-HANDOFF: files changed by `head` against `base` that still carry merge conflict markers.
 *  null = the check could not run (unknown refs or git failure) — the caller decides; [] = clean. */
export function conflictMarkerFiles(cwd: string, base: string, head: string): string[] | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  if (!/^[0-9a-f]{7,40}$/i.test(head)) return null;
  const git = (args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const changed = git(['diff', '--name-only', '--no-renames', '--diff-filter=AM', `${base}...${head}`]);
  if (changed.status !== 0) return null;
  const files = changed.stdout.split('\n').filter(Boolean);
  if (!files.length) return [];
  const grep = git(['grep', '-l', '-I', '-E', '^(<<<<<<<|>>>>>>>)( |$)|^=======$', head, '--', ...files]);
  if (grep.status === 1) return [];
  if (grep.status !== 0) return null;
  // `git grep <rev>` prints «rev:path»; keep files that also carry an opening or closing marker (a bare ======= line is common in docs)
  const hits = grep.stdout.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(':') + 1));
  const strong = git(['grep', '-l', '-I', '-E', '^(<<<<<<<|>>>>>>>)( |$)', head, '--', ...hits]);
  if (strong.status === 1) return [];
  if (strong.status !== 0) return null;
  return strong.stdout.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(':') + 1)).sort();
}
