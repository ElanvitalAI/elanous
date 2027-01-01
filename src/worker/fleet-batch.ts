import { basename } from 'node:path';
import { contractIsGuarded, isolationLedgerReader, isolationTags, maxIsolationLevel, resolveCapsuleIsolation } from './capsule-isolation.js';
import { judgeLaunch, launchElsewhere } from './launch-door.js';
import { subagentBatchPolicy } from './fleet-batch-capacity.js';
import { loadFleetPoolPolicy } from './fleet-pool.js';
import { classifyCapsuleStage, type CapsuleCode } from './capsule-stage.js';
// CHILD-HARNESS-PARALLEL-BATCH (0.4.4 · 대표 12-02 22:4x «자식 하니스를 한 번에 멀티플 병렬로 실행은 왜 안 되나요»).
//
// S: every capsule (child harness) already has its own worktree and its own process (src/worker/fleet-child-harness.ts), and
//    the fleet (src/worker/fleet.ts) is the one door that spawns, collects and cleans them.
// C: nothing hands the fleet N goals at once — a caller spawned one, waited, spawned the next. What stopped parallel runs was
//    never the structure but the missing ceiling: how many capsules fit on this host before it swaps.
// Q: how does one call run N goals in parallel without OOM, without two capsules writing the same file, and with 0 residue?
// A: this batch, ON the fleet (no second worktree manager): slots = min(RAM · CPU · LLM) from the `batch:` block of
//    graphs/policies/worker-fleet.yaml · goals that write a shared file join one serial lane (union-find) · each lane runs its
//    goals one after another through fleet.spawn → fleet.collect (the fleet's own finish runs salvage + worktree remove) · a
//    failed spawn or a failed child is one envelope, never the end of the batch. On the HQ host heavy children are not run
//    locally: the batch dispatches through the remote port in census order or returns a refusal.
// 세 얼굴: 관측 = the plan (slots · limitedBy · lanes · placement) ⊕ one envelope per goal ⊕ the summary line ·
//          판단 근거 = the `batch:` policy block ⊕ the host facts ⊕ the census byHost ·
//          수복과 인계 = a capsule cleanup that left a path is counted (`worktreesLeft`) and named in its envelope.
// FLEET-BATCH-CELL-CLAIM-DEDUPE (0.4.5 · 12-04 gcp4: two `eln fleet batch` runs worked GRAPH-KIND-USAGE-KPI at once) — a goal
// that names a cell takes the cell's lease through the ONE assignment door (src/worker/assign.ts fleetDoor · the nexus
// cell-writer lease) before its capsule spawns: a lost claim is a `refused` envelope naming the holder, never a spawn. The
// lease is released when the capsule ends (done · failed · stopped · timeout · collect refused) — the door's stale-lease scan
// covers a batch process that died holding it (holder gone in the census).
// CHILD-HARNESS-TIMEOUT-SALVAGE (0.4.5 P0 · 12-04: 3 capsules past goal_timeout_min ended «timeout» and their finished work was
// never pushed) — the timeout stop names itself (GOAL_TIMEOUT_STOP) so the capsule salvages its work to a draft PR like a budget
// end; a timed-out capsule whose end carries that PR is a result: envelope `done` with a `CHILD_RESULT <id> pr=<n>` line (the
// fleet conductor's harvest queues its pregate) — the summary still says it timed out.
// FLEET-BATCH-GOAL-DELIVERABLE (12-06 · hetero union): a batch goal may name what it delivers — `deliverable` (code · document ·
// data · media) and/or `completion` (task-hand COMPLETION_KINDS) — and the capsule's params carry them, so a non-code goal grows
// the hetero-body work-graph body (graphs/work/<completion>.yaml) instead of a code body. Neither named = a code body (today).
// An unknown kind, or a deliverable that contradicts its completion (code vs plain), is a `refused` envelope before any spawn.
import type { batchFileDoor, FileBlocker } from './fleet-file-lanes.js';
import type { BrainReceipt } from '../kit/brain-supply/index.js';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../kit/goal-contract/index.js';
import { guardSupplyLaunch, issueSupplyReceipt, loadSupplyContracts, requisitionFromGoalContract } from '../kit/supply-requisition/index.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus, freemem, hostname, loadavg, platform, totalmem } from 'node:os';
import { fleetIdentity, sameFleetHost, type FleetHqIdentity } from './fleet-hq.js';
import { BatchRoom, memoryStopOf } from './batch-room.js';
import { waitForSeat, type BodySeats, type HeldSeat } from './body-seat.js';
import { batchSlots, type BatchHost, type BatchSlots, type FleetBatchPolicy } from './fleet-batch-capacity.js';
import { debug } from '../debug/log.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { batchDispatchEnv } from './fleet-batch-run-record.js';
import { publishPendingRunReports, writeRunReport, type RunReportPhase } from './run-report-outbox.js';
import { NOT_STARTED, serverLeaves } from './spot-checkpoint.js';
import { measureGoalTimeout } from '../kit/fleet-conductor/execution-yield.js';
import { GOAL_TIMEOUT_STOP } from './capsule-salvage-push.js';
import { liveSpotHost, spotNoHarvestLine } from '../kit/resource-facts/spot-host.js';
import { workerFleetPolicyPath, type FleetGraphCollect, type WorkerFleet } from './fleet.js';
import { elanWorkdirRefusalLine, validateElanWorkdirContract, type ElanWorkdirContract, type ElanWorkdirPolicy } from './workdir-contract.js';
import { buildPrPassport, type PrPassport } from './pr-passport.js';

export { batchSlots, loadFleetBatchPolicy, parseFleetBatchPolicy, type BatchHost, type BatchSlots, type FleetBatchPolicy, type SlotLimit } from './fleet-batch-capacity.js';

// FLEET-BATCH-POOL-GATE (0.4.13 P1): a batch whose capsules think with an agy:* brain burns the fleet-pool payer «agy» — its
// capsule count goes through that payer's gate (fleet-pool accounts.concurrency × the live pace factor), the same gate the pool uses.

/** The fleet-pool payer an ACP brain ref burns (agy:<model> → agy) — null = not gated by a pool payer. */
export function batchBrainPayer(brain: string | null | undefined): string | null {
  return typeof brain === 'string' && brain.startsWith('agy:') ? 'agy' : null;
}

/** One payer's account gate as the batch sees it: concurrency (null = no fact) × pace factor (0 = at cap). */
export interface BatchAccountGate { readonly payer: string; readonly concurrency: number | null; readonly factor: number }

/** Pure: how many capsules the payer admits at once — floor(concurrency × factor) · factor ≤ 0 → 0 · no concurrency fact → no cap. */
export function accountGateSlots(gate: BatchAccountGate): number {
  return gate.factor <= 0 ? 0 : gate.concurrency === null ? Infinity : Math.max(0, Math.floor(gate.concurrency * gate.factor));
}

/** Only getting ready may be cut for taking too long. Writing code and running tests are the work itself: they end at the goal's own time. */
const PREPARATION_PHASES: ReadonlySet<string> = new Set(['boot', 'install']);

// ---------- hot-file lanes ----------

interface BatchBrainEvidence {
  readonly brainReceipt?: string;
  readonly selectedBrain?: BrainReceipt['brain'];
  readonly brainAttempts?: BrainReceipt['attempts'];
}

export function withBrainReceipt<T extends BatchGoal>(goal: T, receipt: BrainReceipt) {
  return { ...goal, brainEnv: receipt.env, brainReceipt: receipt.id, selectedBrain: receipt.brain, brainAttempts: receipt.attempts };
}

export function batchGoalPayer(goal: BatchGoal, preferred?: string): string | null {
  return batchBrainPayer(goal.selectedBrain?.model ?? goal.brain ?? preferred);
}

function receiptModel(goal: BatchGoal): string | null {
  return goal.brainReceipt ? goal.selectedBrain?.model ?? goal.brainEnv?.ELANOUS_LLM_MODEL ?? null : null;
}

// Only the public receipt fields belong in JSON, never the seed environment.
export function batchBrainEvidence(goal?: BatchGoal): BatchBrainEvidence {
  if (!goal?.brainReceipt) return {};
  const { brainReceipt, selectedBrain, brainAttempts } = goal;
  return { brainReceipt, selectedBrain, brainAttempts };
}

export interface BatchGoal extends BatchBrainEvidence {
  readonly member?: import('./union-member.js').UnionMember;
  readonly isolationLevel?: import('./capsule-isolation.js').IsolationLevel;
  readonly isolationTags?: readonly string[];
  /** Expected RAM in MiB for memory-heavy body gating (e.g. ta Pod). */
  readonly expectedRamMb?: number;
  readonly expectedMinutes?: number;
  readonly security4?: string;
  /** Caller's label (default g1, g2, …). */
  readonly id?: string;
  readonly goal: string;
  readonly contract?: GoalContract;
  /** Caller identity and base for an individually submitted harness goal. */
  readonly base?: string;
  /** The commit an earlier body left on top of `base`. The folder starts there, and the work is still checked from `base`. */
  readonly start?: string;
  /** FLEET-LAUNCH-DOOR: a commit the host's installed build must have. A host without it refuses the goal «old-build». */
  readonly build?: string;
  /** The body a remote host starts for this goal (hetero-body.yaml code_slice). Absent = the batch door's default. */
  readonly body?: string;
  /** Captain CODE unit branch, created in its own capsule worktree from base. */
  readonly branch?: string;
  /** Reason for intentionally using a branch already registered on another host. */
  readonly duplicateOverrideReason?: string;
  readonly seat?: string;
  readonly correlation?: string;
  readonly askRunId?: string;
  /** Files this goal will write — two goals sharing one run in the same serial lane. */
  readonly files?: readonly string[];
  /** The board cell this goal works — claimed through the assignment door before the spawn (two goals naming one cell share a
   *  serial lane). */
  readonly cellId?: string;
  /** FLEET-GOAL-AUTO-DECOMPOSE: the parent cell of a sub-cell goal — a sub-cell is launched as is, never split again. */
  readonly parent?: string;
  /** The goal is a step of its parent (STEPS-IN-THE-FIRST-CELL): the conductor wrote it, no splitter listed its files. It starts like any goal
   *  with a contract and writes its own scene. */
  readonly step?: boolean;
  /** CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the open PR this goal repairs — its capsule starts on that PR's head (not the default
   *  branch) and its commits go back to that PR's branch (src/worker/fleet-child-harness.ts repair target). */
  readonly pr?: number;
  /** PR-PASSPORT: handoff and overlap context delivered to the worker at startup. */
  readonly prPassport?: PrPassport;
  /** REPAIR-PLACEMENT-NEEDS-PR-READ C2: the host this goal should run on (a stranded repair's retry — that host's checkout holds the
   *  fix commit) · the batch waits for that host's room rather than run elsewhere (fleet-batch-remote.ts batchRemoteRoom `prefer`). */
  readonly preferHost?: string;
  readonly recovery?: import('./repair-recovery.js').RepairRecovery;
  /** FLEET-DECOMPOSE-FLEET-FAILURES: failures of this cell across the fleet (the caller's count) — the size node takes the larger of
   *  this and the host's own outcomes ledger. */
  readonly pastFailures?: number;
  /** MAIN-RED-ALREADY-GREEN: the failing test file this goal repairs · green before a brain is asked = nothing to do (already-green.ts) */
  readonly redTest?: string;
  /** FLEET-BATCH-GOAL-DELIVERABLE: the deliverable kind this goal makes (worker-fleet.yaml child-harness deliverable_runtime) —
   *  absent = code. */
  readonly deliverable?: string;
  /** FLEET-INDIVISIBLE-SKIP-DECOMPOSE: the author already judged this goal one unit — launched as one capsule without walking
   *  goal-decompose (its scout/sub-cell claims took the host's slots: 12-09 scene backfill «no slot» 2/2). */
  readonly indivisible?: boolean;
  /** RAIL-CANARY-SHORT: the install canary's goal — alone in its batch it does not wait for idle cores (probeBatchPolicy). */
  readonly probe?: boolean;
  /** FLEET-BATCH-GOAL-DELIVERABLE: the completion kind (task-hand COMPLETION_KINDS) — picks the work graph a non-code body walks. */
  readonly completion?: string;
  /** CHILD-HARNESS-VERB-UNITS: one catalog verb (graphs/units/verbs/verbs.yaml · alias ok) the plain body walks as its whole work —
   *  research · make (document) · verify · execute … — instead of a completion composition. */
  readonly verb?: string;
  /** CAPSULE-CHILD-BRAIN-LEASE: the preferred brain (contract name or model ref) — the supply ladder still decides. */
  readonly brain?: string;
  /** CAPSULE-BRAIN-BY-DOOR: HQ's brain door order for this host — the whole supply ladder of this goal. */
  readonly brains?: readonly string[];
  /** LAUNCH-ON-LIVE-SUPPLY: the brain receipt's seed env (ELANOUS_LLM_MODEL · ELANOUS_LLM_PROVIDER) and its id — the capsule's
   *  child rides exactly this brain. */
  readonly brainEnv?: Readonly<Record<string, string>>;
  /** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ②: this goal's own wallclock (minutes) — batchGoalTimeout. */
  readonly timeoutMin?: number;
  /** ③: hosts this goal avoids while another has room (batchAvoidHosts ⊕ avoidRoom). */
  readonly avoidHosts?: readonly string[];
}

