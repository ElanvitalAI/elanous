import { readShare, stageOrder, type StageShare } from './stage-share.js';
import { classifyCapsuleStage, type CapsuleCode } from '../../worker/capsule-stage.js';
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
import { resolveHostRef, type HostLayout } from '../../worker/host-layout.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import { parse as parseYaml } from 'yaml';
import { resolveBoardTokensLive } from '../../release-loop/release-line.js';
import { contractDocumentBlock, contractFromDocument, parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { repairCellContract } from '../../land-graph/repair-cell.js';
import { parseForeignPrPolicy, type ForeignPrPolicy } from './foreign-pr.js';

export type GoalKind = string;
export type Route = 'goal' | 'decompose' | 'human';
/** `repair` (FLEET-SALVAGE-TO-REPAIR): the failure left an open PR (the class match's first group = its number) — the goal hands its
 *  work to a repair goal on that PR (the repair kind's id) instead of a person's card · no number in the summary = a person's card. */
export type FailureAction = 'retry' | 'organ' | 'human' | 'next' | 'repair';

export interface BoardItem {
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

export interface Candidate {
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
  /** the cell's complete goal-contract@1 · absent = the cell has none (the verify node refuses the goal — never a launch) */
  readonly contract?: GoalContract;
}

export interface RouteRule { readonly route: Route; readonly id?: RegExp; readonly text?: RegExp; readonly why: string }
export interface FailureClassRule { readonly cls: string; readonly match: RegExp; readonly action: FailureAction; readonly organ: string | null;
  /** CARDED-NO-PR-RECARD: `judge` = before the retry, a main commit naming the cell hands it to the judge butler's path (that PR as
   *  the cell's evidence · the goal ends · never done) — only a cell main does not name is re-authored */
  readonly onMain?: 'judge';
  /** CARDED-NO-PR-RECARD: the retry leaves the host it failed on (its account / brain pin) — the next placement takes another */
  readonly avoidHost?: boolean }

export interface FleetConductorPolicy {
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
  readonly write: { readonly role: string; readonly briefLinesMax: number; readonly instruction: string; readonly perTick: number; readonly concurrency: number; readonly brainTimeoutSec: number };
  readonly verify: { readonly mustContain: readonly string[] };
  readonly placement: {
    readonly purpose: string;
    readonly batchGoalsUnmeasured: number;
    readonly retryMax: number;
    readonly account: {
      readonly env: string; readonly use: string; readonly provider: string;
      /** SPOT-IMPLEMENT-ROLE: a preemptible host (resource fact `preemptible`) never gets the codex pin — the same llm-accounts route
       *  is asked for `provider` there and the capsule's brain rides `providerEnv` ⊕ `modelEnv` (the key arrives by `eln secret lease`). */
      readonly preemptible: { readonly provider: string; readonly providerEnv: string; readonly modelEnv: string; readonly fallbackProvider?: string };
      /** FLEET-CAPSULE-MIX (대표 12-06 «GLM 으로도 구현 많이» ⊕ «비율은 루브릭 하나»): a permanent host's capsule brain is drawn from this
       *  mix.yaml row (base × pace rubric) per batch, among `payers` — `provider` (codex) pins an account, any other payer rides
       *  `providerEnv` ⊕ `modelEnv` once the host's brain door says it can think there. Absent = the codex pin only. */
      readonly mix?: { readonly use: string; readonly payers: readonly string[]; readonly providerEnv: string; readonly modelEnv: string; readonly brainRole: string };
    };
    /** the host's fleet checkout (`~/…` = under the remote $HOME) — made on first launch when missing */
    readonly remoteRepo: string;
    /** cloned when the host has no HQ bare repository (resource-facts DEFAULT_HQ_REPO_SEGMENTS) to take a worktree of */
    readonly repoUrl: string;
    /** a launch that failed moves to the next host; no new host is started past this many seconds of the place node */
    readonly placeBudgetSec: number;
    /** SPOT-HAND-FLEET-BODY: on a spot, batch room may follow RAM (÷ spotGibPerBatch) when that exceeds the CPU room. */
    readonly spotGibPerBatch: number;
    /** FLEET-HOST-MULTI-BATCH: placed batches one host runs at once — min(hostBatchesMax, ⌊ncpu ÷ hostCoresPerBatch⌋), ≥ 1 */
    readonly hostBatchesMax: number;
    readonly hostCoresPerBatch: number;
    readonly remoteWork: string;
    readonly sshArgv: readonly string[];
    readonly scpArgv: readonly string[];
    readonly launchTimeoutSec: number;
    readonly readTimeoutSec: number;
    readonly spawnMaxBufferBytes: number;
    /** FLEET-SPOT-IDLE-LOST-BATCH: a placed batch whose host left the route purpose (a reclaimed spot) and is older than this is lost —
     *  its goals are placed again without an attempt and its host is never read again */
    readonly lostAfterMin: number;
    /** FLEET-BATCH-LIVENESS: harvest ticks in a row a host may not answer before its batch is lost */
    readonly unreachableTicks: number;
    /** FLEET-ROOM-EXCLUDE-STUCK: a place-stuck list older than this (a few place ticks) no longer counts — the goals take room again */
    readonly stuckTtlMin: number;
  };
  /** SPOT-SHIP-VIA-HQ: a preemptible host's capsule never pushes or opens a PR — HQ fetches its branch, pushes it, opens the draft PR */
  readonly ship: {
    readonly env: Readonly<Record<string, string>>;
    /** group 1 = the branch to ship (first match on the envelope summary) */
    readonly branchLines: readonly RegExp[];
    readonly goalRewrite: readonly { readonly match: RegExp; readonly replace: string }[];
    readonly cwd: string;
    readonly gitSsh: string;
    readonly fetchRefPrefix: string;
    readonly remote: string;
    readonly base: string;
    readonly labels: readonly string[];
    readonly titlePrefix: string;
    readonly retryMax: number;
    readonly timeoutSec: number;
    /** FLEET-SPOT-IDLE-LOST-BATCH: no new ship starts past this many seconds of the harvest node (the rest ship next tick) */
    readonly budgetSec: number;
  };
  /** recardPerTick: carded goals the current classes re-route per tick (FLEET-UNCLASSIFIED-RECLASSIFY) */
  readonly autopsy: { readonly classes: readonly FailureClassRule[]; readonly defaultAction: FailureAction; readonly recardPerTick: number; /** CARDED-NO-PR-RECARD: main subjects an on_main class reads */ readonly onMainScan: number; readonly splitWhenSpent: readonly string[]; readonly splitNow: readonly string[];
    /** REAUTHOR-INHERITS-GOAL-CONTRACT: autopsy.reauthor_max — re-authorings (recard · rewrite_on_retry) one goal row (one cell · one
     *  LAND-REPAIR PR) gets in total. Cumulative: a revive or a new head never resets it · spent = a card. Absent = unbounded. */
    readonly reauthorMax?: number };
  /** FLEET-INFRA-FAILURE-NO-ATTEMPT: a capsule that died of its host (disk full · git spawn · ssh) is a host failure, not a goal
   *  failure — it never spends `placement.retry_max`, the host leaves placement for `hostCooldownMin`, the goal is placed again
   *  (at most `requeueMax` such re-places, then one card). */
  readonly infraFailure: { readonly patterns: readonly RegExp[]; readonly noHoldPatterns: readonly RegExp[]; readonly legacyTrySegment: RegExp; readonly hostCooldownMin: number; readonly requeueMax: number };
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
  readonly mix: { readonly featureShare: number; readonly stageShare?: StageShare };
  readonly pass: { readonly evidenceLine: string };
  readonly notify: { readonly from: string; readonly to: string };
  readonly lock: { readonly staleMin: number };
  /** FLEET-YIELD-KPI: the implement funnel the report node writes for the owner's KPI (agent home `home` · file `file`) */
  readonly missionDoor: { readonly probeTimeoutSec: number; readonly leaseArgv: readonly string[] };
  readonly yield: { readonly windowMin: number; readonly shortWindowMin: number; readonly explorationShare: number; readonly flipMargin: number; readonly noReplyMin: number; readonly maxSilentMissions: number; readonly missionDeadlineMin: number; readonly missionRelay: boolean; readonly relayMissionsMax: number; readonly forcedCapsule: boolean; readonly home: string; readonly file: string };
  readonly templates: Readonly<Record<string, string>>;
  /** FLEET-NO-PUSH-FOREIGN-PR: who may push to a repaired PR's branch (src/kit/fleet-conductor/foreign-pr.ts) */
  readonly foreignPr: ForeignPrPolicy;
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
  const p = rec(d.placement, 'placement');
  const acc = rec(p.account, 'placement.account');
  const sh = rec(d.ship, 'ship');
  const shipEnv = rec(sh.env, 'ship.env');
  for (const [k, x] of Object.entries(shipEnv)) if (typeof x !== 'string' || !/^[A-Za-z0-9_]+$/.test(k) || !/^[A-Za-z0-9._:/-]+$/.test(x)) throw new Error(`fleet-conductor policy: ship.env.${k} must be a plain value`);
  const ship: FleetConductorPolicy['ship'] = {
    env: shipEnv as Record<string, string>,
    branchLines: strs(sh, 'branch_lines', 'ship').map((x, i) => re(x, `ship.branch_lines[${i}]`)),
    goalRewrite: (Array.isArray(sh.goal_rewrite) ? sh.goal_rewrite : []).map((x, i) => { const o = rec(x, `ship.goal_rewrite[${i}]`); return { match: re(o.match, `ship.goal_rewrite[${i}].match`), replace: str(o, 'replace', `ship.goal_rewrite[${i}]`) }; }),
    cwd: str(sh, 'cwd', 'ship'), gitSsh: str(sh, 'git_ssh', 'ship'), fetchRefPrefix: str(sh, 'fetch_ref_prefix', 'ship'), remote: str(sh, 'remote', 'ship'),
    base: str(sh, 'base', 'ship'), labels: strs(sh, 'labels', 'ship', true), titlePrefix: str(sh, 'title_prefix', 'ship'),
    retryMax: num(sh, 'retry_max', 'ship'), timeoutSec: num(sh, 'timeout_sec', 'ship'), budgetSec: num(sh, 'budget_sec', 'ship'),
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
    return { cls: str(o, 'class', at), match: re(o.match, `${at}.match`), action, organ: typeof o.organ === 'string' && o.organ ? o.organ : null,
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
  const defaultKind = str(b, 'default_kind', 'board');
  for (const k of [defaultKind, ...kinds.map(x => x.kind)]) if (!templates[k]) throw new Error(`fleet-conductor policy: templates.${k} missing`);
  return {
    board: {
      lookahead: num(b, 'lookahead', 'board', false), goalsPerTickMax: num(b, 'goals_per_tick_max', 'board'), confirmClosedPerTick: num(b, 'confirm_closed_per_tick', 'board'), retakenHistoryMax: num(b, 'retaken_history_max', 'board'), throughputFreshMin: num(b, 'throughput_fresh_min', 'board'), eligible: eligibleOf(rec(b.eligible, 'board.eligible')),
      setArgv: strs(b, 'set_argv', 'board'), env,
      timeoutSec: num(b, 'timeout_sec', 'board'), priorities: strs(b, 'priorities', 'board'), statuses: strs(b, 'statuses', 'board'),
      evidenceMarker: str(b, 'evidence_marker', 'board'), skip: strs(b, 'skip', 'board', true),
      kinds, defaultKind, worlds, defaultWorld: str(b, 'default_world', 'board'),
      roster: rosterOf(b.roster),
    },
    route: { rules, default: routeDefault },
    cards: { from: str(c, 'from', 'cards'), to: str(c, 'to', 'cards') },
    write: { role: str(w, 'role', 'write'), briefLinesMax: num(w, 'brief_lines_max', 'write'), instruction: str(w, 'instruction', 'write'), perTick: num(w, 'per_tick', 'write'), concurrency: num(w, 'concurrency', 'write'), brainTimeoutSec: num(w, 'brain_timeout_sec', 'write') },
    verify: { mustContain: strs(v, 'must_contain', 'verify') },
    placement: {
      purpose: str(p, 'purpose', 'placement'), batchGoalsUnmeasured: num(p, 'batch_goals_unmeasured', 'placement'), retryMax: num(p, 'retry_max', 'placement', false),
      account: { env: str(acc, 'env', 'placement.account'), use: str(acc, 'use', 'placement.account'), provider: str(acc, 'provider', 'placement.account'),
        preemptible: ((pe) => ({ provider: str(pe, 'provider', 'placement.account.preemptible'), providerEnv: str(pe, 'provider_env', 'placement.account.preemptible'),
          modelEnv: str(pe, 'model_env', 'placement.account.preemptible'),
          ...(pe.fallback_provider !== undefined ? { fallbackProvider: str(pe, 'fallback_provider', 'placement.account.preemptible') } : {}) }))(rec(acc.preemptible, 'placement.account.preemptible')),
        ...(acc.mix === undefined ? {} : ((m) => ({ mix: { use: str(m, 'use', 'placement.account.mix'), payers: strs(m, 'payers', 'placement.account.mix'),
          providerEnv: str(m, 'provider_env', 'placement.account.mix'), modelEnv: str(m, 'model_env', 'placement.account.mix'),
          brainRole: str(m, 'brain_role', 'placement.account.mix') } }))(rec(acc.mix, 'placement.account.mix'))) },
      remoteRepo: resolveHostRef(p.remote_repo, 'fleet-conductor policy: placement.remote_repo', layout), repoUrl: str(p, 'repo_url', 'placement'),
      placeBudgetSec: num(p, 'place_budget_sec', 'placement'),
      hostBatchesMax: fleet.batches_max, spotGibPerBatch: fleet.spot_gib_per_batch, hostCoresPerBatch: fleet.cores_per_batch, remoteWork: resolveHostRef(p.remote_work, 'fleet-conductor policy: placement.remote_work', layout),
      sshArgv: strs(p, 'ssh_argv', 'placement'), scpArgv: strs(p, 'scp_argv', 'placement'),
      launchTimeoutSec: num(p, 'launch_timeout_sec', 'placement'), readTimeoutSec: num(p, 'read_timeout_sec', 'placement'),
      spawnMaxBufferBytes: num(p, 'spawn_max_buffer_bytes', 'placement'), lostAfterMin: num(p, 'lost_after_min', 'placement'), unreachableTicks: num(p, 'unreachable_ticks', 'placement'), stuckTtlMin: num(p, 'stuck_ttl_min', 'placement'),
    },
    ship,
    autopsy: { classes, defaultAction, recardPerTick: num(a, 'recard_per_tick', 'autopsy'), onMainScan: num(a, 'on_main_scan', 'autopsy'), splitWhenSpent: strs(a, 'split_when_spent', 'autopsy', true), splitNow: strs(a, 'split_now', 'autopsy', true),
      ...(a.reauthor_max === undefined ? {} : { reauthorMax: num(a, 'reauthor_max', 'autopsy', false) }) },
    infraFailure: ((x) => ({ patterns: strs(x, 'patterns', 'infra_failure').map((v, i) => re(v, `infra_failure.patterns[${i}]`)),
      noHoldPatterns: (x.no_hold_patterns === undefined ? [] : strs(x, 'no_hold_patterns', 'infra_failure', true))
        .map((v, i) => re(v, `infra_failure.no_hold_patterns[${i}]`)),
      legacyTrySegment: re(x.legacy_try_segment, 'infra_failure.legacy_try_segment'),
      hostCooldownMin: num(x, 'host_cooldown_min', 'infra_failure'), requeueMax: num(x, 'requeue_max', 'infra_failure', false) }))(rec(d.infra_failure, 'infra_failure')),
    autopsyRewriteOnRetry: strs(a, 'rewrite_on_retry', 'autopsy', true),
    pregate: {
      purpose: str(g, 'purpose', 'pregate'), script: str(g, 'script', 'pregate'), cwd: str(g, 'cwd', 'pregate'),
      timeoutSec: num(g, 'timeout_sec', 'pregate'), timeoutExit: num(g, 'timeout_exit', 'pregate'), requeueExits,
      requeueMax: num(g, 'requeue_max', 'pregate', false), passStatus: str(g, 'pass_status', 'pregate'), redStatus: str(g, 'red_status', 'pregate'),
      notOpen: re(g.not_open, 'pregate.not_open'), doneStates: strs(g, 'done_states', 'pregate'),
      repairBoards: (Array.isArray(g.repair_boards) ? g.repair_boards : []).map((b, i) => ({ kind: str(rec(b, `pregate.repair_boards[${i}]`), 'kind', `pregate.repair_boards[${i}]`), version: re(rec(b, `pregate.repair_boards[${i}]`).version, `pregate.repair_boards[${i}].version`) })),
    },
    capacity: { ask: { maxExtra: num(capAsk, 'max_extra', 'capacity.ask'), ttlMin: num(capAsk, 'ttl_min', 'capacity.ask') } },
    mix: { featureShare: share, stageShare: readShare(rec(d.mix, 'mix').stage_share) },
    pass: { evidenceLine: str(ps, 'evidence_line', 'pass') },
    notify: { from: str(n, 'from', 'notify'), to: str(n, 'to', 'notify') },
    lock: { staleMin: num(l, 'stale_min', 'lock') },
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
      const explorationShare = num(y, 'exploration_share', 'yield', true);
      const flipMargin = num(y, 'flip_margin', 'yield');
      if (explorationShare >= 0.5 || flipMargin > 1) throw new Error('fleet-conductor policy: invalid exploration share or flip margin');
      const maxSilentMissions = num(y, 'max_silent_missions', 'yield', true);
      if (!Number.isSafeInteger(maxSilentMissions)) throw new Error('fleet-conductor policy: max_silent_missions must be an integer');
      const noReplyMin = num(y, 'no_reply_min', 'yield', true);
      const missionDeadlineMin = num(y, 'mission_deadline_min', 'yield', true);
      if (missionDeadlineMin <= noReplyMin) throw new Error('fleet-conductor policy: mission deadline must exceed no-reply threshold');
      return { windowMin: num(y, 'window_min', 'yield', true), shortWindowMin: num(y, 'short_window_min', 'yield'),
        explorationShare, flipMargin, noReplyMin, maxSilentMissions, missionDeadlineMin, missionRelay, relayMissionsMax, forcedCapsule, home, file };
    })(rec(d.yield, 'yield')),
    missionDoor: ((door) => {
      const leaseArgv = strs(door, 'lease_argv', 'mission_door');
      if (leaseArgv.filter(arg => arg === '{host}').length !== 1 || leaseArgv[0] === '{host}') {
        throw new Error('fleet-conductor policy: mission_door.lease_argv requires a {host} argument');
      }
      return { leaseArgv, probeTimeoutSec: num(door, 'probe_timeout_sec', 'mission_door') };
    })(rec(d.mission_door, 'mission_door')),
    templates,
    foreignPr: parseForeignPrPolicy(d.foreign_pr),
    ...(d.pregate_failure_node_id === undefined ? {} : { pregateFailureNodeId: str(d, 'pregate_failure_node_id', 'root') }),
  };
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
  const m = /^(\d+)$/.exec(id.slice(k.prefix.length));
  return m ? Number(m[1]) : null;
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

export function boardCandidateEligible(x: BoardItem, taken: ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): boolean {
  return p.board.priorities.includes(x.priority ?? '') && p.board.statuses.includes(x.status ?? '')
    && !(x.doneCriterion ?? '').includes(p.board.evidenceMarker)
    && !taken.has(x.id) && !p.board.skip.some(s => x.id.includes(s)) && ineligibleWhy(x, p, nowMs) === null;
}

export const CONTRACTLESS_CELL_REASON = 'Skipped (missing contract)';
/** GOAL-CONTRACT-AT-REGISTRATION: the reason a skipped contractless cell carries on candidates.json — the BRD supply queue's name */
export const NEEDS_CONTRACT_REASON = 'needs-contract';

/** SUPPLY-KPI-PICKABLE-PER-IDLE — why the read node does not pick one board cell (its OWN admission, in the order it applies) · null =
 *  pickable on the board (the busy check — a live claim / an open PR — is the read node's, on top). `taken:<status>` names the
 *  conductor ledger goal holding the cell (a done / carded goal holds it too — the DSP-KPI-PICKABLE-HONEST input). Pure. */
export type BoardCellWhy = 'status' | 'priority' | 'evidence' | `taken:${string}` | 'skip-id' | `ineligible:${string}` | 'contract';
export function boardCellWhy(x: BoardItem, goals: Readonly<Record<string, { readonly status?: string }>> | ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): BoardCellWhy | null {
  if (!p.board.priorities.includes(x.priority ?? '')) return 'priority';
  if (!p.board.statuses.includes(x.status ?? '')) return 'status';
  if ((x.doneCriterion ?? '').includes(p.board.evidenceMarker)) return 'evidence';
  const held = goals instanceof Set ? (goals.has(x.id) ? 'goal' : null) : (goals as Record<string, { status?: string }>)[x.id] ? ((goals as Record<string, { status?: string }>)[x.id]!.status ?? 'goal') : null;
  if (held) return `taken:${held}`;
  if (p.board.skip.some(s => x.id.includes(s))) return 'skip-id';
  const why = ineligibleWhy(x, p, nowMs);
  if (why !== null) return `ineligible:${why.split(' ')[0]}`;
  if (!cellContractOf(x) && !inheritedContract({ id: x.id, kind: kindOf(x.id, p) }, p)) return 'contract';
  return null;
}

/** Reject otherwise eligible code cells before either the general or feature candidate slots are assigned. `needsContract` names
 *  every skipped cell (GOAL-CONTRACT-AT-REGISTRATION — a bare count hid which cells BRD has to supply). */
export function admitBoardCells(items: readonly BoardItem[], taken: ReadonlySet<string>, p: FleetConductorPolicy, nowMs: number): { eligible: BoardItem[]; contractless: number; needsContract: string[] } {
  const eligible: BoardItem[] = [];
  const needsContract: string[] = [];
  let contractless = 0;
  for (const item of items) {
    // the one admission (boardCellWhy) — the supply KPI reads the same verdicts (SUPPLY-KPI-PICKABLE-PER-IDLE)
    const why = boardCellWhy(item, taken, p, nowMs);
    if (why === 'contract') { contractless++; needsContract.push(item.id); continue; }
    if (why !== null) continue;
    eligible.push(item);
  }
  return { eligible, contractless, needsContract };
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
  const prio = (x: BoardItem): number => p.board.priorities.indexOf(x.priority ?? '');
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
      return { ...(split ? { split } : {}), ...(rr !== undefined ? { rosterRank: rr } : {}), id: x.id, version, priority: x.priority ?? '', title: (x.title ?? '').trim(), done: (x.doneCriterion ?? '').trim(),
        kind: kindOf(x.id, p), world: worldOf(x.id, p), ...(contract ? { contract } : {}) };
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
  const prio = (c: Candidate): number => p.board.priorities.indexOf(c.priority);
  const seen = new Set<string>();
  const ordered = perBoard.flatMap((cs, b) => cs.map((c, i) => ({ c, b, i })))
    .sort((x, y) => rosterCmp(rank, x.c.id, y.c.id) || prio(x.c) - prio(y.c) || x.b - y.b || x.i - y.i)
    .filter(({ c }) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  return stageOrder(ordered, p.mix.stageShare, x => x.c.kind, x => rank?.has(x.c.id) ? x.c.id : String(prio(x.c)))
    .slice(0, Math.max(0, limit)).map(({ c }) => c);
}

/** How many new goals one tick writes. Room = the sum of free host batch slots − goals already waiting to be placed. Under the
 *  hourly land target → the deficit (up to the room); at or over target → the largest available batch, unmeasured → the room (never idle
 *  while there are cells) · never past goals_per_tick_max. */
export function goalsWanted(input: { hostSlots: readonly number[]; queued: number; landsLastHour: number | null; landTarget: number | null }, p: FleetConductorPolicy): { want: number; room: number; deficit: number | null } {
  const room = Math.max(0, input.hostSlots.reduce((sum, n) => sum + n, 0) - input.queued);
  const deficit = input.landsLastHour === null || input.landTarget === null ? null : Math.max(0, input.landTarget - input.landsLastHour);
  const wanted = deficit === null ? room : deficit > 0 ? deficit : Math.max(0, ...input.hostSlots);
  return { want: Math.min(room, wanted, p.board.goalsPerTickMax), room, deficit };
}

/** A repair goal (its kind rule says `repairs_pr`) — the rest are new board work (implement · sim-scene · main-red). */
export const isRepairKind = (kind: GoalKind, p: FleetConductorPolicy): boolean => p.board.kinds.some(k => k.kind === kind && k.repairsPr);

/** FLEET-YIELD-MIX (12-04 22:0x: 37 of 44 waiting goals were LAND-REPAIR · every batch since 619 was repairs · 1 fleet PR landed
 *  today). Under the land target the queue keeps `mix.feature_share` × one batch per hand host of new board cells: the new cells
 *  this tick reads on top of the room (0 when the queue is already full of repairs) · 0 at or over target or unmeasured. */
export function featureWant(input: { deficit: number | null; hostSlots: readonly number[]; queuedFeatures: number }, p: FleetConductorPolicy): number {
  if (input.deficit === null || input.deficit <= 0) return 0;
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
export const branchOf = (c: Pick<Candidate, 'id' | 'kind'>): string => `fleet/${c.kind}-${c.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

/** `{{name}}` → vars[name] (an unknown name stays visible — the verify node refuses a goal that still has one). */
export function fillTemplate(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? vars[k]! : m));
}

/** The brain's brief, cut to the policy's line budget · empty/absent → the cell's own title (never an empty Task line). */
export function briefOf(brain: string | null, c: Pick<Candidate, 'title' | 'done'>, p: FleetConductorPolicy): string {
  const lines = (brain ?? '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, p.write.briefLinesMax);
  return lines.length ? lines.join(' ') : (c.title || c.done || '(no title)');
}

// A scene supply item has its own board id but implements the original contract's scene.
function sceneRefFor(cell: string, world: string, contract?: GoalContract | null): string {
  const proof = contract?.core[0]?.proof;
  return cell.startsWith('SCENE-AUTHOR-') && proof?.kind === 'sim' && /^[a-z0-9-]+\/[A-Z][A-Z0-9-]*$/u.test(proof.ref)
    ? proof.ref : `${world}/${cell}`;
}

export function writeGoal(c: Candidate, brief: string, p: FleetConductorPolicy): string {
  const vars: Record<string, string> = {
    id: c.id, version: c.version, priority: c.priority, title: c.title || '(none)', done: c.done || '(none written — derive 2–4 observable done-when lines from the title)',
    scene_ref: sceneRefFor(c.id, c.world, c.contract),
    world: c.world, branch: branchOf(c), repair_key: c.repairKey ?? '', brief, rules: p.templates.rules ?? '',
  };
  const goal = fillTemplate(p.templates[c.kind] ?? p.templates[p.board.defaultKind]!, vars);
  // FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT (12-11: 27 hand missions and every capsule LAND-REPAIR goal refused at launch by
  // principles-lint core-edge-proof «Add one ## CONTRACT section» — the cell had the contract, the goal text dropped it)
  return c.contract ? `${goal.trimEnd()}\n\n${contractDocumentBlock(c.contract)}\n` : goal;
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
export interface BatchEnvelopeLite extends Partial<CapsuleCode> { readonly id: string; readonly state: string; readonly summary: string }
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
  const envelopes = d.envelopes.filter(isRec).map(e => ({ ...classifyCapsuleStage(e), id: String(e.id ?? ''), state: String(e.state ?? ''), summary: String(e.summary ?? '') }));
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
/** The branch a preemptible capsule left for HQ to ship (first `ship.branch_lines` match) · null = nothing to ship. Ref-safe only. */
export function shipBranchOf(summary: string, p: FleetConductorPolicy): string | null {
  for (const r of p.ship.branchLines) {
    const b = r.exec(summary)?.[1];
    if (b && /^[A-Za-z0-9._/-]+$/.test(b) && !b.includes('..') && !b.startsWith('/') && !b.endsWith('/') && !b.endsWith('.lock')) return b;
  }
  return null;
}

/** A goal placed on a preemptible host: the push / `gh pr create` step becomes «commit only — HQ ships it» (`ship.goal_rewrite`). */
export function shipGoalText(goal: string, p: FleetConductorPolicy): string {
  return p.ship.goalRewrite.reduce((g, r) => g.replace(r.match, r.replace), goal);
}

// ── autopsy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** FLEET-INFRA-FAILURE-NO-ATTEMPT (pure): the infra pattern a failure text matches (the pattern's source) · null = a goal failure. */
export function infraFailureOf(text: string, p: FleetConductorPolicy): string | null {
  for (const r of p.infraFailure.patterns) if (r.test(text)) return r.source;
  return null;
}

export function classifyEnvelope(summary: string, p: FleetConductorPolicy, row?: Partial<CapsuleCode>): { cls: string; action: FailureAction; organ: string | null; pr?: number; onMain?: 'judge'; avoidHost?: boolean } {
  if (row && (!row.reason || row.reason === 'ok')) Object.assign(row, classifyCapsuleStage(summary));
  for (const c of p.autopsy.classes) {
    const m = c.match.exec(summary);
    if (!m) continue;
    if (c.action !== 'repair') return { cls: c.cls, action: c.action, organ: c.organ, ...(c.onMain ? { onMain: c.onMain } : {}), ...(c.avoidHost ? { avoidHost: true } : {}) };
    // FLEET-SALVAGE-TO-REPAIR: the PR the failure left (first group) — none readable → a person's card under the same class
    const pr = Number(m[1]);
    return Number.isInteger(pr) && pr > 0 ? { cls: c.cls, action: 'repair', organ: c.organ, pr } : { cls: c.cls, action: 'human', organ: c.organ };
  }
  return { cls: 'unclassified', action: p.autopsy.defaultAction, organ: null };
}

/** FLEET-YIELD-KPI (대표 12-06 23:4x «공급·구현 단계가 연방에 의해 돌아가게»): the implement funnel over the window — capsule runs
 *  harvested (envelopes) → PRs the conductor queued for pregate (local push ⊕ HQ ship) — and the top failure classes of the goals those
 *  batches ran. The owner (liaison-map 구현-공급 · DSP) reads `kpi.*` as its KPI; a breach names the top class (the prescription the
 *  autopsy classes already act on). null ratio = no run in the window (unmeasured, never a false zero). */
export function fleetYield(input: { events: ReadonlyArray<{ ts?: string; kind?: string; batch?: string; envelopes?: number }>;
  batches: Readonly<Record<string, { goals: readonly string[] }>>; goals: Readonly<Record<string, { cls?: string; pr?: number | null }>>;
  pregates: ReadonlyArray<{ at?: string }> }, p: FleetConductorPolicy, now: Date) {
  const since = (min: number): string => new Date(now.getTime() - min * 60_000).toISOString();
  const w = since(p.yield.windowMin); const s = since(p.yield.shortWindowMin);
  const harvested = input.events.filter(e => e.kind === 'batch-harvested' && (e.ts ?? '') >= w);
  const runs = harvested.reduce((n, e) => n + (e.envelopes ?? 0), 0);
  const prs = input.pregates.filter(x => (x.at ?? '') >= w).length;
  const prs30 = input.pregates.filter(x => (x.at ?? '') >= s).length;
  const drops: Record<string, number> = {};
  for (const e of harvested) for (const id of input.batches[e.batch ?? '']?.goals ?? []) {
    const g = input.goals[id]; if (!g || g.pr) continue;
    const k = g.cls ?? 'unclassified'; drops[k] = (drops[k] ?? 0) + 1;
  }
  const top = Object.entries(drops).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cls, n]) => ({ cls, n }));
  return { at: now.toISOString(), windowMin: p.yield.windowMin, kpi: { goals_to_pr_ratio: runs > 0 ? Math.round((prs / runs) * 1000) / 1000 : null, prs_short: prs30, runs, prs }, top_drops: top };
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
    done: `#${pr} passes the light pregate at its head and leaves draft · ${g.id} done-when: ${g.done}`.slice(0, 1200),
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
  if (current.includes(`eln sim run ${ref}`)) return null;
  const line = fillTemplate(p.pass.evidenceLine, { world, cell, scene_ref: ref, pr: String(pr) });
  return current.trim() ? `${current.trim()} · ${line}` : line;
}

// ── place (launch.sh) ───────────────────────────────────────────────────────────────────────────────────────────────
/** One shell word, single-quoted. */
export const shellQuote = (v: string): string => `'${v.replaceAll("'", "'\\''")}'`;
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
 *  A lock older than 15 min is a dead holder's and is taken over. Every exit path releases it. */
export function fleetCheckoutLockLines(p: FleetConductorPolicy): string[] {
  // the lock sits beside the fleet checkout (placement.remote_repo) — no new home path
  return [
  `fleet_lock=${remoteHomePath(p.placement.remoteRepo)}'.checkout-lock'`,
  'fleet_unlock() { rmdir "$fleet_lock" 2>/dev/null || true; }',
  'fleet_lock_n=0',
  'until mkdir "$fleet_lock" 2>/dev/null; do',
  '  if [ -n "$(find "$fleet_lock" -maxdepth 0 -mmin +15 2>/dev/null)" ]; then rmdir "$fleet_lock" 2>/dev/null; continue; fi',
  '  fleet_lock_n=$((fleet_lock_n + 1))',
  '  [ "$fleet_lock_n" -ge 900 ] && { echo "fleet checkout: lock $fleet_lock held over 15 min" >&2; exit 83; }',
  '  sleep 1',
  'done',
  ];
}

export function fleetCheckoutScript(p: FleetConductorPolicy, hqRepo = `~/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}`): string {
  return [...fleetCheckoutLockLines(p), fleetCheckoutBody(p, hqRepo), 'fleet_unlock'].join('\n');
}

/** The checkout steps without the lock (callers hold fleetCheckoutLockLines · every failing exit releases it). */
function fleetCheckoutBody(p: FleetConductorPolicy, hqRepo = `~/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}`): string {
  const repo = remoteHomePath(p.placement.remoteRepo); const src = remoteHomePath(hqRepo);
  const main = `'+refs/heads/main:refs/remotes/origin/main'`;
  const githubRepo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(p.placement.repoUrl)?.[1];
  return [
    // An SSH agent can authenticate a headless checkout, including Git's own
    // lazy fetch subprocesses. Scope the rewrite to this repository and launch.
    ...(githubRepo ? [
      'if [ -S "${SSH_AUTH_SOCK:-}" ] && [ -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]; then',
      '  fleet_git_config=${GIT_CONFIG_COUNT:-0}',
      `  export "GIT_CONFIG_KEY_$fleet_git_config=url.ssh://git@github.com/${githubRepo}.insteadOf"`,
      `  export "GIT_CONFIG_VALUE_$fleet_git_config=https://github.com/${githubRepo}"`,
      '  export GIT_CONFIG_COUNT=$((fleet_git_config + 1))',
      'fi',
    ] : []),
    `if [ ! -e ${repo}/.git ]; then`,
    `  if [ -d ${src} ]; then`,
    `    { git --git-dir=${src} fetch -q origin ${main} && git --git-dir=${src} worktree prune && git --git-dir=${src} worktree add -q --detach ${repo} origin/main; } || { echo "fleet checkout: worktree add from ${hqRepo} failed" >&2; fleet_unlock; exit 81; }`,
    `  else`,
    `    git clone -q ${shellQuote(p.placement.repoUrl)} ${repo} || { echo "fleet checkout: clone into ${p.placement.remoteRepo} failed" >&2; fleet_unlock; exit 81; }`,
    `  fi`,
    `fi`,
    `cd ${repo} && git fetch -q origin ${main} && git checkout -q --detach origin/main || { echo "fleet checkout: ${p.placement.remoteRepo} could not move to origin/main" >&2; fleet_unlock; exit 82; }`,
  ].join('\n');
}

/** The mission runs in its own worktree and inherits the bootstrap's Git transport. */
export function fleetMissionCheckoutScript(policy: FleetConductorPolicy, repairPr: number | null, hqRepo?: string, resume?: string): string {
  if (resume && !/^park\/[A-Za-z0-9._-]+\/[a-f0-9]{12}$/.test(resume)) throw Error('Invalid resume branch');
  return [
    ...fleetCheckoutLockLines(policy),
    fleetCheckoutBody(policy, hqRepo),
    ...(repairPr ? [`git fetch -q origin pull/${repairPr}/head || { fleet_unlock; exit 1; }`] : []),
    ...(repairPr ? ['repair_head=$(git rev-parse --verify FETCH_HEAD) || { fleet_unlock; exit 1; }'] : []),
    `git worktree add -q ${resume && !repairPr ? '' : '--detach '}"$w/tree" ${repairPr ? 'origin/main' : resume ?? 'origin/main'} || { fleet_unlock; exit 1; }`,
    'fleet_unlock',
    'cd "$w/tree" || exit 1',
    ...(repairPr ? [
      'git -c user.name=elanous-capsule -c user.email=capsule@elanous.invalid merge -q --no-edit "$repair_head" >&2 || exit 1',
      ...(resume ? [`git merge -q --no-edit ${resume} >&2 || exit 1`] : []),
    ] : []),
  ].join('\n');
}
