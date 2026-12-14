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
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../kit/goal-contract/index.js';
import { guardSupplyLaunch, issueSupplyReceipt, loadSupplyContracts, requisitionFromGoalContract } from '../kit/supply-requisition/index.js';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cpus, freemem, hostname, loadavg, platform, totalmem } from 'node:os';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { GOAL_TIMEOUT_STOP } from './capsule-salvage-push.js';
import { workerFleetPolicyPath, type FleetGraphCollect, type WorkerFleet } from './fleet.js';
import { elanWorkdirRefusalLine, validateElanWorkdirContract, type ElanWorkdirContract, type ElanWorkdirPolicy } from './workdir-contract.js';

// ---------- policy (graphs/policies/worker-fleet.yaml `batch:`) ----------

export interface FleetBatchPolicy {
  /** RSS of one idle capsule process (MiB). */
  readonly capsuleRssMb: number;
  /** What one capsule's test run adds at its peak (MiB). */
  readonly testPeakMb: number;
  /** RAM kept for the OS and the parent (MiB) — never handed to capsules. */
  readonly osReserveMb: number;
  /** CPU cores one capsule needs. */
  readonly cpuPerCapsule: number;
  /** FLEET-GATE-RESERVE: on a host with at least `minCpus` cores, `cpus` cores no capsule may take — the gates' (pregate · ratchet ·
   *  tsc) room · absent = none (a small single machine keeps every core). */
  readonly gateReserve?: { readonly minCpus: number; readonly cpus: number };
  readonly pollMs: number;
  /** FLEET-BATCH-SLOT-WAIT-REMEASURE: a local batch that finds no room waits up to `maxMin`, re-measuring the host every
   *  `remeasureSec`, and starts lanes as room appears · absent = refuse at once (the old one-shot measure). */
  readonly slotWait?: { readonly maxMin: number; readonly remeasureSec: number };
  readonly goalTimeoutMin: number;
  /** Time reserved inside the wallclock cap for stopping, ledger writes and salvage. */
  readonly wallclockFinalizeReserveMs?: number;
  /** true: on the declared HQ host heavy children are placed elsewhere or refused, never run locally. */
  readonly refuseLocalOnHq: boolean;
  /** ELAN-LIGHT-BODY-SLOTS: bodies whose work is a model's (document · data · media work graphs — no build, no test run) — their own
   *  RSS, no test peak, and no CPU share (the host's load does not gate them; RAM and LLM still do) · absent = every body
   *  is a code capsule. */
  readonly lightBodies?: { readonly kinds: readonly string[]; readonly capsuleRssMb: number };
}

const posInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const nonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Parse the `batch:` block of the worker-fleet policy. Every missing or bad key is listed — the batch never runs on a guess. */
export function parseFleetBatchPolicy(text: string): { policy: FleetBatchPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let raw: Record<string, unknown> = {};
  try {
    const doc = parseYaml(text) as { batch?: unknown } | null;
    if (doc?.batch && typeof doc.batch === 'object') raw = doc.batch as Record<string, unknown>;
    else errors.push('batch: a mapping is required');
  } catch (error) {
    errors.push(`batch: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Object.hasOwn(raw, 'max_parallel')) errors.push('batch.max_parallel: unsupported; remove this setting and use RAM, CPU and LLM capacity');
  const need = <T>(key: string, v: T | null, what: string): T => { if (v === null) errors.push(`batch.${key}: ${what}`); return v as T; };
  const p = {
    capsuleRssMb: need('capsule_rss_mb', posInt(raw.capsule_rss_mb), 'a positive integer is required'),
    testPeakMb: need('test_peak_mb', nonNeg(raw.test_peak_mb), 'a number ≥ 0 is required'),
    osReserveMb: need('os_reserve_mb', nonNeg(raw.os_reserve_mb), 'a number ≥ 0 is required'),
    cpuPerCapsule: need('cpu_per_capsule', typeof raw.cpu_per_capsule === 'number' && raw.cpu_per_capsule > 0 ? raw.cpu_per_capsule : null, 'a number > 0 is required'),
    ...(raw.gate_reserve === undefined ? {} : (() => {
      const g = (raw.gate_reserve ?? {}) as Record<string, unknown>;
      const minCpus = nonNeg(g.min_cpus); const cpus = nonNeg(g.cpus);
      if (minCpus === null) errors.push('batch.gate_reserve.min_cpus: a number ≥ 0 is required');
      if (cpus === null) errors.push('batch.gate_reserve.cpus: a number ≥ 0 is required');
      return minCpus === null || cpus === null ? {} : { gateReserve: { minCpus, cpus } };
    })()),
    pollMs: need('poll_ms', posInt(raw.poll_ms), 'a positive integer is required'),
    ...(raw.slot_wait === undefined ? {} : (() => {
      const w = (raw.slot_wait ?? {}) as Record<string, unknown>;
      const maxMin = nonNeg(w.max_min); const remeasureSec = posInt(w.remeasure_sec);
      if (maxMin === null) errors.push('batch.slot_wait.max_min: a number ≥ 0 is required');
      if (remeasureSec === null) errors.push('batch.slot_wait.remeasure_sec: a positive integer is required');
      return maxMin === null || remeasureSec === null ? {} : { slotWait: { maxMin, remeasureSec } };
    })()),
    goalTimeoutMin: need('goal_timeout_min', posInt(raw.goal_timeout_min), 'a positive integer is required'),
    ...(raw.wallclock_finalize_reserve_ms === undefined ? {} : (() => {
      const reserve = nonNeg(raw.wallclock_finalize_reserve_ms);
      if (reserve === null) errors.push('batch.wallclock_finalize_reserve_ms: a number ≥ 0 is required');
      else if (reserve >= Number(raw.goal_timeout_min) * 60_000) errors.push('batch.wallclock_finalize_reserve_ms: must be less than goal_timeout_min');
      return reserve === null ? {} : { wallclockFinalizeReserveMs: reserve };
    })()),
    ...(raw.light_bodies === undefined ? {} : (() => {
      const l = (raw.light_bodies ?? {}) as Record<string, unknown>;
      const kinds = Array.isArray(l.kinds) && l.kinds.length && l.kinds.every(k => typeof k === 'string' && k) ? (l.kinds as string[]) : null;
      const rss = posInt(l.capsule_rss_mb);
      if (!kinds) errors.push('batch.light_bodies.kinds: a non-empty list of deliverable kinds is required');
      if (rss === null) errors.push('batch.light_bodies.capsule_rss_mb: a positive integer is required');
      return kinds && rss !== null ? { lightBodies: { kinds, capsuleRssMb: rss } } : {};
    })()),
    refuseLocalOnHq: need('refuse_local_on_hq', typeof raw.refuse_local_on_hq === 'boolean' ? raw.refuse_local_on_hq : null, 'true or false is required'),
  };
  return errors.length > 0 ? { policy: null, errors } : { policy: p, errors };
}

export function loadFleetBatchPolicy(path = workerFleetPolicyPath()): FleetBatchPolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const parsed = parseFleetBatchPolicy(readFileSync(path, 'utf8'));
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

// ---------- slots ----------

export interface BatchHost {
  readonly hostname: string;
  /** Total RAM in MiB; null when the host fact only reports available RAM (then the OS reserve comes off the available RAM). */
  readonly totalRamMb: number | null;
  /** RAM the OS says is available now (MiB). */
  readonly freeRamMb: number;
  readonly cpus: number;
  /** 1-minute load average — a busy host (pregate · other capsules) gives fewer CPU slots. */
  readonly load1?: number;
}

export type SlotLimit = 'ram' | 'cpu' | 'llm';

export interface BatchSlots {
  readonly slots: number;
  readonly ramSlots: number;
  readonly cpuSlots: number;
  /** null = no LLM ceiling known (not limiting). */
  readonly llmSlots: number | null;
  readonly limitedBy: SlotLimit;
  readonly perCapsuleMb: number;
  readonly usableRamMb: number;
}

/** Pure: how many capsules may run at once. RAM: (min(total − reserve, available)) ÷ (capsule rss + test peak) —
 *  16 GiB → 3 · 32 GiB → 8 with the policy's 450 + 3100 MiB and 4096 MiB reserve. CPU: (cores − load) ÷ cores per capsule. */
export function batchSlots(host: BatchHost, policy: FleetBatchPolicy, llmSlots: number | null = null, deliverable: string | null = null): BatchSlots {
  const light = deliverable !== null && !!policy.lightBodies?.kinds.includes(deliverable);
  const perCapsuleMb = light ? policy.lightBodies!.capsuleRssMb : policy.capsuleRssMb + policy.testPeakMb;
  const usableRamMb = Math.max(0, host.totalRamMb === null ? host.freeRamMb - policy.osReserveMb : Math.min(host.totalRamMb - policy.osReserveMb, host.freeRamMb));
  const ramSlots = Math.floor(usableRamMb / perCapsuleMb);
  // FLEET-GATE-RESERVE (12-06 msb1 load 108–128 on 32 cores: 16 nested decompose batches each saw idle cores — gates timed out):
  // the reserved cores are never handed to capsules, whatever the load reads now.
  const reserve = policy.gateReserve && host.cpus >= policy.gateReserve.minCpus ? policy.gateReserve.cpus : 0;
  const cpuSlots = Math.floor(Math.max(0, host.cpus - reserve - Math.max(0, host.load1 ?? 0)) / policy.cpuPerCapsule);
  const llm = llmSlots === null ? null : Math.max(0, Math.floor(llmSlots));
  // a light body waits on a model, not on this host's cores — the load never gates it (RAM · llm still do)
  const candidates: [SlotLimit, number][] = [['ram', ramSlots], ...(light ? [] : [['cpu', cpuSlots] as [SlotLimit, number]]), ...(llm === null ? [] : [['llm', llm] as [SlotLimit, number]])];
  let [limitedBy, slots] = candidates[0]!;
  for (const [k, n] of candidates.slice(1)) if (n < slots) { limitedBy = k; slots = n; }
  return { slots, ramSlots, cpuSlots, llmSlots: llm, limitedBy, perCapsuleMb, usableRamMb };
}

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

// ---------- hot-file lanes ----------

export interface BatchGoal {
  /** Caller's label (default g1, g2, …). */
  readonly id?: string;
  readonly goal: string;
  readonly contract?: GoalContract;
  /** Caller identity and base for an individually submitted harness goal. */
  readonly base?: string;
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
  /** CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the open PR this goal repairs — its capsule starts on that PR's head (not the default
   *  branch) and its commits go back to that PR's branch (src/worker/fleet-child-harness.ts repair target). */
  readonly pr?: number;
  /** FLEET-DECOMPOSE-FLEET-FAILURES: failures of this cell across the fleet (the caller's count) — the size node takes the larger of
   *  this and the host's own outcomes ledger. */
  readonly pastFailures?: number;
  /** FLEET-BATCH-GOAL-DELIVERABLE: the deliverable kind this goal makes (worker-fleet.yaml child-harness deliverable_runtime) —
   *  absent = code. */
  readonly deliverable?: string;
  /** FLEET-INDIVISIBLE-SKIP-DECOMPOSE: the author already judged this goal one unit — launched as one capsule without walking
   *  goal-decompose (its scout/sub-cell claims took the host's slots: 12-09 scene backfill «no slot» 2/2). */
  readonly indivisible?: boolean;
  /** FLEET-BATCH-GOAL-DELIVERABLE: the completion kind (task-hand COMPLETION_KINDS) — picks the work graph a non-code body walks. */
  readonly completion?: string;
  /** CAPSULE-CHILD-BRAIN-LEASE: the preferred brain (contract name or model ref) — the supply ladder still decides. */
  readonly brain?: string;
  /** LAUNCH-ON-LIVE-SUPPLY: the brain receipt's seed env (ELANOUS_LLM_MODEL · ELANOUS_LLM_PROVIDER) and its id — the capsule's
   *  child rides exactly this brain. */
  readonly brainEnv?: Readonly<Record<string, string>>;
  readonly brainReceipt?: string;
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
}

export type BatchGoalBody =
  | { readonly ok: true; readonly code: boolean; readonly params: Readonly<{ deliverable?: string; completion?: string }> }
  | { readonly ok: false; readonly refused: string };

/**
 * Pure: the body a batch goal grows. Neither kind named → code (no params · today's body). A completion alone that is not code
 * work takes the plain deliverable whose default completion it is, else the first plain deliverable in policy order (every plain
 * deliverable runs the same work-graph runtime — the completion picks the graph). Unknown kinds and a code/plain contradiction
 * are refused, never guessed.
 */
export function resolveBatchGoalBody(goal: Pick<BatchGoal, 'deliverable' | 'completion'>, kinds: BatchBodyKinds | null | undefined): BatchGoalBody {
  const deliverable = goal.deliverable?.trim() || null;
  const completion = goal.completion?.trim() || null;
  if (!deliverable && !completion) return { ok: true, code: true, params: {} };
  if (!kinds) return { ok: false, refused: 'this batch knows no deliverable/completion kinds — a goal naming one is never run as code' };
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
  const [{ COMPLETION_KINDS }, { loadHeteroBodyContract }, { loadChildHarnessEngineSettings, bodyNeedsCheckout }] = await Promise.all([
    import('../task-agent/task-hand.js'), import('../kit/hetero-body/contract.js'), import('./child-harness-graph.js'),
  ]);
  const contract = loadHeteroBodyContract();
  const settings = loadChildHarnessEngineSettings(workerFleetPolicyPath());
  return {
    completions: [...COMPLETION_KINDS],
    codeCompletions: [...contract.workGraph.codeCompletions],
    deliverableCompletion: { ...contract.workGraph.deliverableCompletion },
    deliverables: Object.fromEntries(Object.keys(settings.deliverableRuntime).map((k) => [k, !bodyNeedsCheckout(settings, k)])),
  };
}

export interface BatchLane {
  readonly lane: string;
  readonly serial: boolean;
  /** Goal ids in input order. */
  readonly goals: readonly string[];
  /** Shared files that joined this lane (empty for a lane of one). */
  readonly sharedFiles: readonly string[];
}

export const goalIds = (goals: readonly BatchGoal[]): string[] => goals.map((g, i) => g.id?.trim() || `g${i + 1}`);

/** Pure: union-find over declared files — goals sharing ≥1 file are one serial lane; lanes keep first-appearance order. */
export function hotFileLanes(goals: readonly BatchGoal[]): BatchLane[] {
  const ids = goalIds(goals);
  const parent = goals.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const owner = new Map<string, number>();
  const fileCount = new Map<string, number>();
  goals.forEach((g, i) => {
    for (const f of new Set([...(g.files ?? []), ...(g.cellId?.trim() ? [`cell:${g.cellId.trim()}`] : [])])) {
      fileCount.set(f, (fileCount.get(f) ?? 0) + 1);
      const o = owner.get(f);
      if (o === undefined) owner.set(f, i);
      else { const a = find(o); const b = find(i); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); }
    }
  });
  const groups = new Map<number, number[]>();
  goals.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, members]) => {
    const shared = [...new Set(members.flatMap((i) => [...(goals[i]!.files ?? []), ...(goals[i]!.cellId?.trim() ? [`cell:${goals[i]!.cellId!.trim()}`] : [])]))].filter((f) => (fileCount.get(f) ?? 0) > 1).sort();
    return { lane: members.length > 1 ? `hot:${shared[0] ?? ids[members[0]!]}` : `lane:${ids[members[0]!]}`, serial: members.length > 1,
      goals: members.map((i) => ids[i]!), sharedFiles: shared };
  });
}

// ---------- placement (HQ rule) ----------

export type BatchPlacement =
  | { readonly mode: 'local'; readonly host: string }
  | { readonly mode: 'placed'; readonly host: string; readonly reason: string }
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

/** Pure: local unless this host is the declared HQ (and the policy refuses local runs there). Then the non-HQ host with the
 *  most idle workers in the census (ties: fewer working, then name) — or a refusal line when the census names none. */
export function placeBatch(input: {
  readonly host: BatchHost;
  readonly hqHost: string | null;
  readonly byHost: Readonly<Record<string, { readonly idle: number; readonly working: number }>>;
  readonly policy: FleetBatchPolicy;
  readonly eligibleRemoteHosts?: readonly string[];
}): BatchPlacement {
  const here = shortHost(input.host.hostname);
  if (!input.policy.refuseLocalOnHq || !input.hqHost || shortHost(input.hqHost) !== here) return { mode: 'local', host: here };
  const hq = shortHost(input.hqHost);
  const others = rankedBatchHosts(input.byHost, hq, input.eligibleRemoteHosts);
  if (others.length === 0) return { mode: 'refused', reason: `${here} is the HQ host — heavy child harnesses do not run here and the worker census names no other host` };
  const [h, c] = others[0]!;
  return { mode: 'placed', host: h, reason: `${here} is the HQ host — placed on ${h} (census idle ${c.idle} · working ${c.working})` };
}

// ---------- run ----------

export type EnvelopeState = 'done' | 'failed' | 'refused' | 'stopped' | 'timeout' | 'placed' | 'planned';

export interface BatchEnvelope {
  readonly id: string;
  readonly goal: string;
  readonly lane: string;
  readonly workerId: string | null;
  readonly state: EnvelopeState;
  readonly summary: string;
  /** Verified structured output PR identity; prose references are not outputs. */
  readonly outputPr?: string;
  readonly graph?: FleetGraphCollect;
  /** Paths the capsule's cleanup could not remove (target: none). */
  readonly left: readonly string[];
  readonly rssPeakMb?: number;
  /** FLEET-BATCH-SLOT-WAIT-REMEASURE: why a slot refusal happened — `no-slot` (no wait policy · one measure) or `slot-timeout`
   *  (waited the policy's max with nothing running and the room never came). Absent on every other envelope. */
  readonly refusal?: 'no-slot' | 'slot-timeout';
  readonly measurement?: { readonly driver: string; readonly rss_mb: number | null; readonly minutes: number; readonly source: string };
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

export type BatchFleet = Pick<WorkerFleet, 'spawn' | 'collect' | 'stop'> & Partial<Pick<WorkerFleet, 'kpi' | 'policy'>>;

export interface RunFleetBatchInput {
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
  readonly byHost?: Readonly<Record<string, { readonly idle: number; readonly working: number }>>;
  readonly remote?: BatchRemoteDispatch;
  readonly eligibleRemoteHosts?: readonly string[];
  readonly dryRun?: boolean;
  /** Aborted: no new spawn · running capsules are stopped (their cleanup still runs). */
  readonly signal?: AbortSignal;
  readonly sleep?: (ms: number) => Promise<void>;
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
}

/**
 * A preflight may reject a host before any work starts. A lost dispatch has an
 * uncertain outcome and may be retried only after the attempt lease expires.
 */
export interface BatchRemoteDispatch {
  readonly leaseMs: number;
  ready(host: string, signal?: AbortSignal): Promise<boolean>;
  run(host: string, goal: BatchGoal, signal?: AbortSignal, renewClaim?: () => boolean): Promise<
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

export function planFleetBatch(input: Pick<RunFleetBatchInput, 'goals' | 'kind' | 'host' | 'policy' | 'llmSlots' | 'hqHost' | 'byHost' | 'eligibleRemoteHosts' | 'startVersionRoot'>): BatchPlan {
  return {
    ...(input.startVersionRoot !== undefined ? { startVersionRoot: input.startVersionRoot } : {}),
    kind: input.kind,
    goals: input.goals.length,
    slots: batchSlots(input.host, input.policy, input.llmSlots ?? null),
    lanes: hotFileLanes(input.goals),
    placement: placeBatch({ host: input.host, hqHost: input.hqHost ?? null, byHost: input.byHost ?? {}, policy: input.policy, eligibleRemoteHosts: input.eligibleRemoteHosts }),
  };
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
  const idle = idleRssBytes === null ? 'unmeasured' : `${(idleRssBytes / MIB).toFixed(1)} MiB`;
  const count = (s: EnvelopeState): number => envelopes.filter((e) => e.state === s).length;
  const states = (['done', 'failed', 'refused', 'stopped', 'timeout', 'placed', 'planned'] as const).filter((s) => count(s) > 0).map((s) => `${s} ${count(s)}`).join(' · ');
  const where = plan.placement.mode === 'local' ? `local ${plan.placement.host}` : plan.placement.mode === 'placed' ? `placed:${plan.placement.host}` : `refused:${plan.placement.reason}`;
  return `batch ${plan.kind} · goals ${plan.goals} · slots ${plan.slots.slots} (${plan.slots.limitedBy}) · lanes ${plan.lanes.length} (serial ${plan.lanes.filter((l) => l.serial).length})`
    + ` · max concurrent ${maxConcurrent} · ${states || 'none'} · GB·h/PR ${perPr} · idle RSS ${idle} · worktrees left ${left}${left > 0 ? ' · RED' : ''} · ${where}${costTableMeasured ? '' : ' · cost table unmeasured'}`;
}

/** Run N goals through the fleet: lanes in parallel up to the slot count, each lane's goals in order, every capsule collected
 *  to its end (the fleet's finish cleans it). One goal's failure is its envelope, never the batch's end. */
export async function runFleetBatch(input: RunFleetBatchInput): Promise<BatchResult> {
  const plan = planFleetBatch(input);
  const ids = goalIds(input.goals);
  const laneOf = new Map(plan.lanes.flatMap((l) => l.goals.map((g) => [g, l.lane] as const)));
  const byId = new Map(ids.map((id, i) => [id, input.goals[i]!] as const));
  const envelopes = new Map<string, BatchEnvelope>();
  const base = (id: string): Omit<BatchEnvelope, 'state' | 'summary'> => ({ id, goal: byId.get(id)!.goal, lane: laneOf.get(id)!, workerId: null, left: [] });

  const notRun = (state: EnvelopeState, summary: string, refusal?: BatchEnvelope['refusal']): BatchResult => {
    const env = ids.map((id) => ({ ...base(id), state, summary, ...(refusal ? { refusal } : {}) }));
    return { plan, envelopes: env, maxConcurrent: 0, worktreesLeft: 0, summary: batchSummaryLine(plan, env, 0, 0) };
  };
  const placed = plan.placement.mode === 'placed';
  const leasedDispatch = placed && input.kind === 'child-harness' ? input.remote : undefined;
  const remote = plan.placement.mode === 'placed' && input.kind === 'child-harness' ? input.remoteFleet : undefined;
  if (plan.placement.mode === 'placed' && (input.dryRun || (!leasedDispatch && !remote))) return notRun('placed', plan.placement.reason);
  if (plan.placement.mode === 'refused') return notRun('refused', plan.placement.reason);
  if (input.workdir) {
    const v = validateElanWorkdirContract(input.workdir.contract, { scope: 'run', policy: input.workdir.policy });
    if (!v.ok) return notRun('refused', elanWorkdirRefusalLine(v));
  }
  if (input.dryRun) {
    const env = ids.map((id) => {
      const body = resolveBatchGoalBody(byId.get(id)!, input.bodyKinds);
      return body.ok ? { ...base(id), state: 'planned' as const, summary: `dry run — nothing spawned${body.code ? '' : ` · ${body.params.deliverable} body · completion ${body.params.completion ?? '(default)'}`}` }
        : { ...base(id), state: 'refused' as const, summary: body.refused };
    });
    return { plan, envelopes: env, maxConcurrent: 0, worktreesLeft: 0, summary: batchSummaryLine(plan, env, 0, 0) };
  }
  const fleet = plan.placement.mode === 'placed' && remote && !leasedDispatch ? remote(plan.placement.host) : input.fleet;
  const gateSlots = input.accountGate ? accountGateSlots(input.accountGate) : Infinity;
  const gateLine = (live: number): string => `account ${input.accountGate!.payer} paced (${live}/${gateSlots} live · factor ${input.accountGate!.factor})`;
  const slots = Math.min(gateSlots, leasedDispatch ? Math.min(1, input.llmSlots ?? 1) : plan.placement.mode === 'placed'
    ? Math.min(input.byHost?.[plan.placement.host]?.idle ?? 0, input.llmSlots ?? Infinity)
    : plan.slots.slots);
  if (plan.placement.mode === 'placed' && slots < 1) return notRun('refused', gateSlots < 1 ? gateLine(0) : `no remote slot on ${plan.placement.host}`);
  const slotLine = (s: BatchSlots): string => `limited by ${s.limitedBy} (ram ${s.ramSlots} · cpu ${s.cpuSlots} · llm ${s.llmSlots ?? '—'})`;
  // FLEET-BATCH-SLOT-WAIT-REMEASURE: a local batch (no placement, no leased dispatch) with a wait policy waits for room instead
  const slotWait = plan.placement.mode === 'local' && !leasedDispatch ? input.policy.slotWait : undefined;
  if (slots < 1 && !slotWait) return notRun('refused', gateSlots < 1 ? gateLine(0) : `no slot on ${plan.placement.host}: ${slotLine(plan.slots)}`, 'no-slot');

  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = input.now ?? Date.now;
  const timeoutMs = input.policy.goalTimeoutMin * 60_000; // not-policy: minutes → ms
  const finalizeReserveMs = input.kind === 'child-harness' ? (input.policy.wallclockFinalizeReserveMs ?? 0) : 0;
  const stopAtMs = timeoutMs - finalizeReserveMs;
  let running = 0;
  let maxConcurrent = 0;
  const targets = placed ? rankedBatchHosts(input.byHost ?? {}, input.hqHost ?? '', input.eligibleRemoteHosts) : [];
  const unavailable = new Set<string>();

  const runRemote = async (id: string, cellReq: BatchCellRequest | null): Promise<BatchEnvelope> => {
    const remote = input.remote!;
    let redispatched = false;
    const notes: string[] = [];
    const finish = (state: EnvelopeState, detail: string): BatchEnvelope =>
      ({ ...base(id), state, summary: [...notes, detail].join(' · ') });
    for (const [host] of targets) {
      if (input.signal?.aborted) break;
      if (unavailable.has(host)) continue;
      if (!await remote.ready(host, input.signal).catch(() => false)) {
        unavailable.add(host);
        notes.push(`${host} unreachable or unavailable`);
        continue;
      }
      if (input.signal?.aborted) break;
      maxConcurrent = Math.max(maxConcurrent, 1);
      let claimLost = false;
      const renew = cellReq && input.cellDoor?.renew ? () => {
        try { claimLost = !input.cellDoor!.renew!(cellReq); } catch { claimLost = true; }
        return !claimLost;
      } : undefined;
      const answer = await remote.run(host, { ...byId.get(id)!, id }, input.signal, renew)
        .catch((error: unknown) => ({ state: 'lost' as const, detail: errText(error) }));
      if (answer.state === 'finished') return {
        ...answer.envelope, id, goal: byId.get(id)!.goal, lane: laneOf.get(id)!,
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
    return finish(redispatched ? 'failed' : 'refused', 'no reachable census host remains');
  };

  const runOne = async (id: string): Promise<BatchEnvelope> => {
    const g = byId.get(id)!;
    if (input.signal?.aborted) return { ...base(id), state: 'stopped', summary: 'batch stopped before this goal started' };
    if (input.wallclockDeadlineAtMs !== undefined && now() >= input.wallclockDeadlineAtMs - finalizeReserveMs) {
      input.onProgress?.(`[timeout] ${id} · wallclock-cap before launch`);
      return { ...base(id), state: 'timeout', summary: 'wallclock-cap before launch' };
    }
    const body = resolveBatchGoalBody(g, input.bodyKinds);
    if (!body.ok) return { ...base(id), state: 'refused', summary: body.refused };
    const cellId = g.cellId?.trim();
    const execute = leasedDispatch ? runRemote : runCapsule;
    if (!cellId) return execute(id, null);
    if (!input.cellDoor) return { ...base(id), state: 'refused', summary: `cell ${cellId}: no assignment door — a cell goal is never run unclaimed` };
    const req: BatchCellRequest = { cellId, owner: input.claimSeat ?? input.owner ?? 'fleet-batch', params: input.params ?? {}, ...(leasedDispatch ? { coordinated: true } : {}) };
    let claim: { readonly ok: true } | { readonly ok: false; readonly detail: string };
    try { claim = input.cellDoor.claim(req, null); } catch (error) { claim = { ok: false, detail: `claim threw: ${errText(error)}` }; }
    if (!claim.ok) return { ...base(id), state: 'refused', summary: `cell ${cellId} not claimed: ${claim.detail}` };
    try { return await execute(id, req); } finally {
      try { input.cellDoor.release(req); } catch { /* the door's stale-lease scan closes it (holder done/gone) */ }
    }
  };

  let supplyContracts: ReturnType<typeof loadSupplyContracts> | null | undefined;
  const getSupplyContracts = () => {
    if (supplyContracts !== undefined) return supplyContracts;
    try { supplyContracts = loadSupplyContracts(); } catch { supplyContracts = null; }
    return supplyContracts;
  };

  const runCapsule = async (id: string, cellReq: BatchCellRequest | null): Promise<BatchEnvelope> => {
    const g = byId.get(id)!;
    const body = resolveBatchGoalBody(g, input.bodyKinds); // runOne refused a bad one before the claim
    let requisitionId = typeof input.params?.requisitionId === 'string' ? input.params.requisitionId : undefined;
    let supplyReceiptId = typeof input.params?.supplyReceiptId === 'string' ? input.params.supplyReceiptId : undefined;
    if (!requisitionId && g.contract) {
      const contracts = getSupplyContracts();
      if (contracts) {
        const autoReq = requisitionFromGoalContract({ goalId: id, cellId: g.cellId, requester: input.owner ?? 'fleet-batch', contract: g.contract }, contracts);
        const decision = issueSupplyReceipt(autoReq, contracts);
        if (decision.status === 'issued') {
          requisitionId = decision.receipt.requisitionId;
          supplyReceiptId = decision.receipt.receiptId;
        }
      }
    }
    if (input.params?.requireSupplyRequisition === true || g.contract) {
      const launchCheck = guardSupplyLaunch({ door: 'fleet-batch', requisitionId });
      if (!launchCheck.ok) return { ...base(id), state: 'refused', summary: launchCheck.refused };
    }
    let spawned;
    try {
      spawned = await fleet.spawn({ target: input.kind, goal: g.contract && 'error' in contractFromDocument(g.goal) ? g.goal.trimEnd() + '\n\n' + contractDocumentBlock(g.contract) : g.goal, owner: input.owner ?? 'fleet-batch',
        params: { ...(input.params ?? {}), ...(requisitionId ? { requisitionId } : {}), ...(supplyReceiptId ? { supplyReceiptId } : {}), ...(g.base !== undefined ? { base: g.base } : {}), ...(g.seat !== undefined ? { seat: g.seat } : {}), ...(g.correlation !== undefined ? { correlation: g.correlation } : {}), ...(g.askRunId !== undefined ? { askRunId: g.askRunId } : {}), ...(input.workdir ? { workdir: input.workdir.contract } : {}), ...(g.pr ? { repairPr: g.pr, goalId: id } : input.params?.goalId === undefined ? { goalId: id } : {}),   // SPOT-WORK-CHECKPOINT-TO-HQ: every capsule knows its goal (the checkpoint ref name)
          ...(body.ok ? body.params : {}),
          ...(g.brainEnv ? { brainEnv: g.brainEnv, ...(g.brainReceipt ? { brainReceipt: g.brainReceipt } : {}) } : {}),
          // FLEET-BATCH-VERSION-PIN-1: the version root captured at batch entry rides to the execution boundary
          ...(input.startVersionRoot ? { startVersionRoot: input.startVersionRoot } : {}) } });
    } catch (error) {
      return { ...base(id), state: 'refused', summary: `spawn threw: ${errText(error)}` };
    }
    if (!spawned.ok) return { ...base(id), state: 'refused', summary: spawned.refused };
    const workerId = spawned.workerId;
    input.onProgress?.(`[started] ${id} ${workerId}`);
    if (cellReq) { try { input.cellDoor?.bind(cellReq, workerId, null); } catch { /* the pending row still names the seat */ } }
    running += 1; maxConcurrent = Math.max(maxConcurrent, running);
    const started = now();
    let stopReason: { state: EnvelopeState; why: string } | null = null;
    try {
      for (;;) {
        let c;
        try { c = await fleet.collect(workerId); } catch (error) { c = { refused: `collect threw: ${errText(error)}` }; }
        if ('refused' in c) { input.onProgress?.(`[failed] ${id} ${workerId} · ${c.refused}`); return { ...base(id), workerId, state: 'failed', summary: c.refused }; }
        if (c.final) {
          input.onProgress?.(`[${stopReason?.state ?? (c.result?.ok ? 'done' : 'failed')}] ${id} ${workerId} · ${c.result?.summary ?? c.state}`);
          const left = c.cleanup?.left.map((l) => `${l.path} (${l.reason})`) ?? [];
          const salvagedPr = stopReason?.state === 'timeout' ? Number(c.result?.outputPr?.split('#').at(-1) ?? 0) : 0;
          if (salvagedPr > 0) {
            return { ...base(id), workerId, state: 'done', left, outputPr: c.result!.outputPr!, ...(c.measurement ? { measurement: c.measurement } : {}),
              summary: `${stopReason!.why} · salvaged to PR ${salvagedPr}${c.result?.summary ? ` · ${c.result.summary}` : ''} · CHILD_RESULT ${id} pr=${salvagedPr}` };
          }
          const state: EnvelopeState = stopReason?.state ?? (c.result?.ok ? 'done' : 'failed');
          const summary = stopReason ? `${stopReason.why}${c.result?.summary ? ` · ${c.result.summary}` : ''}` : (c.result?.summary ?? `ended ${c.state}`);
          return { ...base(id), workerId, state, summary, left, ...(c.graph ? { graph: c.graph } : {}), ...(c.result?.outputPr ? { outputPr: c.result.outputPr } : {}), ...(c.measurement ? { measurement: c.measurement } : {}) };
        }
        if (!stopReason && (input.signal?.aborted || (finalizeReserveMs ? now() - started >= stopAtMs : now() - started > timeoutMs)
          || (input.wallclockDeadlineAtMs !== undefined && now() >= input.wallclockDeadlineAtMs - finalizeReserveMs))) {
          stopReason = input.signal?.aborted ? { state: 'stopped', why: typeof input.signal.reason === 'string' ? input.signal.reason : 'batch stopped' } : { state: 'timeout', why: finalizeReserveMs || input.wallclockDeadlineAtMs !== undefined
            ? `wallclock-cap: ${input.policy.goalTimeoutMin} min` : `over ${input.policy.goalTimeoutMin} min` };
          input.onProgress?.(`[${stopReason.state}] ${id} ${workerId} · ${stopReason.why}`);
          const r = await fleet.stop(workerId, stopReason.state === 'timeout' ? `${GOAL_TIMEOUT_STOP}: ${stopReason.why}` : stopReason.why).catch((error: unknown) => ({ ok: false as const, refused: errText(error) }));
          if (!r.ok) return { ...base(id), workerId, state: stopReason.state, summary: `${stopReason.why} · stop refused: ${r.refused}` };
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
    } finally { running -= 1; }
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
      try { fresh = batchSlots(measureHost(), input.policy, null); } catch (error) { debug.log('fleet-batch', 'slot-remeasure-failed', { host, error: errText(error) }); continue; }
      last = { ...fresh, llmSlots: plan.slots.llmSlots };
      // a measure that ran across the deadline starts nothing (a slow host read must not launch past the limit)
      if (now() >= deadline) break;
      const room = Math.max(0, fresh.slots - startedLastTick);
      const cap = Math.min(plan.slots.llmSlots ?? Infinity, gateSlots, inFlight + room);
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

  const queue = [...plan.lanes];
  const runner = async (): Promise<void> => {
    for (let lane = queue.shift(); lane; lane = queue.shift()) {
      for (const id of lane.goals) envelopes.set(id, await runOne(id));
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
  const env = ids.map((id) => envelopes.get(id)!);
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