/** The kinds a batch goal may name — read from the policies, never from a list here (see loadBatchBodyKinds). */
export interface BatchBodyKinds {
  /** task-hand COMPLETION_KINDS. */
  readonly completions: readonly string[];
  /** hetero-body work_graph.code_completions — a completion that is code work. */
  readonly codeCompletions: readonly string[];
  /** hetero-body work_graph.deliverable_completion — a plain deliverable's completion when the goal names none. */
  readonly deliverableCompletion: Readonly<Record<string, string>>;
  /** child-harness deliverable_runtime kind → true when its body is plain (done = envelope, no checkout) · false = code. */
  readonly deliverables: Readonly<Record<string, boolean>>;
  /** CHILD-HARNESS-VERB-UNITS: the verb names (⊕ aliases) of the shipped verb catalog — absent = this batch runs no verb goal. */
  readonly verbs?: readonly string[];
}

export type BatchGoalBody =
  | { readonly ok: true; readonly code: boolean; readonly params: Readonly<{ deliverable?: string; completion?: string; verb?: string }> }
  | { readonly ok: false; readonly refused: string };

/**
 * Pure: the body a batch goal grows. Neither kind named → code (no params · today's body). A completion alone that is not code
 * work takes the plain deliverable whose default completion it is, else the first plain deliverable in policy order (every plain
 * deliverable runs the same work-graph runtime — the completion picks the graph). Unknown kinds and a code/plain contradiction
 * are refused, never guessed.
 */
export function resolveBatchGoalBody(goal: Pick<BatchGoal, 'deliverable' | 'completion' | 'verb'>, kinds: BatchBodyKinds | null | undefined): BatchGoalBody {
  const deliverable = goal.deliverable?.trim() || null;
  const completion = goal.completion?.trim() || null;
  const verb = goal.verb?.trim().toLowerCase() || null;
  if (!deliverable && !completion && !verb) return { ok: true, code: true, params: {} };
  if (!kinds) return { ok: false, refused: 'this batch knows no deliverable/completion kinds — a goal naming one is never run as code' };
  // CHILD-HARNESS-VERB-UNITS: a verb goal walks one unit, or returns a CODE receipt — never with a completion
  if (verb) {
    if (!kinds.verbs?.includes(verb)) return { ok: false, refused: `unknown verb ${verb} (known: ${(kinds.verbs ?? []).join(' · ') || 'none'})` };
    if (completion) return { ok: false, refused: `verb ${verb} and completion ${completion} both named — a body walks one graph` };
    if (deliverable && !Object.hasOwn(kinds.deliverables, deliverable)) return { ok: false, refused: `unknown deliverable ${deliverable} (known: ${Object.keys(kinds.deliverables).join(' · ')})` };
    if (deliverable && !kinds.deliverables[deliverable]) return { ok: true, code: true, params: { deliverable, verb } };
    const chosen = deliverable ?? Object.keys(kinds.deliverables).find((k) => kinds.deliverables[k]);
    if (!chosen) return { ok: false, refused: `verb ${verb} needs a plain body but no deliverable kind runs one` };
    return { ok: true, code: false, params: { deliverable: chosen, verb } };
  }
  if (completion && !kinds.completions.includes(completion)) return { ok: false, refused: `unknown completion ${completion} (known: ${kinds.completions.join(' · ')})` };
  if (deliverable && !Object.hasOwn(kinds.deliverables, deliverable)) return { ok: false, refused: `unknown deliverable ${deliverable} (known: ${Object.keys(kinds.deliverables).join(' · ')})` };
  const completionIsCode = completion ? kinds.codeCompletions.includes(completion) : null;
  if (deliverable) {
    const plain = kinds.deliverables[deliverable]!;
    if (completionIsCode !== null && completionIsCode === plain) {
      return { ok: false, refused: `deliverable ${deliverable} (${plain ? 'plain body' : 'code body'}) contradicts completion ${completion} (${completionIsCode ? 'code work' : 'non-code work'})` };
    }
    return { ok: true, code: !plain, params: { deliverable, ...(completion ? { completion } : {}) } };
  }
  if (completionIsCode) return { ok: true, code: true, params: { completion: completion! } };
  const plainKinds = Object.keys(kinds.deliverables).filter((k) => kinds.deliverables[k]);
  const chosen = plainKinds.find((k) => kinds.deliverableCompletion[k] === completion) ?? plainKinds[0];
  if (!chosen) return { ok: false, refused: `completion ${completion} needs a plain body but no deliverable kind runs one` };
  return { ok: true, code: false, params: { deliverable: chosen, completion: completion! } };
}

/** The live kinds: task-hand COMPLETION_KINDS ⊕ graphs/contracts/hetero-body.yaml ⊕ worker-fleet.yaml child-harness engine. */
export async function loadBatchBodyKinds(): Promise<BatchBodyKinds> {
  const [{ COMPLETION_KINDS }, { loadHeteroBodyContract }, { loadChildHarnessEngineSettings, bodyNeedsCheckout }, { shippedVerbCatalog }] = await Promise.all([
    import('../task-agent/task-hand.js'), import('../kit/hetero-body/contract.js'), import('./child-harness-graph.js'), import('../graph-runner/verb-catalog.js'),
  ]);
  const verbs = shippedVerbCatalog().catalog?.verbs.flatMap((v) => [v.verb, ...v.aliases]) ?? [];
  const contract = loadHeteroBodyContract();
  const settings = loadChildHarnessEngineSettings(workerFleetPolicyPath());
  return {
    completions: [...COMPLETION_KINDS],
    codeCompletions: [...contract.workGraph.codeCompletions],
    deliverableCompletion: { ...contract.workGraph.deliverableCompletion },
    deliverables: Object.fromEntries(Object.keys(settings.deliverableRuntime).map((k) => [k, !bodyNeedsCheckout(settings, k)])),
    verbs,
  };
}

export interface BatchLane {
  readonly waitingFor?: string;
  readonly lane: string;
  readonly serial: boolean;
  /** Goal ids in input order. */
  readonly goals: readonly string[];
  /** Shared files that joined this lane (empty for a lane of one). */
  readonly sharedFiles: readonly string[];
}

export const goalIds = (goals: readonly BatchGoal[]): string[] => goals.map((g, i) => g.id?.trim() || `g${i + 1}`);

/** Pure: whether a batch goal declares enough memory to warrant a dedicated Pod (expectedRamMb >= heavyRamMb or size:large). */
export function isMemoryHeavyBatchGoal(goal: Pick<BatchGoal, 'expectedRamMb' | 'isolationTags'>, heavyRamMb: number): boolean {
  if (typeof goal.expectedRamMb === 'number' && Number.isFinite(goal.expectedRamMb)) {
    return goal.expectedRamMb >= heavyRamMb;
  }
  return goal.isolationTags?.includes('size:large') ?? false;
}

/** Pure: union-find over declared files — goals sharing ≥1 file are one serial lane; lanes keep first-appearance order. */
export function hotFileLanes(goals: readonly BatchGoal[], blocked?: FileBlocker): BatchLane[] {
  const ids = goalIds(goals);
  const parent = goals.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const owner = new Map<string, number>();
  const repairOwner = new Map<number, number>();
  const fileCount = new Map<string, number>();
  goals.forEach((g, i) => {
    if (g.pr != null) {
      const o = repairOwner.get(g.pr);
      if (o === undefined) repairOwner.set(g.pr, i);
      else { const a = find(o); const b = find(i); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); }
    }
    for (const f of new Set([...(g.files ?? []), ...(g.cellId?.trim() ? [`cell:${g.cellId.trim()}`] : [])])) {
      fileCount.set(f, (fileCount.get(f) ?? 0) + 1);
      // Repairs must not inherit a new goal's open-PR wait; the shared file lock still serializes their actual work.
      const key = `${g.pr != null ? 'repair' : 'new'}:${f}`;
      const o = owner.get(key);
      if (o === undefined) owner.set(key, i);
      else { const a = find(o); const b = find(i); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); }
    }
  });
  const groups = new Map<number, number[]>();
  goals.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, members]) => {
    const shared = [...new Set(members.flatMap((i) => [...(goals[i]!.files ?? []), ...(goals[i]!.cellId?.trim() ? [`cell:${goals[i]!.cellId!.trim()}`] : [])]))].filter((f) => (fileCount.get(f) ?? 0) > 1).sort();
    const waitingFor = blocked && members.map(i => blocked(goals[i]!)).find(Boolean);
    return { ...(waitingFor ? { waitingFor } : {}), lane: members.length > 1 || waitingFor ? `hot:${shared[0] ?? ids[members[0]!]}` : `lane:${ids[members[0]!]}`, serial: members.length > 1 || !!waitingFor,
      goals: members.map((i) => ids[i]!), sharedFiles: shared };
  });
}

// ---------- placement ----------

export type BatchPlacement =
  | { readonly mode: 'local'; readonly host: string; readonly reason?: string }
  | { readonly mode: 'placed'; readonly host: string; readonly reason: string; readonly slots?: number }
  | { readonly mode: 'refused'; readonly reason: string };

const shortHost = (h: string): string => h.trim().toLowerCase().split('.')[0] ?? '';

function rankedBatchHosts(
  byHost: NonNullable<RunFleetBatchInput['byHost']>, hqHost: string, eligible?: readonly string[],
) {
  const admitted = eligible && new Map(eligible.map(host => [shortHost(host), host]));
  const hosts = new Map<string, [string, { readonly idle: number; readonly working: number }]>();
  for (const [host, counts] of Object.entries(byHost)) {
    const key = shortHost(host);
    if (!key || key === shortHost(hqHost) || key === 'unknown' || key === 'local') continue;
    const target = admitted ? admitted.get(key) : host;
    if (target && !hosts.has(key)) hosts.set(key, [target, counts]);
  }
  return [...hosts.values()].sort(([a, x], [b, y]) => y.idle - x.idle || x.working - y.working || a.localeCompare(b));
}

export interface BatchRemoteRoom {
  readonly slots: Readonly<Record<string, number>>;
  readonly skipped: readonly string[];
}

function batchTargets(input: Pick<RunFleetBatchInput, 'host' | 'hqHost' | 'byHost' | 'eligibleRemoteHosts' | 'remoteRoom'>) {
  if (!input.remoteRoom) return rankedBatchHosts(input.byHost ?? {}, input.hqHost ?? '', input.eligibleRemoteHosts);
  const capacity = Object.fromEntries(Object.entries(input.remoteRoom.slots)
    .filter(([host, slots]) => slots > 0 && shortHost(host) !== shortHost(input.host.hostname))
    .map(([host, slots]) => [host, { idle: slots, working: 0 }]));
  return rankedBatchHosts(capacity, input.hqHost ?? '');
}

/** Local unless this host is the verified HQ (and the policy refuses local runs there).
 *  A CPU-full child batch (or the HQ) spills to measured ledger capacity when given; else the census host with the most idle
 *  workers (ties: fewer working, then name) — or a refusal line when the census names none. */
export function placeBatch(input: {
  readonly host: BatchHost;
  readonly hqHost: string | null;
  readonly hqIdentity?: FleetHqIdentity;
  readonly byHost: Readonly<Record<string, { readonly idle: number; readonly working: number }>>;
  readonly policy: FleetBatchPolicy;
  readonly eligibleRemoteHosts?: readonly string[];
  readonly remoteRoom?: BatchRemoteRoom;
}): BatchPlacement {
  const here = shortHost(input.host.hostname);
  const hqRule = input.policy.refuseLocalOnHq && (!!input.hqHost || !!input.hqIdentity);
  const identity = hqRule ? input.hqIdentity ?? fleetIdentity(input.host.hostname, '', [input.hqHost!]).hqIdentity : 'other';
  const hqRestricted = identity === 'hq' || (hqRule && !!input.hqHost && sameFleetHost(input.host.hostname, input.hqHost));
  if (hqRestricted && !input.hqHost) return { mode: 'refused', reason: `${here} is the HQ host — no HQ name to exclude from placement` };
  if (input.remoteRoom && (hqRestricted || batchSlots(input.host, input.policy).cpuSlots === 0)) {
    const target = batchTargets(input)[0];
    const origin = hqRestricted ? `${here} is the HQ host` : `${here} has 0 CPU slots`;
    if (target) {
      const [host, { idle: slots }] = target;
      return { mode: 'placed', host, slots, reason: `${origin} — placed on ${host} (${slots} free CPU/RAM slots)` };
    }
    const reason = `waiting for room: ${origin} · ${input.remoteRoom.skipped.join(' · ') || 'no eligible remote ledger hand host has room'}`;
    return hqRestricted ? { mode: 'refused', reason } : { mode: 'local', host: here, reason };
  }
  if (!hqRestricted) return { mode: 'local', host: here };
  return placeRemoteBatch(here, input.hqHost!, input.byHost, input.eligibleRemoteHosts);
}

export function placeRemoteBatch(here: string, excluded: string, byHost: NonNullable<RunFleetBatchInput['byHost']>, eligible?: readonly string[]): BatchPlacement {
  const others = rankedBatchHosts(byHost, excluded, eligible);
  if (others.length === 0) return { mode: 'refused', reason: `${here} is the HQ host — heavy child harnesses do not run here and the worker census names no other host` };
  const [h, c] = others[0]!;
  return { mode: 'placed', host: h, reason: `${here} is the HQ host — placed on ${h} (census idle ${c.idle} · working ${c.working})` };
}

// ---------- run ----------

export type EnvelopeState = 'done' | 'continue' | 'failed' | 'refused' | 'stopped' | 'timeout' | 'placed' | 'planned';

export interface BatchEnvelope extends BatchBrainEvidence, Partial<CapsuleCode> {
  readonly member?: import('./union-member.js').UnionMember;
  readonly memberReceipt?: import('./child-harness-graph.js').UnionMemberReceipt;
  readonly code?: import('./code-deliverable.js').CodeDeliverable;
  readonly artifacts?: readonly import('./code-deliverable.js').ReportReceipt[];
  readonly pid?: number;
  /** Actual repair worker after preflight skips or redispatch. The plan names the initial choice. */
  readonly repairHost?: string;
  readonly id: string;
  readonly goal: string;
  /** Pinned base supplied at launch; a refused envelope does not imply a body started. */
  readonly startCommit?: string;
  readonly lane: string;
  readonly workerId: string | null;
  readonly state: EnvelopeState;
  readonly summary: string;
  /** The brains that really answered (provider, model). Absent = the body did not name them. `selectedBrain` is the one asked for. */
  readonly sessionId?: string | null;
  readonly answeredBy?: readonly import('../agent/types.js').AnsweredBrain[];
  /** Set when the brain that answered last is not the one the launch asked for. */
  readonly otherBrain?: { readonly asked: string; readonly answered: string };
  /** The body's whole last answer, when the summary holds only part of it. */
  readonly reply?: string;
  /** Verified structured output PR identity; prose references are not outputs. */
  readonly outputPr?: string;
  /** HQ path of the whole remote receipt when it exceeded the inline limit (CHILD-HARNESS-BATCH-REMOTE-SPAWN-6). */
  readonly artifactPath?: string;
  readonly graph?: FleetGraphCollect;
  /** SPLIT-CARRIED-TO-HQ: board rows this host could not write */
  readonly split?: readonly import('../kit/fleet-conductor/split-harvest.js').CarriedCell[];
  readonly graphRunId?: string;
  readonly stageTimings?: readonly import('./child-harness-graph.js').CapsuleStageTiming[];
  /** Paths the capsule's cleanup could not remove (target: none). */
  readonly left: readonly string[];
  /** Worktrees kept on purpose after a failure, each with its reason and expiry. The workspace collector removes them. */
  readonly kept?: readonly string[];
  /** Time this goal waited for its files, per blocker: the file, who holds it (an open PR or a running batch) and for how long. */
  readonly waited?: readonly { readonly file: string; readonly by: string; readonly minutes: number }[];
  readonly rssPeakMb?: number;
  /** Wall time from successful local spawn to final collection, including timeout cleanup. */
  readonly elapsedMs?: number;
  /** FLEET-BATCH-SLOT-WAIT-REMEASURE: why a slot refusal happened — `no-slot` (no wait policy · one measure) or `slot-timeout`
   *  (waited the policy's max with nothing running and the room never came) · the other answers of the launch door (launch-door.ts). */
  readonly refusal?: import('./launch-door.js').LaunchRefusalCode;
  readonly promotion?: import('./fleet.js').PromotionOutcome;
  readonly promotedFrom?: import('./capsule-isolation.js').IsolationLevel;
  readonly attemptBurned?: boolean;
  readonly measurement?: { readonly driver: string; readonly rss_mb: number | null; readonly minutes: number; readonly source: string;
    /** peak without the type checks inside it, and the peak of those checks */ readonly body_mb?: number; readonly check_mb?: number };
  /** Where the body lived (worker/residence.ts) · absent = no body ran. */
  readonly residence?: import('./residence.js').ResidenceReceipt;
}

export interface BatchPlan {
  readonly startVersionRoot?: string;
  readonly kind: string;
  readonly goals: number;
  readonly slots: BatchSlots;
  readonly lanes: readonly BatchLane[];
  readonly placement: BatchPlacement;
}

export interface BatchResult {
  readonly plan: BatchPlan;
  readonly envelopes: readonly BatchEnvelope[];
  /** Most capsules that ran at the same time. */
  readonly maxConcurrent: number;
  readonly worktreesLeft: number;
  readonly summary: string;
}

export type BatchFleet = Pick<WorkerFleet, 'spawn' | 'collect' | 'stop'> & Partial<Pick<WorkerFleet, 'kpi' | 'policy' | 'bodyMb' | 'bodyGroup' | 'bodyFolder'>>;

export interface RunFleetBatchInput {
  /** This host's memory seats, when HQ turned them on for it · null or absent = each batch reads the free memory alone. */
  readonly bodySeats?: BodySeats | null;
  readonly fileDoor?: ReturnType<typeof batchFileDoor>;
  /** Absolute real path of the CLI version root captured at batch entry; direct callers may omit it. */
  readonly startVersionRoot?: string;
  readonly goals: readonly BatchGoal[];
  readonly kind: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly owner?: string;
  readonly fleet: BatchFleet;
  /** The spawn, collect and stop handles for the selected remote host. */
  readonly remoteFleet?: (host: string) => BatchFleet;
  readonly host: BatchHost;
  readonly policy: FleetBatchPolicy;
  readonly llmSlots?: number | null;
  readonly hqHost?: string | null;
  readonly hqIdentity?: FleetHqIdentity;
  readonly byHost?: Readonly<Record<string, { readonly idle: number; readonly working: number }>>;
  readonly remote?: BatchRemoteDispatch;
  readonly eligibleRemoteHosts?: readonly string[];
  readonly remoteRoom?: BatchRemoteRoom;
  readonly overlapRoot?: string;
  readonly dryRun?: boolean;
  /** Aborted: no new spawn · running capsules are stopped (their cleanup still runs). */
  readonly signal?: AbortSignal;
  readonly sleep?: (ms: number) => Promise<void>;
  /** the cloud takes this server back: no goal starts any more (default: the notice file of the server's own watch) */
  readonly leaving?: () => boolean;
  readonly now?: () => number;
  /** Each capsule transition, flushed by an interactive caller while the batch is still running. */
  readonly onProgress?: (line: string) => void;
  /** Absolute cap of the enclosing batch, including preflight and decomposition time. */
  readonly wallclockDeadlineAtMs?: number;
  /** FLEET-BATCH-SLOT-WAIT-REMEASURE: the host facts again (default liveBatchHost) — read every slot_wait.remeasure_sec while lanes wait. */
  readonly remeasureHost?: () => BatchHost;
  /** ELAN-WORKDIR-CONTRACT: the batch's run contract, resolved ONCE by the caller — validated before any spawn (refused = no goal
   *  runs) and handed to every capsule as params.workdir (each capsule derives its own body from it). */
  readonly workdir?: { readonly contract: ElanWorkdirContract; readonly policy: ElanWorkdirPolicy };
  /** FLEET-BATCH-CELL-CLAIM-DEDUPE — the door a goal with `cellId` claims through. Absent: such a goal is refused (a cell goal
   *  never runs unclaimed). */
  readonly cellDoor?: BatchCellDoor;
  /** The lease seat of this batch run — unique per run (two runs never share it), default `${owner}`. */
  readonly claimSeat?: string;
  /** FLEET-BATCH-GOAL-DELIVERABLE — the kinds a goal may name (loadBatchBodyKinds). Absent: a goal naming one is refused. */
  readonly bodyKinds?: BatchBodyKinds | null;
  /** FLEET-BATCH-POOL-GATE — the pool payer gate of the batch's brain (agy:* → agy). Absent: no payer gate (as before). */
  readonly accountGate?: BatchAccountGate | null;
  /** SPOT-DIRECT-BATCH-NO-HARVEST — is a host a spot (default: resource facts `preemptible` ⊕ the `spot-` name). A code goal whose
   *  capsule would run on one is refused before launch: HQ must own publication of its branch. */
  readonly spotHost?: (host: string) => boolean;
  /** Local worker leg of an HQ ship dispatch. */
  readonly dispatchedForHarvest?: boolean;
  /** SPOT-PULL-FLEET-CAPSULE — the harvest door for a code goal whose capsule would run on a spot: the goal is
   *  placed as an envelope row (place=envelope) that mission-harvest adopts and lands through HQ (ship → PR).
   *  Absent, or a refused door: the SPOT-DIRECT-BATCH-NO-HARVEST refusal stands (the commit never strands silently). */
  readonly spotHarvest?: (goal: BatchGoal, host: string) => SpotHarvestResult | Promise<SpotHarvestResult>;
}

export type SpotHarvestResult = { readonly ok: true; readonly line: string } | { readonly ok: false; readonly refused: string };

// Only checkout diagnostics are intended for the envelope. Transport errors stay generic.
export class BatchCheckoutError extends Error {}

/**
 * A preflight may reject a host before any work starts. A lost dispatch has an
 * uncertain outcome and may be retried only after the attempt lease expires.
 */
export interface BatchRemoteDispatch {
  /** HQ can publish receipts from this specific worker. */
  readonly shipsSpot?: (host: string) => boolean;
  readonly harvestAtHq?: boolean;
  readonly leaseMs: number;
  notReadyReason?(host: string): string | undefined;
  ready(host: string, signal?: AbortSignal): Promise<boolean>;
  run(host: string, goal: BatchGoal, signal?: AbortSignal, renewClaim?: () => boolean, onActivity?: () => void, attemptLease?: string): Promise<
    { readonly state: 'lost'; readonly detail: string } | { readonly state: 'finished'; readonly envelope: BatchEnvelope }
  >;
}

/** The assignment door's cell hooks (src/worker/assign.ts fleetDoor, structural) — the batch never writes a lease itself. */
export interface BatchCellDoor {
  claim(request: BatchCellRequest, model: string | null): { readonly ok: true } | { readonly ok: false; readonly detail: string };
  bind(request: BatchCellRequest, registryId: string, model: string | null): void;
  renew?(request: BatchCellRequest): boolean;
  release(request: BatchCellRequest): void;
}
export interface BatchCellRequest { readonly cellId: string; readonly owner: string; readonly params?: Readonly<Record<string, unknown>>; readonly coordinated?: boolean }

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const MIB = 1024 * 1024; // not-policy: unit conversion

export function planFleetBatch(input: Pick<RunFleetBatchInput, 'goals' | 'kind' | 'host' | 'policy' | 'llmSlots' | 'hqHost' | 'hqIdentity' | 'byHost' | 'eligibleRemoteHosts' | 'startVersionRoot' | 'remoteRoom' | 'fileDoor'>): BatchPlan {
  return {
    ...(input.startVersionRoot !== undefined ? { startVersionRoot: input.startVersionRoot } : {}),
    kind: input.kind,
    goals: input.goals.length,
    slots: batchSlots(input.host, input.policy, input.llmSlots ?? null),
    lanes: hotFileLanes(input.goals, input.fileDoor?.snapshot()),
    placement: placeBatch({ host: input.host, hqHost: input.hqHost ?? null, hqIdentity: input.hqIdentity, byHost: input.byHost ?? {}, policy: input.policy, eligibleRemoteHosts: input.eligibleRemoteHosts, remoteRoom: input.kind === 'child-harness' ? input.remoteRoom : undefined }),
  };
}

// A local placement can mean waiting for CPU. Do not start scouts or claim sub-cells during that wait.
export async function decomposeIfReady<T>(plan: BatchPlan, walk: () => Promise<T>): Promise<T | null> {
  return plan.kind === 'child-harness' && plan.placement.mode === 'local' && plan.slots.slots > 0 ? walk() : null;
}

export function batchSummaryLine(plan: BatchPlan, envelopes: readonly BatchEnvelope[], maxConcurrent: number, left: number, idleRssBytes: number | null = null, costTableMeasured = false): string {
  const started = envelopes.filter((e) => e.workerId !== null);
  const prs = new Set(envelopes.flatMap((e) => e.state === 'done' && e.outputPr ? [e.outputPr] : []));
  const measured = started.length > 0 && started.every((e) => {
    const m = e.measurement;
    return m?.rss_mb != null && Number.isFinite(m.rss_mb) && m.rss_mb >= 0 && Number.isFinite(m.minutes) && m.minutes >= 0;
  });
  const gbHours = measured ? started.reduce((sum, e) => sum + e.measurement!.rss_mb! / 1024 * e.measurement!.minutes / 60, 0) : null;
  const perPr = gbHours !== null && prs.size > 0 ? (gbHours / prs.size).toFixed(4) : 'unmeasured';
  const kept = envelopes.reduce((n, e) => n + (e.kept?.length ?? 0), 0);
  const idle = idleRssBytes === null ? 'unmeasured' : `${(idleRssBytes / MIB).toFixed(1)} MiB`;
  const count = (s: EnvelopeState): number => envelopes.filter((e) => e.state === s).length;
  const states = (['done', 'continue', 'failed', 'refused', 'stopped', 'timeout', 'placed', 'planned'] as const).filter((s) => count(s) > 0).map((s) => `${s} ${count(s)}`).join(' · ');
  const where = plan.placement.mode === 'local' ? `local ${plan.placement.host}${plan.placement.reason ? ` · ${plan.placement.reason}` : ''}` : plan.placement.mode === 'placed' ? `placed:${plan.placement.host}` : `refused:${plan.placement.reason}`;
  return `batch ${plan.kind} · goals ${plan.goals} · slots ${plan.slots.slots} (${plan.slots.limitedBy}) · lanes ${plan.lanes.length} (serial ${plan.lanes.filter((l) => l.serial).length})`
    + ` · max concurrent ${maxConcurrent} · ${states || 'none'} · GB·h/PR ${perPr} · idle RSS ${idle} · worktrees left ${left}${left > 0 ? ' · RED' : ''}${kept > 0 ? ` · kept ${kept}` : ''} · ${where}${costTableMeasured ? '' : ' · cost table unmeasured'}`;
}

/** Run N goals through the fleet: lanes in parallel up to the slot count, each lane's goals in order, every capsule collected
 *  to its end (the fleet's finish cleans it). One goal's failure is its envelope, never the batch's end. */
function subagentIsolationConstraints(g: BatchGoal, shared: Readonly<Record<string, unknown>>) {
  return {
    isolationTags: [
      ...(Array.isArray(shared.isolationTags) ? shared.isolationTags : []),
      ...(g.isolationTags ?? []),
      ...(contractIsGuarded(g.contract) ? ['risk:security4'] : []),
      ...(shared.security4 !== undefined && shared.security4 !== 'none' ? ['risk:security4'] : []),
    ],
    files: Array.isArray(shared.files) ? [...shared.files, ...(g.files ?? [])] : g.files,
    expectedMinutes: typeof shared.expectedMinutes === 'number' ? Math.max(shared.expectedMinutes, g.expectedMinutes ?? 0) : g.expectedMinutes,
    security4: g.security4,
  };
}

export async function runFleetBatch(input: RunFleetBatchInput): Promise<BatchResult> {
  if (input.kind === 'subagent') {
    const sharedWorkdir = input.params?.workdir as { stateRoot?: string } | undefined;
    const read = isolationLedgerReader(input.workdir?.contract.stateRoot ?? sharedWorkdir?.stateRoot);
    const code = input.goals.some(g => {
      const shared = input.params ?? {};
      const body = resolveBatchGoalBody(g, input.bodyKinds);
      const params = { ...shared, ...subagentIsolationConstraints(g, shared), ...(body.ok ? body.params : {}) };
      const level = resolveCapsuleIsolation(isolationTags(params, read), read).level;
      const floor = maxIsolationLevel(shared.isolationLevel, g.isolationLevel);
      return !['L0', 'L1'].includes(level) || (floor !== undefined && !['L0', 'L1'].includes(floor));
    });
    input = { ...input, policy: subagentBatchPolicy(input.policy, code, loadFleetPoolPolicy()) };
  }
  if (!input.overlapRoot || input.dryRun) return executeBatch(input);
  const root = input.overlapRoot;
  const { dispatchOverlap } = await import('../kit/feature-overlap/inventory.js');
  const { appendHotRow } = await import('../kit/feature-overlap/hot-record.js');
  const overlap = dispatchOverlap(root);
  const batch = crypto.randomUUID();
  const cells: string[] = [];
  try {
    const goals = input.goals.map((g, i) => {
      const files = overlap.files(g, g.pr ?? null);
      if (!files.length) return g;
      const cell = `batch:${batch}:${g.id ?? i}`;
      try {
        appendHotRow(root, { kind: 'predict', at: new Date().toISOString(), cell, files, pid: process.pid, seat: g.seat });
        cells.push(cell);
      } catch (e) { console.warn('Cannot record fleet declaration', e); }
      return { ...g, files, goal: overlap.brief(g, g.pr ?? null) + g.goal };
    });
    return await executeBatch({ ...input, goals });
  } finally {
    for (const cell of cells) {
      try { appendHotRow(root, { kind: 'retire', at: new Date().toISOString(), cell }); }
      catch (e) { console.warn('Cannot retire fleet declaration', e); }
    }
  }
}

async function executeBatch(input: RunFleetBatchInput): Promise<BatchResult> {
  const plan = planFleetBatch(input);
  const ids = goalIds(input.goals);
  const batchId = process.env[batchDispatchEnv.run]?.trim() || input.workdir?.contract.run || crypto.randomUUID();
  const inheritedId = typeof input.params?.endingReportId === 'string' ? input.params.endingReportId.trim() : '';
  // The watcher must be able to reconstruct the id after the batch process is gone.  The batch id is
  // already a fresh attempt id; adding the lease UUID made a silent ending unknowable to the watcher.
  const endingId = (id: string) => inheritedId && ids.length === 1 ? inheritedId : `${batchId}/${id}`;
  const suppliedWorkdir = input.params?.workdir as { stateRoot?: unknown } | undefined;
  const reportRoot = input.workdir?.contract.stateRoot ?? (typeof suppliedWorkdir?.stateRoot === 'string' ? suppliedWorkdir.stateRoot : elanousStateRoot());
  const batchReport = (id: string, phase: RunReportPhase, status?: 'done' | 'failed', folder?: string | null) => {
    if (input.kind !== 'child-harness') return;
    try {
      writeRunReport(reportRoot, { endingId: endingId(id), source: 'batch', phase, ...(status ? { status } : {}), ...(folder ? { folder: basename(folder) } : {}) });
      const repo = input.workdir?.contract.repo;
      if (repo && !process.env.ELANOUS_ENDING_REPORT_REPO) publishPendingRunReports(reportRoot, repo);
    }
    catch (error) { debug.log('fleet-batch', 'ending-report-write-failed', { goalId: id, phase, error: String(error) }); }
  };
  const laneOf = new Map(plan.lanes.flatMap((l) => l.goals.map((g) => [g, l.lane] as const)));
  const byId = new Map(ids.map((id, i) => [id, input.goals[i]!] as const));
  const envelopes = new Map<string, BatchEnvelope>();
  const base = (id: string): Omit<BatchEnvelope, 'state' | 'summary'> => ({ ...batchBrainEvidence(byId.get(id)), id, goal: byId.get(id)!.goal, ...(/^[a-f0-9]{40}$/.test(byId.get(id)!.base ?? '') ? { startCommit: byId.get(id)!.base } : {}), lane: laneOf.get(id)!, workerId: null, left: [] });

  const coded = (e: BatchEnvelope) => ({ ...e, ...classifyCapsuleStage(e) });
  const notRun = (state: EnvelopeState, summary: string, refusal?: BatchEnvelope['refusal']): BatchResult => {
    const env = ids.map((id) => ({ ...base(id), state, summary, ...(refusal ? { refusal } : {}) }));
    return { plan, envelopes: env.map(coded), maxConcurrent: 0, worktreesLeft: 0, summary: batchSummaryLine(plan, env, 0, 0) };
  };
  const placed = plan.placement.mode === 'placed';
  const leasedDispatch = placed && input.kind === 'child-harness' ? input.remote : undefined;
  const remote = plan.placement.mode === 'placed' && input.kind === 'child-harness' ? input.remoteFleet : undefined;
  if (plan.placement.mode === 'placed') {
    if (input.dryRun) return notRun('placed', plan.placement.reason);
    if (!leasedDispatch && !remote) return input.remoteRoom
      ? notRun('refused', `remote dispatch unavailable for ${plan.placement.host}`)
      : notRun('placed', plan.placement.reason);
  }
  if (plan.placement.mode === 'refused') return notRun('refused', plan.placement.reason);
  if (input.workdir) {
    const v = validateElanWorkdirContract(input.workdir.contract, { scope: 'run', policy: input.workdir.policy });
    if (!v.ok) return notRun('refused', elanWorkdirRefusalLine(v));
  }
  if (input.dryRun) {
    const env = ids.map((id) => {
      const body = resolveBatchGoalBody(byId.get(id)!, input.bodyKinds);
      return body.ok ? { ...base(id), state: 'planned' as const, summary: `dry run — nothing spawned${body.code ? '' : ` · ${body.params.deliverable} body · ${body.params.verb ? `verb ${body.params.verb}` : `completion ${body.params.completion ?? '(default)'}`}`}` }
        : { ...base(id), state: 'refused' as const, summary: body.refused };
    });
    return { plan, envelopes: env.map(coded), maxConcurrent: 0, worktreesLeft: 0, summary: batchSummaryLine(plan, env, 0, 0) };
  }
  const fleet = plan.placement.mode === 'placed' && remote && !leasedDispatch ? remote(plan.placement.host) : input.fleet;
  const gateSlots = input.accountGate ? accountGateSlots(input.accountGate) : Infinity;
  const gateLine = (live: number): string => `account ${input.accountGate!.payer} paced (${live}/${gateSlots} live · factor ${input.accountGate!.factor})`;
  // A fallback may have fewer free slots than the host that sized the lane pool.
  const targets = placed ? batchTargets(input).map(([host, { idle }]) => ({
    host, idle, active: new Set<ReturnType<BatchRemoteDispatch['run']>>(),
  })) : [];
  const slots = Math.min(gateSlots, plan.placement.mode === 'placed'
    ? Math.min(targets[0]?.idle ?? 0, plan.slots.llmSlots ?? Infinity)
    : plan.slots.slots);
  if (plan.placement.mode === 'placed' && slots < 1) return notRun('refused', gateSlots < 1 ? gateLine(0) : `no remote slot on ${plan.placement.host}`);
  const slotLine = (s: BatchSlots): string => `limited by ${s.limitedBy} (ram ${s.ramSlots} · cpu ${s.cpuSlots} · llm ${s.llmSlots ?? '—'})`;
  // FLEET-BATCH-SLOT-WAIT-REMEASURE: a local batch (no placement, no leased dispatch) with a wait policy waits for room instead
  const slotWait = plan.placement.mode === 'local' && !leasedDispatch ? input.policy.slotWait : undefined;
  const noRoom = slotWait ? null : judgeLaunch({ goal: ids.join(' '), room: { slots, why: gateSlots < 1 ? gateLine(0) : `no slot on ${plan.placement.host}: ${slotLine(plan.slots)}` } });
  if (noRoom) return notRun('refused', noRoom.why, noRoom.code);

  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = input.now ?? Date.now;
  const timeoutMs = input.policy.goalTimeoutMin * 60_000; // not-policy: minutes → ms
  const finalizeReserveMs = input.kind === 'child-harness' ? (input.policy.wallclockFinalizeReserveMs ?? 0) : 0;
  const stopAtMs = timeoutMs - finalizeReserveMs;
  const measurePhases = input.kind === 'child-harness' && input.policy.dominantPhaseCutMin !== undefined
    && input.policy.goalTimeoutMin >= input.policy.dominantPhaseCutMin;
  let running = 0;
  // A cap of its own only when a shared, longer body time raised it.
  const ownMs = Math.min(stopAtMs, (input.policy.ownTimeoutMin ?? input.policy.goalTimeoutMin) * 60_000 - finalizeReserveMs); // not-policy: minutes → ms
  // the facts given may be another machine's: only this one can be measured again
  const measureAgain = input.remeasureHost ?? (input.host.hostname === hostname() ? liveBatchHost : null);
  const room = input.policy.room && plan.placement.mode !== 'placed' ? new BatchRoom({ policy: input.policy.room, places: Math.max(1, slots), ownMs, now,
    freeMb: () => { try { return measureAgain?.().freeRamMb ?? null; } catch { return null; } }, sizeMb: async id => await fleet.bodyMb?.(id) ?? null }) : null;
  let maxConcurrent = 0;
  const unavailable = new Set<string>();
  const seatOf = new Map<string, HeldSeat>(), unended = new Set<string>();
  const spotHost = input.spotHost ?? liveSpotHost();

  const leaving = input.leaving ?? serverLeaves;
  const notStarted = (id: string): BatchEnvelope => ({ ...base(id), state: 'stopped', summary: NOT_STARTED });
  const runRemote = async (id: string, cellReq: BatchCellRequest | null): Promise<BatchEnvelope> => {
    const remote = input.remote!;
    let redispatched = false;
    let turnedAway: BatchEnvelope['refusal'];
    const notes: string[] = [];
    const finish = (state: EnvelopeState, detail: string): BatchEnvelope =>
      ({ ...base(id), state, summary: [...notes, detail].join(' · ') });
    const goalBody = resolveBatchGoalBody(byId.get(id)!, input.bodyKinds);
    const code = goalBody.ok && goalBody.code;
    for (const { host, idle, active } of targets) {
      if (input.signal?.aborted) break;
      if (idle < 1 || unavailable.has(host)) continue;
      // SPOT-DIRECT-BATCH-NO-HARVEST: only a dispatch that returns the branch to HQ can use a spot.
      if (code && !remote.harvestAtHq && spotHost(host) && !remote.shipsSpot?.(host)) { notes.push(spotNoHarvestLine(host)); continue; }
      const ready = await remote.ready(host, input.signal).catch((error: unknown) =>
        error instanceof BatchCheckoutError ? error.message : false);
      if (ready !== true) {
        unavailable.add(host);
        notes.push(`${host} ${ready || remote.notReadyReason?.(host) || 'unreachable or unavailable'}`);
        continue;
      }
      if (input.signal?.aborted) break;
      while (active.size >= idle && !unavailable.has(host) && !input.signal?.aborted) await Promise.race(active);
      if (input.signal?.aborted) break;
      if (unavailable.has(host)) continue;
      if (input.wallclockDeadlineAtMs !== undefined && now() >= input.wallclockDeadlineAtMs - finalizeReserveMs) {
        return finish('timeout', 'wallclock-cap before remote launch');
      }
      if (leaving()) return { ...notStarted(id), summary: [...notes, notStarted(id).summary].join(' · ') };
      let claimLost = false;
      const renew = cellReq && input.cellDoor?.renew ? () => {
        try { claimLost = !input.cellDoor!.renew!(cellReq); } catch { claimLost = true; }
        return !claimLost;
      } : undefined;
      running += 1;
      maxConcurrent = Math.max(maxConcurrent, running);
      const attempt = remote.run(host, { ...byId.get(id)!, id }, input.signal, renew)
        .catch((error: unknown) => ({ state: 'lost' as const, detail: errText(error) }));
      active.add(attempt);
      const answer = await attempt;
      active.delete(attempt);
      running -= 1;
      if (answer.state === 'finished' && answer.envelope.state === 'refused' && launchElsewhere(answer.envelope.refusal)) {
        // the host said no before any body started: nothing to wait out there, the next host is asked
        unavailable.add(host);
        turnedAway = answer.envelope.refusal;
        notes.push(`${host}: ${answer.envelope.summary}`);
        if (claimLost) return finish('failed', 'coordinator lost its cell claim');
        continue;
      }
      if (answer.state === 'finished') return {
        ...batchBrainEvidence(byId.get(id)), ...answer.envelope, ...classifyCapsuleStage(answer.envelope), id, goal: byId.get(id)!.goal, lane: laneOf.get(id)!,
        ...(byId.get(id)!.pr ? { repairHost: host } : {}),
        summary: [...notes, `${host}: ${answer.envelope.summary}`].join(' · '),
      };

      unavailable.add(host);
      // Even on abort, retain the cell claim until the remote watchdog lease expires.
      await sleep(remote.leaseMs);
      notes.push(`${host} lease expired: ${answer.detail}`);
      if (claimLost) return finish('failed', 'coordinator lost its cell claim');
      if (redispatched) return finish(input.signal?.aborted ? 'stopped' : 'failed', 'redispatch exhausted');
      redispatched = true;
    }
    if (input.signal?.aborted) return finish('stopped', 'batch stopped');
    return { ...finish(redispatched ? 'failed' : 'refused', 'no reachable census host remains'), ...(turnedAway && !redispatched ? { refusal: turnedAway } : {}) };
  };

  const runOne = async (id: string): Promise<BatchEnvelope> => {
    const g = byId.get(id)!;
    if (input.signal?.aborted) return { ...base(id), state: 'stopped', summary: 'batch stopped before this goal started' };
    if (leaving()) return notStarted(id);
    if (input.wallclockDeadlineAtMs !== undefined && now() >= input.wallclockDeadlineAtMs - finalizeReserveMs) {
      input.onProgress?.(`[timeout] ${id} · wallclock-cap before launch`);
      return { ...base(id), state: 'timeout', summary: 'wallclock-cap before launch' };
    }
    const body = resolveBatchGoalBody(g, input.bodyKinds);
    if (!body.ok) return { ...base(id), state: 'refused', summary: body.refused };
    if (input.kind === 'ta') {
      const heavyRamMb = loadFleetPoolPolicy().heavyRamMb;
      if (!isMemoryHeavyBatchGoal(g, heavyRamMb)) {
        return { ...base(id), state: 'refused', summary: `ta pod refused: goal does not declare high memory (expectedRamMb >= ${heavyRamMb} or size:large)` };
      }
    }
    // SPOT-DIRECT-BATCH-NO-HARVEST: a code capsule that would run here (or on the placed host) on a spot is refused before launch
    const localHost = leasedDispatch ? null : plan.placement.mode === 'placed' ? plan.placement.host : input.host.hostname;
    const harvested = plan.placement.mode === 'local' && input.dispatchedForHarvest;
    if (input.kind === 'child-harness' && body.code && !harvested && localHost && spotHost(localHost)) {
      // SPOT-PULL-FLEET-CAPSULE: instead of stranding the goal, its capsule is placed as an envelope row the fleet
      // conductor / mission-harvest adopts — the capsule runs, its receipt row ships the branch through HQ (push/PR).
      const pull = await input.spotHarvest?.(g, localHost);
      if (pull?.ok) {
        input.onProgress?.(`[placed] ${id} · ${pull.line}`);
        return { ...base(id), state: 'placed', summary: `SPOT-PULL-FLEET-CAPSULE: place=envelope on ${localHost} · mission-harvest adopts and lands it through HQ · ${pull.line}` };
      }
      const why = pull && !pull.ok ? `${spotNoHarvestLine(localHost)} · harvest door refused: ${pull.refused}` : spotNoHarvestLine(localHost);
      input.onProgress?.(`[refused] ${id} · ${why}`);
      return { ...base(id), state: 'refused', summary: why };
    }
    const cellId = g.cellId?.trim();
    const execute = leasedDispatch ? runRemote : runCapsule;
    if (!cellId) return execute(id, null);
    if (!input.cellDoor) return { ...base(id), state: 'refused', summary: `cell ${cellId}: no assignment door — a cell goal is never run unclaimed` };
    const req: BatchCellRequest = { cellId, owner: input.claimSeat ?? input.owner ?? 'fleet-batch', params: input.params ?? {}, ...(leasedDispatch ? { coordinated: true } : {}) };
    let claim: { readonly ok: true } | { readonly ok: false; readonly detail: string };
    try { claim = input.cellDoor.claim(req, receiptModel(g)); } catch (error) { claim = { ok: false, detail: `claim threw: ${errText(error)}` }; }
    const taken = claim.ok ? null : judgeLaunch({ goal: g.goal, holder: `cell ${cellId} not claimed: ${claim.detail}` });
    if (taken) return { ...base(id), state: 'refused', summary: taken.why, refusal: taken.code };
    try {
      const result = await execute(id, req);
      // HQ owns the coordinated lease. Preserve the returned body's actual selection before release.
      if (leasedDispatch && result.workerId && result.brainReceipt && result.selectedBrain) {
        try { input.cellDoor.bind(req, result.workerId, result.selectedBrain.model); }
        catch (error) { input.onProgress?.(`[receipt] ${id} failed to bind author brain: ${errText(error)}`); }
      }
      return result;
    } finally {
      try { input.cellDoor.release(req); } catch { /* the door's stale-lease scan closes it (holder done/gone) */ }
    }
  };

  let supplyContracts: ReturnType<typeof loadSupplyContracts> | null | undefined;
  const getSupplyContracts = () => {
    if (supplyContracts !== undefined) return supplyContracts;
    try { supplyContracts = loadSupplyContracts(); } catch { supplyContracts = null; }
    return supplyContracts;
  };

  const runCapsule = async (
    id: string,
    cellReq: BatchCellRequest | null,
    targetOverride?: string,
    promoted?: { readonly outcome: import('./fleet.js').PromotionOutcome; readonly prevWorkerId: string; readonly prevLeft: readonly string[] },
  ): Promise<BatchEnvelope> => {
    const g = byId.get(id)!;
    const body = resolveBatchGoalBody(g, input.bodyKinds); // runOne refused a bad one before the claim
    let requisitionId = typeof input.params?.requisitionId === 'string' ? input.params.requisitionId : undefined;
    let supplyReceipt: import('../kit/supply-requisition/ledger.js').SupplyReceipt | undefined;
    let supplyReceiptId: string | undefined;
    if (g.contract) {
      const contracts = getSupplyContracts();
      if (contracts) {
        const autoReq = requisitionFromGoalContract({ goalId: id, cellId: g.cellId, requester: input.owner ?? 'fleet-batch', contract: g.contract, requisitionId }, contracts);
        const decision = issueSupplyReceipt(autoReq, contracts);
        if (decision.status === 'issued') {
          if (typeof input.params?.supplyReceiptId === 'string' && input.params.supplyReceiptId !== decision.receipt.receiptId) {
            return { ...base(id), state: 'refused', summary: `refused [fleet-batch]: supplied receipt ${input.params.supplyReceiptId} does not match issued receipt ${decision.receipt.receiptId}` };
          }
          supplyReceipt = decision.receipt;
          requisitionId = decision.receipt.requisitionId;
          supplyReceiptId = decision.receipt.receiptId;
        }
      }
    }
    if (input.params?.requireSupplyRequisition === true || g.contract || requisitionId || input.params?.supplyReceiptId) {
      const launchCheck = guardSupplyLaunch({ door: 'fleet-batch', requisitionId, receipt: supplyReceipt });
      if (!launchCheck.ok) return { ...base(id), state: 'refused', summary: launchCheck.refused };
    }
    const prPassport = g.prPassport ?? buildPrPassport(g, [...byId.values()], input.params ?? {});
    if (leaving()) return notStarted(id); // it may have come while this goal was prepared
    // Batch constraints, goal metadata and the normalized body verb are cumulative.
    const shared = input.params ?? {};
    const isolation = input.kind === 'subagent' ? subagentIsolationConstraints(g, shared) : {
      isolationTags: g.isolationTags ?? shared.isolationTags ?? (g.verb ? [`verb:${g.verb}`] : undefined),
      files: g.files, expectedMinutes: g.expectedMinutes, security4: g.security4,
    };
    const isolationLevel = maxIsolationLevel(shared.isolationLevel, g.isolationLevel);
    const target = targetOverride ?? input.kind;
    const effectiveTags = promoted ? [...(Array.isArray(isolation.isolationTags) ? isolation.isolationTags : []), 'risk:host-env'] : isolation.isolationTags;
    const baseWorkdir = input.workdir?.contract ?? (input.params?.workdir as ElanWorkdirContract | undefined);
    const effectiveWorkdir = baseWorkdir ? (promoted ? { ...baseWorkdir, workspace: { level: promoted.outcome.to, tag: 'risk:host-env' } } : baseWorkdir) : undefined;
    let spawned;
    try {
      spawned = await fleet.spawn({ target, goal: g.contract && 'error' in contractFromDocument(g.goal) ? g.goal.trimEnd() + '\n\n' + contractDocumentBlock(g.contract) : g.goal, owner: input.owner ?? 'fleet-batch',
        params: { ...shared, ...(prPassport ? { prPassport } : {}), ...isolation, isolationTags: effectiveTags, ...(target === 'child-harness' ? { endingReportId: endingId(id) } : {}), ...(promoted ? { promotedFrom: promoted.outcome.from, promotionReason: promoted.outcome.reason, attemptBurned: false } : {}), ...(isolationLevel !== undefined ? { isolationLevel } : {}), ...(g.expectedRamMb !== undefined ? { expectedRamMb: g.expectedRamMb } : {}), ...(requisitionId ? { requisitionId } : {}), ...(supplyReceiptId ? { supplyReceiptId } : {}), ...(g.base !== undefined ? { base: g.base } : {}), ...(g.start !== undefined ? { start: g.start } : {}), ...(g.branch !== undefined ? { branch: g.branch } : {}), ...(g.seat !== undefined ? { seat: g.seat } : {}), ...(g.correlation !== undefined ? { correlation: g.correlation } : {}), ...(g.askRunId !== undefined ? { askRunId: g.askRunId } : {}), ...(effectiveWorkdir ? { workdir: effectiveWorkdir } : {}), ...(g.pr ? { repairPr: g.pr, goalId: id, ...(g.recovery ? { recovery: g.recovery } : {}) } : input.params?.goalId === undefined ? { goalId: id } : {}),   // SPOT-WORK-CHECKPOINT-TO-HQ: every capsule knows its goal (the checkpoint ref name)
          ...(g.parent && !g.step && g.contract ? { splitChild: { contract: g.contract, files: g.files ?? [] } } : {}),
          ...(body.ok ? body.params : {}), ...(g.member ? { unionMember: g.member } : {}), phaseCutAfterMs: measurePhases ? input.policy.dominantPhaseCutMin! * 60_000 / 2 : null,
          ...(g.brainEnv ? { brainEnv: g.brainEnv, ...(g.brainReceipt ? { brainReceipt: g.brainReceipt } : {}) } : {}),
          // FLEET-BATCH-VERSION-PIN-1: the version root captured at batch entry rides to the execution boundary
          ...(input.startVersionRoot ? { startVersionRoot: input.startVersionRoot } : {}) } });
    } catch (error) {
      spawned = { ok: false as const, refused: `spawn threw: ${errText(error)}` };
    }
    if (!spawned.ok) {
      if (promoted && targetOverride === 'child-harness' && spawned.refused.includes('no driver child-harness')) {
        return {
          ...base(id), workerId: promoted.prevWorkerId, state: 'failed', left: [...promoted.prevLeft],
          promotion: promoted.outcome, attemptBurned: false,
          summary: `promotion-needed ${promoted.outcome.from}->${promoted.outcome.to} (${promoted.outcome.reason}; attempt not burned)`,
        };
      }
      return { ...base(id), state: 'refused', summary: spawned.refused, ...(spawned.refused.includes('subagent-main-unavailable: ') ? { refusal: 'main-unavailable' as const } : {}) };
    }
    const workerId = spawned.workerId;
    batchReport(id, 'start', undefined, fleet.bodyFolder?.(workerId));
    unended.add(id);
    input.onProgress?.(`[started] ${id} ${workerId}`);
    if (cellReq) { try { input.cellDoor?.bind(cellReq, workerId, receiptModel(g)); } catch { /* the pending row still names the seat */ } }
    running += 1; maxConcurrent = Math.max(maxConcurrent, running);
    const started = now();
    room?.enter(workerId);
    let stopReason: { state: EnvelopeState; why: string } | null = null;
    let nextPromotion: { readonly outcome: import('./fleet.js').PromotionOutcome; readonly prevWorkerId: string; readonly prevLeft: readonly string[] } | null = null;
    let progressReported = false;
    try {
      for (;;) {
        seatOf.get(id)?.body(fleet.bodyGroup?.(workerId) ?? null);
        let c;
        try { c = await fleet.collect(workerId); } catch (error) { c = { refused: `collect threw: ${errText(error)}` }; }
        if ('refused' in c) { input.onProgress?.(`[failed] ${id} ${workerId} · ${c.refused}`); return { ...base(id), workerId, state: 'failed', left: promoted ? [...promoted.prevLeft] : [], summary: c.refused, elapsedMs: Math.max(0, now() - started) }; }
        if (c.final) {
          batchReport(id, 'end', !stopReason && c.result?.ok === true ? 'done' : 'failed');
          unended.delete(id);
          input.onProgress?.(`[${stopReason?.state ?? (c.result?.ok ? 'done' : 'failed')}] ${id} ${workerId} · ${c.result?.summary ?? c.state}`);
          const currentLeft = c.cleanup?.left.map((l) => `${l.path} (${l.reason})`) ?? [];
          const left = promoted ? [...promoted.prevLeft, ...currentLeft] : currentLeft;
          const kept = c.cleanup?.kept?.map((k) => `${k.path} (${k.reason}${k.expiresAt ? ` · expires ${k.expiresAt}` : ''})`) ?? [];
          if (!stopReason && !promoted && target === 'subagent' && c.result?.promotion && c.result.promotion.to === 'L3') {
            nextPromotion = { outcome: c.result.promotion, prevWorkerId: workerId, prevLeft: currentLeft };
            break;
          }
          const local = /CHILD_CLOCK_LOCAL goal=([A-Za-z0-9._-]+) head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+)/i.exec(c.result?.summary ?? '');
          if (input.kind === 'child-harness' && local && local[1] === id && (!stopReason || stopReason.state === 'timeout')) {
            return { ...base(id), workerId, state: 'continue', left, elapsedMs: Math.max(0, now() - started), ...(kept.length ? { kept } : {}), ...(c.residence ? { residence: c.residence } : {}),
              ...(c.result?.graphRunId ? { graphRunId: c.result.graphRunId } : {}), ...(c.result?.stageTimings ? { stageTimings: c.result.stageTimings } : {}),
              ...(c.measurement ? { measurement: c.measurement } : {}), summary: `${stopReason?.why ?? 'graph clock stopped'} · ${local[0]}` };
          }
          const marker = /CHILD_CLOCK_CONTINUE pr=(\d+) head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+)/i.exec(c.result?.summary ?? '');
          const outputPr = Number(c.result?.outputPr?.split('#').at(-1) ?? 0);
          if (input.kind === 'child-harness' && marker && outputPr === Number(marker[1]) && (!stopReason || stopReason.state === 'timeout')) {
            const gate = /rules-gate (?:red|unmeasured|green after autofix)[^\n]*?(?= · turns \d+|$)/.exec(c.result?.summary ?? '')?.[0];
            return { ...base(id), workerId, state: 'continue', left, elapsedMs: Math.max(0, now() - started), ...(kept.length ? { kept } : {}), ...(c.residence ? { residence: c.residence } : {}), outputPr: c.result!.outputPr!, ...(c.result?.graphRunId ? { graphRunId: c.result.graphRunId } : {}), ...(c.result?.stageTimings ? { stageTimings: c.result.stageTimings } : {}), ...(c.measurement ? { measurement: c.measurement } : {}),
              summary: `${stopReason?.why ?? 'graph clock stopped'} · ${marker[0]}${gate ? ` · ${gate}` : ''} · CHILD_RESULT ${id} pr=${marker[1]} head=${marker[2]}` };
          }
          const state: EnvelopeState = stopReason?.state ?? (c.result?.ok ? 'done' : 'failed');
          const summary = stopReason ? `${stopReason.why}${c.result?.summary ? ` · ${c.result.summary}` : ''}` : (c.result?.summary ?? `ended ${c.state}`);
          const reply = c.result?.reply?.trim();
          // A subagent has no process of its own: it ran in this one, and a captain counts members by host and process.
          const ownPid = input.kind === 'subagent' ? process.pid : undefined;
          return { ...base(id), workerId, state, summary, elapsedMs: Math.max(0, now() - started), ...(reply && (!summary.includes(reply) || (c.result?.member && byId.get(id)?.deliverable === 'document')) ? { reply } : {}), ...(c.result?.brains ? { answeredBy: c.result.brains } : {}), ...(c.result?.sessionId ? { sessionId: c.result.sessionId } : {}), left, ...(kept.length ? { kept } : {}), ...(c.residence ? { residence: c.residence } : {}), ...(c.result?.code ? { code: c.result.code } : {}), ...(c.result?.code || c.result?.member ? { pid: c.result?.pid ?? ownPid } : {}), ...(c.graph ? { graph: c.graph } : {}), ...(c.result?.outputPr ? { outputPr: c.result.outputPr } : {}), ...(c.result?.graphRunId ? { graphRunId: c.result.graphRunId } : {}), ...(c.result?.stageTimings ? { stageTimings: c.result.stageTimings } : {}), ...(c.result?.member ? { member: c.result.member } : {}), ...(c.result?.memberReceipt ? { memberReceipt: c.result.memberReceipt } : {}), ...(c.measurement ? { measurement: c.measurement } : {}), ...(c.result?.promotion ? { promotion: c.result.promotion, attemptBurned: c.result.promotion.attemptBurned } : {}), ...(promoted ? { promotedFrom: promoted.outcome.from, promotion: promoted.outcome, attemptBurned: false } : {}) };
        }
        if (!progressReported) { batchReport(id, 'progress'); progressReported = true; }
        const timings = measurePhases ? c.phaseTimings : undefined;
        const measured = !stopReason && timings ? measureGoalTimeout(timings.phases, input.policy.dominantPhaseCutMin) : null;
        const phaseCut = timings && measured && !('error' in measured) && measured.cut
          && PREPARATION_PHASES.has(measured.cut.phase) && measured.cut.phase === timings.active.phase && measured.cut.minutes === timings.active.minutes ? measured.reason : null;
        const memory: string | null = stopReason ? null : await room?.memoryStop(workerId) ?? null;
        const gaveWay = !stopReason && ownMs < stopAtMs && room?.mayGoOn(workerId) === false;
        if (!stopReason && (input.signal?.aborted || phaseCut || memory || gaveWay || (finalizeReserveMs ? now() - started >= stopAtMs : now() - started > timeoutMs)
          || (input.wallclockDeadlineAtMs !== undefined && now() >= input.wallclockDeadlineAtMs - finalizeReserveMs))) {
          stopReason = input.signal?.aborted ? { state: 'stopped', why: typeof input.signal.reason === 'string' ? input.signal.reason : 'batch stopped' } : { state: 'timeout', why: finalizeReserveMs || input.wallclockDeadlineAtMs !== undefined
            ? `wallclock-cap: ${input.policy.goalTimeoutMin} min` : `over ${input.policy.goalTimeoutMin} min` };
          if (stopReason.state === 'timeout' && gaveWay) stopReason.why = `wallclock-cap: ${input.policy.ownTimeoutMin} min, every place was taken and enough bodies already run longer`;
          else if (memory && stopReason.state === 'timeout' && !phaseCut) stopReason = { state: 'stopped', why: memory };
          if (phaseCut && stopReason.state === 'timeout') stopReason.why = `wallclock-cap: ${phaseCut}`;
          input.onProgress?.(`[${stopReason.state}] ${id} ${workerId} · ${stopReason.why}`);
          const r = await fleet.stop(workerId, stopReason.state === 'timeout' ? `${GOAL_TIMEOUT_STOP}: ${stopReason.why}` : stopReason.why).catch((error: unknown) => ({ ok: false as const, refused: errText(error) }));
          if (!r.ok) return { ...base(id), workerId, state: stopReason.state, summary: `${stopReason.why} · stop refused: ${r.refused}`, elapsedMs: Math.max(0, now() - started) };
          if (r.detail?.includes('terminal ledger failed')) input.onProgress?.(`[${stopReason.state}] ${id} ${workerId} · ${r.detail}`);
          continue;
        }
        if (input.signal) {
          if (input.signal.aborted) continue;
          await new Promise<void>((resolve) => {
            const onAbort = () => resolve();
            input.signal!.addEventListener('abort', onAbort, { once: true });
            void sleep(input.policy.pollMs).then(resolve, resolve).finally(() => input.signal!.removeEventListener('abort', onAbort));
          });
        } else {
          await sleep(input.policy.pollMs);
        }
      }
    } finally { running -= 1; room?.leave(workerId); }
    if (nextPromotion) return runCapsule(id, cellReq, 'child-harness', nextPromotion);
    throw new Error('Unreachable capsule loop exit');
  };

  // FLEET-BATCH-SLOT-WAIT-REMEASURE (12-11 07:59 minim5 · 09:23 msb1: 12 goals each refused at once — one measure, taken while the
  // previous batch's capsules had just ended and load1 was still high). Lanes beyond the started runners wait: every remeasureSec
  // the host is read again and as many lanes start as the new room allows (capped by the LLM ceiling, minus the lanes started at
  // the previous tick — load1 lags, so a capsule started a tick ago is not yet fully in it). Past maxMin with nothing running the
  // waiting goals are refused «slot-timeout»; with runners alive they keep draining the queue (no growth after the deadline). A batch
  // whose first measure already gave room never enters this wait — its slot count stays the one-shot measure, as before.
  const waitForSlots = async (w: NonNullable<FleetBatchPolicy['slotWait']>): Promise<void> => {
    const measureHost = input.remeasureHost ?? liveBatchHost;
    const deadline = now() + w.maxMin * 60_000; // not-policy: minutes → ms
    const host = plan.placement.mode === 'local' ? plan.placement.host : input.host.hostname;
    let last = plan.slots;
    let startedLastTick = 0;
    debug.log('fleet-batch', 'slot-wait', { host, waiting: queue.length, running: inFlight, maxMin: w.maxMin, remeasureSec: w.remeasureSec, slots: last.slots, limitedBy: last.limitedBy });
    input.onProgress?.(`[waiting] slot wait on ${host}`);
    while (queue.length > 0 && !input.signal?.aborted && now() < deadline) {
      await new Promise<void>((resolve) => {
        wake = resolve;
        const onAbort = (): void => resolve();
        input.signal?.addEventListener('abort', onAbort, { once: true });
        // never sleep past the deadline: a max_min shorter than one tick still ends on time
        const ms = Math.max(0, Math.min(w.remeasureSec * 1000, deadline - now())); // not-policy: s → ms
        void sleep(ms).then(resolve, resolve).finally(() => input.signal?.removeEventListener('abort', onAbort));
      });
      wake = null;
      // past the deadline nothing new starts — the waiting lanes fall to the slot-timeout below (or drain on held slots)
      if (queue.length === 0 || input.signal?.aborted || now() >= deadline) break;
      let fresh: BatchSlots;
      let measured: BatchHost;
      try { measured = measureHost(); fresh = batchSlots(measured, input.policy, null); } catch (error) { debug.log('fleet-batch', 'slot-remeasure-failed', { host, error: errText(error) }); continue; }
      last = { ...fresh, llmSlots: plan.slots.llmSlots };
      const reported = last.llmSlots !== null && last.llmSlots < fresh.slots ? { ...last, limitedBy: 'llm' as const } : last;
      const reason = gateSlots < Math.min(fresh.slots, last.llmSlots ?? Infinity) ? `${gateLine(inFlight)} · ` : '';
      process.stderr.write(`slot wait on ${host}: ${reason}${slotLine(reported)} · free RAM ${measured.freeRamMb} MB · load1 ${measured.load1 ?? '—'} · ${Math.max(0, (deadline - now()) / 1000)}s left\n`);
      // a measure that ran across the deadline starts nothing (a slow host read must not launch past the limit)
      if (now() >= deadline) break;
      const more = Math.max(0, fresh.slots - startedLastTick);
      const cap = Math.min(plan.slots.llmSlots ?? Infinity, gateSlots, inFlight + more);
      room?.widen(cap);
      let started = 0;
      while (inFlight < cap && queue.length > 0) { start(); started += 1; }
      startedLastTick = started;
      if (started > 0) debug.log('fleet-batch', 'slot-grow', { host, started, running: inFlight, waiting: queue.length, free: fresh.slots, limitedBy: fresh.limitedBy });
    }
    if (queue.length === 0 || inFlight > 0) return;
    const aborted = !!input.signal?.aborted;
    const why = aborted ? 'batch stopped while waiting for a slot'
      : `slot-timeout: no slot on ${host} within ${w.maxMin} min (re-measured every ${w.remeasureSec}s): ${slotLine(last)}`;
    const left = queue.splice(0).flatMap((l) => l.goals);
    for (const id of left) envelopes.set(id, { ...base(id), state: aborted ? 'stopped' : 'refused', summary: why, ...(aborted ? {} : { refusal: 'slot-timeout' as const }) });
    debug.log('fleet-batch', aborted ? 'slot-wait-stopped' : 'slot-timeout', { host, goals: left, maxMin: w.maxMin, slots: last.slots, limitedBy: last.limitedBy, cpuSlots: last.cpuSlots, ramSlots: last.ramSlots });
  };

  const untilAbort = (wait: Promise<void>) => new Promise<void>((resolve, reject) => {
    if (input.signal?.aborted) return resolve();
    const stop = () => resolve();
    input.signal?.addEventListener('abort', stop, { once: true });
    void wait.then(resolve, reject).finally(() => input.signal?.removeEventListener('abort', stop));
  });
  // HOST-MEMORY-LEDGER-BODIES: a body that runs here takes its memory from the host's one ledger first.
  const seated = async (id: string): Promise<BatchEnvelope> => {
    if (!input.bodySeats || plan.placement.mode !== 'local' || leasedDispatch || (input.kind !== 'subagent' && input.kind !== 'child-harness')) return runOne(id);
    const g = byId.get(id)!, body = resolveBatchGoalBody(g, input.bodyKinds), w = input.policy.slotWait;
    // A goal comes back only when its last run did not finish, so what that run held is the least it needs.
    const usual = body.ok && !body.code && input.policy.lightBodies ? input.policy.lightBodies.capsuleRssMb : input.bodySeats.mb(input.kind);
    const mb = Math.max(usual, g.expectedRamMb ?? 0);
    const seat = await waitForSeat(input.bodySeats, { owner: `${input.owner ?? 'fleet-batch'}:${id}`, kind: input.kind, mb }, {
      now, maxMs: (w?.maxMin ?? 0) * 60_000, tickMs: (w?.remeasureSec ?? 1) * 1000, sleep: ms => untilAbort(sleep(ms)), stopped: () => !!input.signal?.aborted, // not-policy: unit conversion
      canRun: () => { try { return batchSlots(measureAgain?.() ?? input.host, input.policy).ramSlots > 0; } catch { return false; } },
      say: why => input.onProgress?.(`[waiting] ${id} · memory seat: ${why}`) });
    if ('release' in seat) {
      seatOf.set(id, seat);
      // Memory is given back when the body was seen to end. A body this batch lost sight of keeps its seat until its processes are gone.
      try { return await runOne(id); } finally { seatOf.delete(id); if (unended.has(id)) seat.leave(); else seat.release(); }
    }
    return input.signal?.aborted ? { ...base(id), state: 'stopped', summary: 'batch stopped while waiting for a memory seat' }
      : { ...base(id), state: 'refused', refusal: 'slot-timeout', summary: `slot-timeout: no memory seat on ${input.host.hostname} within ${w?.maxMin ?? 0} min: ${seat.why}` };
  };
  const queue = [...plan.lanes].sort((a, b) => Number(!!a.waitingFor) - Number(!!b.waitingFor));
  const retried = new Set<string>();
  const runner = async (): Promise<void> => {
    for (let lane = queue.shift(); lane; lane = queue.shift()) {
      const goals = lane.goals.map(id => byId.get(id)!);
      while (lane.goals.some(id => retried.has(id)) && !input.signal?.aborted && !room!.roomFor(plan.slots.perCapsuleMb)) await untilAbort(sleep(input.policy.pollMs));
      let release: (() => void) | undefined;
      const waits = new Map<string, number>();
      const waited = () => waits.size ? { waited: [...waits].map(([why, ms]) => { const [file, by] = why.split(' · '); return { file: file!, by: by ?? '', minutes: ms / 60_000 }; }) } : {};
      if (input.fileDoor && goals.some(g => g.files?.length || g.pr != null)) {
        const w = input.policy.slotWait;
        const until = Math.min(input.wallclockDeadlineAtMs ?? Infinity, now() + (w?.maxMin ?? 0) * 60_000);
        while (true) {
          const entry = await input.fileDoor.enter(goals);
          if (typeof entry === 'function') { release = entry; break; }
          const stopped = input.signal?.aborted;
          if (!w || stopped || now() >= until) {
            for (const id of lane.goals) envelopes.set(id, { ...base(id), state: stopped ? 'stopped' : 'refused', summary: `file lane wait: ${entry}`, ...waited() });
            break;
          }
          input.onProgress?.(`[waiting] ${lane.lane} · ${entry}`);
          const since = now();
          await untilAbort(sleep(Math.min(w.remeasureSec * 1000, until - since)));
          waits.set(entry, (waits.get(entry) ?? 0) + now() - since);
        }
        if (!release) continue;
      }
      try {
        for (const [i, id] of lane.goals.entries()) {
          const envelope = await seated(id);
          if (!retried.has(id) && memoryStopOf(envelope) && !input.signal?.aborted) {
            // the goal was not at fault: it waits behind the others and runs again once there is room. The goals after it in this lane
            // share its files, so they wait with it: their order never changes.
            retried.add(id);
            queue.push({ ...lane, goals: lane.goals.slice(i) });
            input.onProgress?.(`[waiting] ${id} · ${envelope.summary}`);
            break;
          } else envelopes.set(id, { ...envelope, ...waited() });
        }
      }
      finally { release?.(); }
    }
  };
  // A started runner holds its slot: it takes the next waiting lane when its own ends (the room it was given stays its own).
  const runners: Promise<void>[] = [];
  let inFlight = 0;
  let wake: (() => void) | null = null;
  const start = (): void => {
    inFlight += 1;
    runners.push(runner().finally(() => { inFlight -= 1; wake?.(); }));
  };
  for (let i = 0; i < Math.min(Math.max(0, slots), plan.lanes.length); i += 1) start();
  // FLEET-BATCH-POOL-GATE: the goals the payer gate holds back are shown as waiting (they start as capsules end)
  if (input.accountGate && queue.length > 0) {
    const held = queue.flatMap((l) => l.goals);
    for (const id of held) input.onProgress?.(`[waiting] ${id} · ${gateLine(inFlight)}`);
    debug.log('fleet-batch', 'account-wait', { payer: input.accountGate.payer, allowed: gateSlots, factor: input.accountGate.factor, running: inFlight, waiting: held });
  }
  // only a batch that measured no room at all waits — one that got room keeps the old fixed slot count (its runners drain the queue)
  if (slotWait && slots < 1 && queue.length > 0) await waitForSlots(slotWait);
  await Promise.all(runners);
  const env = ids.map((id) => coded(envelopes.get(id)!));
  const left = env.reduce((n, e) => n + e.left.length, 0);
  const cost = fleet.policy?.drivers['child-harness']?.cost;
  return { plan, envelopes: env, maxConcurrent, worktreesLeft: left, summary: batchSummaryLine(plan, env, maxConcurrent, left, fleet.kpi?.({ landings: 0 }).idleRssBytes ?? null, cost?.rssMb != null && cost.minutes != null) };
}

// ---------- live host facts ----------

/** This host's RAM / CPU now. Available RAM: Linux MemAvailable · macOS free+inactive+speculative+purgeable pages · else os.freemem. */
export function liveBatchHost(): BatchHost {
  let freeRamMb = freemem() / MIB;
  try {
    if (platform() === 'linux') {
      const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (m) freeRamMb = Number(m[1]) / 1024; // not-policy: KiB → MiB
    } else if (platform() === 'darwin') {
      const out = execFileSync('vm_stat', { encoding: 'utf8' });
      const page = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 0);
      const pages = ['Pages free', 'Pages inactive', 'Pages speculative', 'Pages purgeable']
        .reduce((n, k) => n + Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(out)?.[1] ?? 0), 0);
      if (page > 0 && pages > 0) freeRamMb = (pages * page) / MIB;
    }
  } catch { /* os.freemem stays */ }
  return { hostname: hostname(), totalRamMb: Math.floor(totalmem() / MIB), freeRamMb: Math.floor(freeRamMb), cpus: Math.max(1, cpus().length), load1: loadavg()[0] ?? 0 };
}
