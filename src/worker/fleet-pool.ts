// UNIFIED-FLEET-POOL (0.4.5 P0 · 대표 12-04 05:44 «서브에이전트의 10여 개 제약은 왜 있나요? 서브에이전트가 자식 하니스와 이종 간에 합쳐서
// 함대를 구성해도 되잖아요» ⊕ 05:45 «워커 간에 결합에 문제가 있으면 안 될 것 같은데요» · «언제든지 서로 합칠 수 있는 구조로» ⊕ 05:46
// LOOSE-FEDERATION-PREEMPTIBLE «언제든지 종료될 수 있는 VM … 느슨한 연합이 리질리언스를 키울 수 있도록»).
//
// S: four bodies run a task — an in-process subagent, a child harness, a Pod, a hand tab — and each caller (Agent tool · subagent
//    fan-out · map-reduce@1 · fleet batch) placed work its own way under its own count (the Agent tool's 11 = 8 short lane + 3
//    long lane, #40054 · a remote budget of 40 · a remote live cap of 20).
// C: none of those counts came from a real constraint, and the bodies could not mix: a session stopped at 11 while worker hosts
//    sat idle, a body that joined mid-run was invisible until restart, and every VM was treated as if it never went away.
// Q: one pool, one scheduler for every body, whose only limits are real ones read from ledgers — and that survives any body
//    joining, leaving, dying or being preempted, with every task answered exactly once?
// A: this file. Bodies are WORLD FACTS (re-read every tick — joining is a row, not code). Placement = shape order (fleet-pool.yaml
//    `shapes`) × host RAM/CPU room × the payer's concurrency × pace factor × the task's universe. One envelope, one heartbeat lease
//    per attempt, one notification per (task, origin) — an aggregate ref line, the raw output already in the store. A lost attempt
//    (offline · lease expired · going away · body left) resumes from its last checkpoint on another body. Pools merge under one
//    captain and split back with their tasks, leases and subscribers intact.
// 세 얼굴: 관측 = snapshot() (live by body/host · queued · leases · delivered · notifications per task · parent tokens · re-dispatch ·
//          reclaimed · preempted · duplicates) · 판단 근거 = graphs/policies/fleet-pool.yaml ⊕ the body facts ⊕ the account gate ·
//          수복과 인계 = re-dispatch from checkpoint · one failure notification after max_redispatch / timeout / unserved wait.
import { atLeast } from './work-limits.js';
import { bodyFitScore, loadBodyHandlerPolicy, mixBodyFallback } from '../graph-runner/body-handler.js';
import { capsulePlacementRefusal, type CapsuleCapability, type CapsuleRequirement } from './capsule-placement.js';
import policyDoc from '../../graphs/policies/fleet-pool.yaml';
import accountPolicyDoc from '../../graphs/policies/fleet-pool/accounts.yaml';
import cliPolicyDoc from '../../graphs/policies/fleet-pool/cli.yaml';
import placementPolicyDoc from '../../graphs/policies/fleet-pool/placement.yaml';

import { MEMORY_LEVELS, accountedFreeMemory, memoryLevel, parseSubagentMemoryPolicy, subagentMemory, type MemoryAdmission, type MemoryLevel, type RssSample, type SubagentMemoryPolicy } from './fleet-memory-admit.js';

// ---------- policy ----------

export type BodyKind = 'in-process' | 'child-harness' | 'pod' | 'hand-tab' | 'gate' | 'hetero-cli';
export type WorkShape = 'light' | 'artifact' | 'heavy' | 'stateful' | 'interactive';
export const BODY_KINDS: readonly BodyKind[] = ['in-process', 'child-harness', 'pod', 'hand-tab', 'gate', 'hetero-cli'];
export const WORK_SHAPES: readonly WorkShape[] = ['light', 'artifact', 'heavy', 'stateful', 'interactive'];

export const HETERO_CLIS = ['codex', 'claude', 'agy', 'grok'] as const;
export type HeteroCli = typeof HETERO_CLIS[number];

export interface FleetPoolPolicy {
  readonly subagentMemory: SubagentMemoryPolicy;
  readonly cliCommands: Readonly<Record<HeteroCli, readonly string[]>>;
  readonly cliStartFailures: number;
  readonly cliCoolOffS: number;
  readonly bodies: Readonly<Record<BodyKind, { readonly rssMb: number; readonly cpu: number }>>;
  readonly osReserveMb: number;
  readonly shapes: Readonly<Record<WorkShape, readonly BodyKind[]>>;
  readonly heavyBudgetMinutes: number;
  readonly statefulMinutes: number;
  readonly heavyRamMb: number;
  readonly timeoutMin: Readonly<Record<WorkShape, number>>;
  readonly accountConcurrency: Readonly<Record<string, number>>;
  readonly parentBudgetTokens: number;
  readonly summaryChars: number;
  readonly charsPerToken: number;
  readonly leaseTtlS: number;
  readonly tickS: number;
  readonly preemptGraceS: number;
  readonly goingAwayDir: string;
  /** the guardian's preemptible join rows (relative to the seat-state root) · '' = none */
  readonly joinFile: string;
  readonly maxRedispatch: number;
  readonly unservedWaitMin: number;
  readonly join: readonly BodyFact[];
}

const FILE = 'graphs/policies/fleet-pool.yaml';

/** Pure: validate the parsed policy. Every bad key is named — the pool never runs on a guess. */
export function parseFleetPoolPolicy(raw: unknown): FleetPoolPolicy {
  const errors: string[] = [];
  const doc = (raw ?? {}) as Record<string, unknown>;
  const map = (v: unknown, path: string): Record<string, unknown> => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    errors.push(`${path}: a mapping is required`);
    return {};
  };
  const num = (v: unknown, path: string, min: number): number => {
    if (typeof v === 'number' && Number.isFinite(v) && v >= min) return v;
    errors.push(`${path}: a number ≥ ${min} is required`);
    return min;
  };
  const bodiesRaw = map(doc.bodies, 'bodies');
  const bodies = {} as Record<BodyKind, { rssMb: number; cpu: number }>;
  for (const k of BODY_KINDS) {
    const b = map(bodiesRaw[k], `bodies.${k}`);
    bodies[k] = { rssMb: num(b.rss_mb, `bodies.${k}.rss_mb`, 1), cpu: num(b.cpu, `bodies.${k}.cpu`, 0.01) };
  }
  const shapesRaw = map(doc.shapes, 'shapes');
  const shapes = {} as Record<WorkShape, BodyKind[]>;
  for (const s of WORK_SHAPES) {
    const v = shapesRaw[s];
    if (!Array.isArray(v) || v.length === 0 || v.some((x) => !BODY_KINDS.includes(x as BodyKind))) {
      errors.push(`shapes.${s}: a list of ${BODY_KINDS.join(' | ')} is required`);
      shapes[s] = [];
    } else shapes[s] = v as BodyKind[];
  }
  const timeoutRaw = map(doc.timeout_min, 'timeout_min');
  const timeoutMin = {} as Record<WorkShape, number>;
  for (const s of WORK_SHAPES) timeoutMin[s] = num(timeoutRaw[s], `timeout_min.${s}`, 1);
  const conc = map(map(doc.accounts, 'accounts').concurrency, 'accounts.concurrency');
  const accountConcurrency: Record<string, number> = {};
  for (const [k, v] of Object.entries(conc)) accountConcurrency[k] = num(v, `accounts.concurrency.${k}`, 0);
  const pc = map(doc.parent_context, 'parent_context');
  const leases = map(doc.leases, 'leases');
  const preempt = map(doc.preempt, 'preempt');
  const joinRaw = doc.join === undefined ? [] : doc.join;
  if (!Array.isArray(joinRaw)) errors.push('join: a list is required');
  const join = Array.isArray(joinRaw) ? joinRaw.map((r, i) => bodyFactFromYaml(r, `join[${i}]`, errors)) : [];
  const goingAwayDir = typeof preempt.going_away_dir === 'string' && preempt.going_away_dir ? preempt.going_away_dir : '';
  if (!goingAwayDir) errors.push('preempt.going_away_dir: a path is required');
  const supervision = map(doc.cli_supervision, 'cli_supervision');
  const commands = map(doc.cli_commands, 'cli_commands');
  const cliCommands = {} as Record<HeteroCli, string[]>;
  for (const cli of HETERO_CLIS) {
    const args = commands[cli];
    if (!Array.isArray(args) || args.length === 0 || args.some((arg) => typeof arg !== 'string' || !arg))
      errors.push(`cli_commands.${cli}: an argument list is required`);
    else cliCommands[cli] = args;
  }
  const p: FleetPoolPolicy = {
    subagentMemory: parseSubagentMemoryPolicy(doc.subagent_memory ?? placementPolicyDoc.subagent_memory),
    cliCommands,
    cliStartFailures: num(supervision.consecutive_start_failures, 'cli_supervision.consecutive_start_failures', 1),
    cliCoolOffS: num(supervision.cool_off_s, 'cli_supervision.cool_off_s', 1),
    bodies,
    osReserveMb: num(map(doc.host, 'host').os_reserve_mb, 'host.os_reserve_mb', 0),
    shapes,
    heavyBudgetMinutes: num(doc.heavy_budget_minutes_at_least, 'heavy_budget_minutes_at_least', 1),
    statefulMinutes: num(map(doc.size, 'size').stateful_minutes_at_least, 'size.stateful_minutes_at_least', 1),
    heavyRamMb: num(map(doc.size, 'size').heavy_ram_mb_at_least, 'size.heavy_ram_mb_at_least', 1),
    timeoutMin,
    accountConcurrency,
    parentBudgetTokens: num(pc.budget_tokens, 'parent_context.budget_tokens', 1),
    summaryChars: num(pc.summary_chars, 'parent_context.summary_chars', 0),
    charsPerToken: num(pc.chars_per_token, 'parent_context.chars_per_token', 1),
    leaseTtlS: num(leases.ttl_s, 'leases.ttl_s', 1),
    tickS: num(leases.tick_s, 'leases.tick_s', 1),
    preemptGraceS: num(preempt.grace_s, 'preempt.grace_s', 0),
    goingAwayDir,
    joinFile: typeof preempt.join_file === 'string' ? preempt.join_file : '',
    maxRedispatch: num(doc.max_redispatch, 'max_redispatch', 0),
    unservedWaitMin: num(doc.unserved_wait_min, 'unserved_wait_min', 1),
    join,
  };
  if (errors.length > 0) throw new Error(`${FILE}: ${errors.join('; ')}`);
  return p;
}

/** Pure: one declared body row (YAML snake_case) → a body fact. */
export function bodyFactFromYaml(raw: unknown, path: string, errors: string[]): BodyFact {
  const r = (raw ?? {}) as Record<string, unknown>;
  const str = (k: string): string => {
    const v = r[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`${path}.${k}: a string is required`);
    return '';
  };
  const opt = (k: string): number | undefined => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? r[k] as number : undefined);
  const kind = str('kind') as BodyKind;
  if (kind && !BODY_KINDS.includes(kind)) errors.push(`${path}.kind: one of ${BODY_KINDS.join(' | ')} is required`);
  const cli = kind === 'hetero-cli' ? str('cli') as HeteroCli : undefined;
  const payer = kind === 'hetero-cli' ? str('payer') : undefined;
  if (cli !== undefined && !HETERO_CLIS.includes(cli)) errors.push(`${path}.cli: unsupported CLI`);
  const hold = typeof r.new_work_hold === 'string' && r.new_work_hold.trim()
    ? r.new_work_hold.trim()
    : r.new_work_hold === true
      ? true
      : undefined;
  const fact: BodyFact = {
    ...(cli !== undefined ? { cli, payer } : {}),
    ...(r.rss_by_level && typeof r.rss_by_level === 'object' ? { rssByLevel: r.rss_by_level as BodyFact['rssByLevel'] } : {}),
    id: str('id'), kind, host: str('host'), universe: typeof r.universe === 'string' ? r.universe : 'prod', online: r.online !== false,
    ...(hold !== undefined ? { newWorkHold: hold } : {}),
    ...(opt('ram_total_mb') !== undefined ? { ramTotalMb: opt('ram_total_mb') } : {}),
    ...(opt('ram_free_mb') !== undefined ? { ramFreeMb: opt('ram_free_mb') } : {}),
    ...(opt('cpus') !== undefined ? { cpus: opt('cpus') } : {}),
    ...(opt('load1') !== undefined ? { load1: opt('load1') } : {}),
    ...(opt('free_slots') !== undefined ? { freeSlots: opt('free_slots') } : {}),
  };
  return fact;
}

let cached: FleetPoolPolicy | null = null;
export function loadFleetPoolPolicy(): FleetPoolPolicy {
  cached ??= parseFleetPoolPolicy({
    ...policyDoc,
    ...accountPolicyDoc,
    ...cliPolicyDoc,
    ...placementPolicyDoc,
  });
  return cached;
}

// ---------- world facts ----------

/** One body as the world ledger states it. Joining the pool = a row appears; leaving = it disappears or goes offline. */
export interface BodyFact {
  readonly capsule?: CapsuleCapability;
  /** Fresh per-level incremental RSS measurements from the host sampler (MiB, epoch ms). */
  readonly rssByLevel?: Readonly<Partial<Record<MemoryLevel, RssSample>>>;
  /** Required for hetero-cli rows. A negative probe is diagnostic and cannot be placed. */
  readonly cli?: HeteroCli;
  readonly payer?: string;
  readonly cliProbe?: { readonly at: number; readonly reason?: string };
  readonly id: string;
  readonly kind: BodyKind;
  readonly host: string;
  /** The universe this body serves (prod · test · …) — a task runs only on a body of its own universe. */
  readonly universe: string;
  readonly online: boolean;
  /** A «going away soon» fact (spot preemption notice · maintenance) — no new work; running attempts checkpoint and hand back. */
  readonly goingAway?: boolean;
  /** An active new-work hold on the host (reserved · maintenance · drain) — no new work placed; running attempts finish. */
  readonly newWorkHold?: string | boolean;
  /** Host RAM / CPU facts (bodies on one host share them). */
  readonly ramTotalMb?: number;
  readonly ramFreeMb?: number;
  readonly cpus?: number;
  readonly load1?: number;
  /** A ledger-counted body (Pod pool · census idle slots): free slots NOW, already net of what runs there. */
  readonly freeSlots?: number;
}

/** The account gate of one payer: what the provider serves at once (null = no fact) × the live pace factor (0 = at cap). */
export interface AccountGate { readonly concurrency: number | null; readonly factor: number }

// ---------- envelope · notification ----------

export interface Checkpoint { readonly step: string; readonly index: number; readonly ref: string | null }

/** The ONE envelope every body receives. */
export interface PoolEnvelope {
  readonly capsule?: CapsuleRequirement;
  /** Isolation ladder supplies the level; legacy in-process work has no workspace (L0). */
  readonly isolationLevel?: MemoryLevel;
  /** The work kind in copilot-goal.yaml's body fit table. */
  readonly workKind?: string;
  readonly taskId: string;
  readonly description: string;
  readonly prompt: string;
  /** The LLM payer this task burns (openai-codex · claude · …) — null = no LLM (a command child). */
  readonly payer: string | null;
  readonly universe: string;
  readonly shape?: WorkShape;
  readonly budgetMinutes?: number;
  readonly interactive?: boolean;
  readonly artifact?: boolean;
  readonly argv?: readonly string[];
  /** Hosts this task must not go to (a map-reduce retry of a shard that failed there). */
  readonly avoidHosts?: readonly string[];
  /** Body kinds this caller allows (subset of the shape order) — absent = the shape order. */
  readonly bodies?: readonly BodyKind[];
  /** Size signals — the decompose verdict comes from FLEET-GOAL-AUTO-DECOMPOSE's one size model (src/worker/fleet-decompose.ts
   *  sizeGoal: size_class · reasons); the pool owns only the body signals (duration · RAM · workspace · human in the loop). */
  readonly size?: WorkSize;
  /** Set by the pool on a re-dispatch: resume from here, not from scratch. */
  readonly resume?: Checkpoint;
}

export interface TaskResult {
  readonly ok: boolean;
  readonly output: string;
  /** Retained workspace on the execution host. */
  readonly workspace?: string;
}

/** The ONE notification shape for every body — an aggregate ref line (never the raw transcript). */
export interface PoolNotification {
  readonly taskId: string;
  readonly origin: string;
  readonly ok: boolean;
  readonly body: BodyKind | 'none';
  readonly ranOn: string;
  readonly workspace?: string;
  /** Where the full output lives (the result store) — null when nothing ran (cancelled before start · unserved). */
  readonly ref: string | null;
  readonly summary: string;
  readonly attempts: number;
  readonly resumedFrom: string | null;
  readonly at: number;
}

/** The context an attempt runs with — heartbeat renews the lease, checkpoint saves a graph node boundary (and renews). */
export interface AttemptContext {
  readonly signal: AbortSignal;
  readonly attempt: number;
  heartbeat(): void;
  checkpoint(step: string, state: unknown): void;
}

/** A remote attempt that failed because its HOST went away (not the task) — re-dispatched. */
export class BodyLostError extends Error {
  constructor(readonly host: string, why = 'offline') { super(`host ${host} ${why}`); this.name = 'BodyLostError'; }
}

export interface PoolEvent {
  readonly kind: 'placed' | 'skip' | 'wait' | 'refused' | 'start-failed' | 'benched' | 'memory-evict';
  readonly memory?: MemoryAdmission;
  readonly taskId: string;
  readonly bodyId?: string;
  readonly reason: string;
}

export class CliStartError extends Error {}

export interface FleetPoolPorts {
  readonly event?: (event: PoolEvent) => void;
  /** The world's bodies now (re-read on every placement and tick). */
  readonly bodies: () => readonly BodyFact[];
  /** The account gate of a payer now. */
  readonly account: (payer: string) => AccountGate;
  /** Run one attempt on one body — the same signature for every body kind. */
  readonly run: (env: PoolEnvelope, body: BodyFact, ctx: AttemptContext) => Promise<TaskResult>;
  /** Write a result / checkpoint to the shared store immediately — returns its ref. */
  readonly store: (key: string, content: string) => string;
  readonly now: () => number;
}

// ---------- pure placement ----------

export interface WorkSize {
  /** sizeGoal's size_class (graphs/policies/fleet-decompose.yaml size.big_at) — the caller passes it; the pool never re-measures. */
  readonly sizeClass?: 'small' | 'big';
  /** sizeGoal's reasons (e.g. «radius_files 52 ≥ 40») — named in a decompose refusal. */
  readonly sizeReasons?: readonly string[];
  readonly expectedMinutes?: number;
  readonly expectedRamMb?: number;
  /** Needs a persistent workspace across hours (a multi-hour refactor). */
  readonly needsWorkspace?: boolean;
  /** A person answers along the way. */
  readonly humanInLoop?: boolean;
  /** The decompose graph ended in terminal 'indivisible' (lane decompose:indivisible) — big but no valid split: never a capsule. */
  readonly indivisible?: boolean;
}

export type SizeDecision =
  | { readonly verdict: 'run'; readonly shape: WorkShape; readonly reason: string }
  | { readonly verdict: 'decompose'; readonly reason: string };

/** Pure: the scheduler's size decision (thresholds in fleet-pool.yaml `size:` ⊕ the decompose verdict the caller measured).
 *  human in the loop → interactive (hand tab) · big AND stateful (workspace / long) → stateful (hand tab · Pod) · big otherwise →
 *  decompose first · long or workspace → stateful · RAM-heavy → heavy (Pod) · else the envelope's own shape. */
export function sizeDecision(env: PoolEnvelope, policy: FleetPoolPolicy): SizeDecision {
  const z = env.size ?? {};
  const long = (z.expectedMinutes ?? 0) >= policy.statefulMinutes;
  const stateful = z.needsWorkspace === true || long || z.indivisible === true;
  if (z.humanInLoop || env.interactive) return { verdict: 'run', shape: 'interactive', reason: 'a person answers along the way' };
  if (z.sizeClass === 'big' && !stateful) return { verdict: 'decompose', reason: `decompose first — big (${(z.sizeReasons ?? []).join(' · ') || 'size_class big'})` };
  if (stateful) return { verdict: 'run', shape: 'stateful', reason: z.indivisible ? 'big but indivisible — no capsule' : z.needsWorkspace ? 'needs a persistent workspace' : `expected ${z.expectedMinutes} min ≥ ${policy.statefulMinutes}` };
  if ((z.expectedRamMb ?? 0) >= policy.heavyRamMb) return { verdict: 'run', shape: 'heavy', reason: `expected ${z.expectedRamMb} MiB ≥ ${policy.heavyRamMb}` };
  return { verdict: 'run', shape: shapeFromEnvelope(env, policy), reason: 'by envelope' };
}

function shapeFromEnvelope(env: PoolEnvelope, policy: FleetPoolPolicy): WorkShape {
  if (env.shape) return env.shape;
  if (env.interactive) return 'interactive';
  if (env.argv || env.artifact) return 'artifact';
  if ((env.budgetMinutes ?? 0) >= policy.heavyBudgetMinutes) return 'heavy';
  return 'light';
}

export function shapeOf(env: PoolEnvelope, policy: FleetPoolPolicy): WorkShape {
  if (env.shape) return env.shape;
  const d = sizeDecision(env, policy);
  return d.verdict === 'run' ? d.shape : shapeFromEnvelope(env, policy);
}

export interface HostLoad { readonly ramMb: number; readonly cpu: number; readonly byBody: Readonly<Record<string, number>> }

/** Pure: RAM the pool may use on a host (min(total − reserve, free)) — null when the facts are absent. */
export function hostUsableRam(f: BodyFact, policy: FleetPoolPolicy, heldMb = 0, baselineFreeMb?: number): number | null {
  if (f.ramTotalMb === undefined && f.ramFreeMb === undefined) return null;
  const total = f.ramTotalMb ?? Infinity;
  const free = accountedFreeMemory(f.ramFreeMb, heldMb, baselineFreeMb) ?? Infinity;
  return Math.max(0, Math.min(total - policy.osReserveMb, free));
}

/** Pure: free room of one body for one more task of its kind — RAM slots left (Infinity when unbounded), 0 = full. */
export function bodyRoom(f: BodyFact, load: HostLoad, policy: FleetPoolPolicy, baselineFreeMb?: number): number {
  if (f.kind !== 'hetero-cli' && f.freeSlots !== undefined) return Math.max(0, f.freeSlots);
  const cost = policy.bodies[f.kind];
  const usable = hostUsableRam(f, policy, load.ramMb, baselineFreeMb);
  const ramLeft = usable === null ? Infinity : Math.floor((usable - load.ramMb) / cost.rssMb);
  const cores = f.cpus === undefined ? Infinity : Math.max(0, f.cpus - Math.max(0, f.load1 ?? 0));
  const cpuLeft = Math.floor((cores - load.cpu) / cost.cpu + 1e-9);
  return Math.max(0, Math.min(ramLeft, cpuLeft));
}

export type Placement =
  | { readonly kind: 'run'; readonly body: BodyFact }
  | { readonly kind: 'wait'; readonly reason: string };

/** Pure: where one task runs now. Shape order → the first kind with a body that has room, serves the task's universe, is online,
 *  not going away and not avoided; among those most room first, then id. CLI candidates also use the shared work fit and their payer's live gate. */
let bodyPolicy: ReturnType<typeof loadBodyHandlerPolicy> | undefined;

function accountWait(payer: string | null, live: number, gate: AccountGate): string | undefined {
  const allowed = gate.factor <= 0 ? 0 : gate.concurrency === null ? Infinity : Math.floor(gate.concurrency * gate.factor);
  return live >= allowed ? `account ${payer} paced (${live}/${allowed} live · factor ${gate.factor})` : undefined;
}

/** Pure: active new-work hold reason for a body, or undefined when placement is allowed. */
export function newWorkHoldReason(hold: BodyFact['newWorkHold']): string | undefined {
  if (!hold) return undefined;
  if (typeof hold === 'string') {
    const trimmed = hold.trim();
    return trimmed || undefined;
  }
  return 'host new-work hold';
}

export function placeTask(input: {
  readonly now?: number;
  readonly memoryEvent?: (body: BodyFact, evidence: MemoryAdmission) => void;
  readonly memoryBaseline?: ReadonlyMap<string, number>;
  readonly env: PoolEnvelope;
  readonly bodies: readonly BodyFact[];
  readonly loads: ReadonlyMap<string, HostLoad>;
  readonly avoid: ReadonlySet<string>;
  readonly avoidBodies?: ReadonlySet<string>;
  readonly payerLive: number;
  readonly gate: AccountGate | null;
  readonly account?: (payer: string) => { readonly gate: AccountGate; readonly live: number };
  readonly cliHold?: (body: BodyFact) => string | undefined;
  readonly newWorkHold?: (body: BodyFact) => string | boolean | undefined;
  readonly skip?: (body: BodyFact, reason: string) => void;
  readonly policy: FleetPoolPolicy;
}): Placement {
  const { env, policy } = input;
  const hostHold = (body: BodyFact): string | undefined =>
    newWorkHoldReason(input.newWorkHold?.(body)) ?? newWorkHoldReason(body.newWorkHold);
  const pinnedWait = input.gate && accountWait(env.payer, input.payerLive, input.gate);
  const order = shapeOrder(env, policy);
  const empty: HostLoad = { ramMb: 0, cpu: 0, byBody: {} };
  let sawUniverse = false;
  let waitReason: string | undefined;
  const accounts = new Map<string, { gate: AccountGate; live: number }>();
  const account = (payer: string) => {
    let a = accounts.get(payer);
    if (!a) {
      a = input.account?.(payer) ?? {
        gate: (payer === env.payer ? input.gate : null) ?? { concurrency: policy.accountConcurrency[payer] ?? null, factor: 1 },
        live: payer === env.payer ? input.payerLive : 0,
      };
      accounts.set(payer, a);
    }
    return a;
  };
  for (const kind of order) {
    if (kind === 'hetero-cli') {
      const candidates: { body: BodyFact; room: number; cli: HeteroCli; pace: number }[] = [];
      for (const body of input.bodies) {
        if (body.kind !== kind) continue;
        const room = bodyRoom(body, input.loads.get(body.host) ?? empty, policy, input.memoryBaseline?.get(body.host));
        const memory = env.isolationLevel !== undefined ? subagentMemory(body, env, input.loads.get(body.host)?.ramMb ?? 0, policy, input.now ?? Date.now(), input.memoryBaseline?.get(body.host)) : undefined;
        const hold = hostHold(body);
        const reason = body.universe !== env.universe ? 'different universe'
          : capsulePlacementRefusal(env.capsule, body.capsule) ?? body.cliProbe?.reason ?? input.cliHold?.(body)
          ?? (!body.online ? 'offline' : body.goingAway ? 'host going away'
          : hold ? hold
          : input.avoid.has(body.host) || env.avoidHosts?.includes(body.host) ? 'host avoided'
          : !body.cli || !body.payer ? 'missing CLI or payer'
          : env.payer && env.payer !== body.payer ? `requires payer ${env.payer}`
          : accountWait(body.payer, account(body.payer).live, account(body.payer).gate)
          ?? (memory && !memory.admitted ? 'subagent memory headroom' : room <= 0 ? 'no host room' : undefined));
        if (reason) {
          if (reason === 'subagent memory headroom') input.memoryEvent?.(body, memory!);
          input.skip?.(body, reason);
          if (body.universe === env.universe && (!env.payer || body.payer === env.payer)
              && (!waitReason || reason.startsWith('account'))) waitReason = reason;
          continue;
        }
        candidates.push({ body, room, cli: body.cli!, pace: account(body.payer!).gate.factor });
      }
      if (!candidates.length) continue;
      const weights = mixBodyFallback({});
      const fitPolicy = bodyPolicy ??= loadBodyHandlerPolicy();
      const ranked = candidates.map((candidate) => ({
        ...candidate,
        fit: bodyFitScore(fitPolicy, env.workKind ?? '', candidate.cli, candidate.pace),
        weight: (weights?.[candidate.cli] ?? 0) * candidate.pace,
      })).sort((a, b) => (b.fit - a.fit) || (b.weight - a.weight)
        || (HETERO_CLIS.indexOf(a.cli) - HETERO_CLIS.indexOf(b.cli))
        || (b.room - a.room) || a.body.id.localeCompare(b.body.id));
      return { kind: 'run', body: ranked[0]!.body };
    }
    if (pinnedWait) {
      for (const body of input.bodies) if (body.kind === kind) input.skip?.(body, pinnedWait);
      continue;
    }
    const cands = input.bodies.flatMap((b) => {
      if (b.kind !== kind) return [];
      const room = bodyRoom(b, input.loads.get(b.host) ?? empty, policy, input.memoryBaseline?.get(b.host));
      const memory = b.kind === 'in-process' || env.isolationLevel !== undefined ? subagentMemory(b, env, input.loads.get(b.host)?.ramMb ?? 0, policy, input.now ?? Date.now(), input.memoryBaseline?.get(b.host)) : undefined;
      const hold = hostHold(b);
      const acct = b.payer ? account(b.payer) : null;
      const payerReason = b.payer && env.payer && env.payer !== b.payer ? `requires payer ${env.payer}`
        : b.payer && acct ? accountWait(b.payer, acct.live, acct.gate) : undefined;
      const unavailable = !b.online ? 'offline' : b.goingAway ? 'host going away'
        : hold ? hold
        : b.universe !== env.universe ? 'different universe' : undefined;
      if (!unavailable) sawUniverse = true;
      const reason = unavailable ?? capsulePlacementRefusal(env.capsule, b.capsule) ?? (b.kind === 'in-process' ? input.cliHold?.(b) : undefined)
        ?? (input.avoid.has(b.host) || env.avoidHosts?.includes(b.host) || input.avoidBodies?.has(b.id) ? 'host avoided'
        : payerReason ?? (memory && !memory.admitted ? 'subagent memory headroom' : room <= 0 ? 'no host room' : undefined));
      if (reason) {
        if (reason === 'subagent memory headroom') {
          waitReason = reason;
          input.memoryEvent?.(b, memory!);
        } else if (payerReason && (!waitReason || payerReason.startsWith('account'))) {
          waitReason = payerReason;
        }
        input.skip?.(b, reason);
        return [];
      }
      const pace = acct ? acct.gate.factor : 1;
      return [{ b, room, pace }];
    }).sort((x, y) => (y.pace - x.pace) || (y.room - x.room) || x.b.id.localeCompare(y.b.id));
    if (cands[0]) return { kind: 'run', body: cands[0].b };
  }
  if (pinnedWait || waitReason) return { kind: 'wait', reason: pinnedWait || waitReason! };
  if (!sawUniverse) return { kind: 'wait', reason: `no ${order.join('/')} body serves universe ${env.universe}` };
  return { kind: 'wait', reason: `no ${order.join('/')} body has room` };
}

export function shapeOrder(env: PoolEnvelope, policy: FleetPoolPolicy): readonly BodyKind[] {
  const order = policy.shapes[shapeOf(env, policy)];
  return env.bodies ? order.filter((k) => env.bodies!.includes(k)).concat(env.bodies.filter((k) => !order.includes(k))) : order;
}

// ---------- the scheduler ----------

interface Attempt {
  readonly id: number;
  readonly row: Row;
  readonly body: BodyFact;
  readonly ac: AbortController;
  readonly startedAt: number;
  leaseUntil: number;
  preemptAt: number | null;
  memoryEvict?: boolean;
  reservedRssMb?: number;
  readonly baselineFreeMb?: number;
}

interface Row {
  env: PoolEnvelope;
  readonly origins: Set<string>;
  readonly notified: Set<string>;
  readonly lostOn: Set<string>;
  readonly avoidBodies: Set<string>;
  attempts: number;
  losses: number;
  checkpoint: Checkpoint | null;
  live: Attempt | null;
  delivered: { result: TaskResult; ranOn: string; body: BodyKind | 'none'; ref: string | null } | null;
  queuedAt: number;
}

export interface FleetPoolSnapshot {
  readonly captain: string;
  readonly origins: readonly string[];
  readonly live: number;
  readonly queued: number;
  readonly peakLive: number;
  readonly liveByBody: Readonly<Record<string, number>>;
  readonly liveByKind: Readonly<Record<string, number>>;
  readonly leases: readonly { readonly taskId: string; readonly body: string; readonly host: string; readonly until: number }[];
  readonly launched: number;
  readonly delivered: number;
  readonly failed: number;
  readonly notifications: number;
  readonly notificationsPerTask: Readonly<Record<string, number>>;
  readonly redispatched: number;
  readonly reclaimed: number;
  readonly preempted: number;
  readonly duplicatesDropped: number;
  readonly cancelled: number;
  readonly resumedFromCheckpoint: number;
  readonly parentTokens: Readonly<Record<string, number>>;
  readonly ranOn: Readonly<Record<string, { readonly body: string; readonly host: string; readonly attempts: number }>>;
}

export type LaunchAnswer =
  | { readonly accepted: true; readonly taskId: string; readonly placement: Placement }
  | { readonly accepted: false; readonly taskId: string; readonly reason: string };

export interface FleetPool {
  readonly captain: string;
  launch(env: PoolEnvelope, origin?: string): LaunchAnswer;
  /** A result that arrived out of band (a transport that delivers twice · a result envelope read after the attempt was given up).
   *  First result per task wins; later ones are dropped and counted. */
  acceptResult(taskId: string, ranOn: string, result: TaskResult): boolean;
  /** Re-read the world: lease expiry · going away · bodies left · timeouts · unserved waits — then place what fits. */
  tick(): void;
  /** Stop every task of `origin` (all when absent): one «cancelled» notification each, leases released. */
  cancel(reason: string, origin?: string): void;
  /** Take another pool's tasks, leases, subscribers and deliverers under this captain (the other forwards to this one). */
  merge(other: FleetPool): void;
  /** Split the tasks only `origin` subscribes to into a new pool (same world ports) with their leases. */
  split(origin: string, deliver: (n: PoolNotification) => void): FleetPool;
  snapshot(): FleetPoolSnapshot;
  idle(): Promise<void>;
}

/** Attempt ids are unique across pools so a merged / split pool routes a late settle to its current owner. */
let attemptSeq = 0;
const attemptOwner = new Map<number, PoolImpl>();

class PoolImpl implements FleetPool {
  readonly rows = new Map<string, Row>();
  queue: string[] = [];
  readonly attempts = new Map<number, Attempt>();
  private peers = new Set<PoolImpl>([this]);
  readonly delivers = new Map<string, (n: PoolNotification) => void>();
  readonly parentTokens = new Map<string, number>();
  readonly notesPerTask = new Map<string, number>();
  forward: PoolImpl | null = null;
  cancelledAll: string | null = null;
  peakLive = 0; launched = 0; delivered = 0; failed = 0; notifications = 0; redispatched = 0; reclaimed = 0; preempted = 0;
  duplicatesDropped = 0; cancelled = 0; resumed = 0;
  private readonly cliFailures = new Map<string, { count: number; at: number; until: number; reason: string }>();
  private idleWaiters: (() => void)[] = [];

  constructor(readonly captain: string, readonly policy: FleetPoolPolicy, readonly ports: FleetPoolPorts) {}

  private head(): PoolImpl { let p: PoolImpl = this; while (p.forward) p = p.forward; return p; }

  launch(env: PoolEnvelope, origin = this.captain): LaunchAnswer {
    const h = this.head();
    if (h !== this) return h.launch(env, origin);
    const refuse = (reason: string): LaunchAnswer => {
      this.ports.event?.({ kind: 'refused', taskId: env.taskId, reason });
      return { accepted: false, taskId: env.taskId, reason };
    };
    if (this.cancelledAll !== null) return refuse(`cancelled: ${this.cancelledAll}`);
    // the size decision: too big for one body → the caller hands it to the decomposer (FLEET-GOAL-AUTO-DECOMPOSE), then fans out
    const size = env.shape ? null : sizeDecision(env, this.policy);
    if (size && size.verdict === 'decompose') return refuse(size.reason);
    const known = this.rows.get(env.taskId);
    if (known) {
      if (known.origins.has(origin)) return refuse(`task ${env.taskId} already launched`);
      if (known.env.prompt !== env.prompt) return refuse(`task ${env.taskId} is held by other work`);
      // idempotent task id from another origin (a merged pool · two sessions asking the same thing) — one run, one note each
      known.origins.add(origin);
      if (known.delivered) this.notify(known, origin);
      return { accepted: true, taskId: env.taskId, placement: { kind: 'wait', reason: 'joined the running task of the same id' } };
    }
    const row: Row = { env, origins: new Set([origin]), notified: new Set(), lostOn: new Set(), avoidBodies: new Set(), attempts: 0, losses: 0, checkpoint: null, live: null, delivered: null, queuedAt: this.ports.now() };
    this.rows.set(env.taskId, row);
    this.launched++;
    const p = this.placementFor(row);
    if (p.kind === 'run') this.start(row, p.body); else this.queue.push(env.taskId);
    this.pump();
    return { accepted: true, taskId: env.taskId, placement: p };
  }

  private loads(bodies = this.ports.bodies()): Map<string, HostLoad> {
    const out = new Map<string, { ramMb: number; cpu: number; byBody: Record<string, number> }>();
    for (const peer of this.peers) for (const a of peer.attempts.values()) {
      const l = out.get(a.body.host) ?? { ramMb: 0, cpu: 0, byBody: {} };
      if (a.body.kind === 'in-process' || a.row.env.isolationLevel !== undefined || a.body.kind === 'hetero-cli' || a.body.freeSlots === undefined) {
        const fact = bodies.find(b => b.id === a.body.id) ?? a.body;
        const rss = a.body.kind === 'in-process' || a.row.env.isolationLevel !== undefined ? subagentMemory(fact, a.row.env, 0, this.policy, this.ports.now()).reservedRssMb : this.policy.bodies[a.body.kind].rssMb;
        // A sample expiring must not release memory still held by a running attempt.
        a.reservedRssMb = Math.max(a.reservedRssMb ?? 0, rss);
        l.ramMb += a.reservedRssMb;
        l.cpu += this.policy.bodies[a.body.kind].cpu;
      }
      l.byBody[a.body.id] = (l.byBody[a.body.id] ?? 0) + 1;
      out.set(a.body.host, l);
    }
    return out;
  }

  private payerLive(payer: string | null): number {
    if (payer === null) return 0;
    let n = 0;
    for (const a of this.attempts.values()) if ((a.body.payer ?? a.row.env.payer) === payer) n++;
    return n;
  }

  private placementFor(row: Row, bodies = this.ports.bodies()): Placement {
    const avoid: ReadonlySet<string> = row.lostOn;
    const gate = row.env.payer === null ? null : this.ports.account(row.env.payer);
    const taskId = row.env.taskId;
    const placement = {
      env: row.env, bodies, loads: this.loads(bodies), avoid, avoidBodies: row.avoidBodies,
      now: this.ports.now(),
      memoryBaseline: new Map([...this.peers].flatMap(p => [...p.attempts.values()]).filter(a => a.baselineFreeMb !== undefined).map(a => [a.body.host, a.baselineFreeMb!])),
      memoryEvent: (body: BodyFact, memory: MemoryAdmission) => {
        if (!memory.admitted) this.ports.event?.({ kind: 'refused', taskId, bodyId: body.id, reason: 'subagent memory headroom', memory });
      }, payerLive: this.payerLive(row.env.payer), gate, policy: this.policy,
      account: (payer: string) => ({ gate: this.ports.account(payer), live: this.payerLive(payer) }),
      cliHold: (body: BodyFact) => {
        const failure = this.cliFailures.get(body.id);
        if (!failure) return undefined;
        if (failure.until > this.ports.now()) return `benched: ${failure.reason}`;
        if (body.kind === 'hetero-cli' && (body.cliProbe?.at ?? -Infinity) <= failure.at) return `awaiting a green probe: ${failure.reason}`;
        return undefined;
      },
      skip: (body: BodyFact, reason: string) => this.ports.event?.({ kind: 'skip', taskId, bodyId: body.id, reason }),
    };
    let p = placeTask(placement);
    // a host that lost this task is usable again only after the task waited one tick and no other body has room (a host that
    // just dropped a child is never the first place its retry goes)
    if (p.kind === 'wait' && avoid.size > 0 && !p.reason.startsWith('account') && this.ports.now() - row.queuedAt >= this.policy.tickS * 1000)
      p = placeTask({ ...placement, avoid: new Set() });
    // liveness: a pool with nothing running always admits one task on an online in-process body (a loaded host never deadlocks)
    if (p.kind === 'wait' && this.attempts.size === 0 && !p.reason.startsWith('account')) {
      const order = shapeOrder(row.env, this.policy);
      const retryAllowed = this.ports.now() - row.queuedAt >= this.policy.tickS * 1000;
      const b = order.includes('in-process') ? bodies.find((x) =>
        x.kind === 'in-process' && x.online && !x.goingAway && !newWorkHoldReason(x.newWorkHold) && x.universe === row.env.universe
        && !capsulePlacementRefusal(row.env.capsule, x.capsule)
        && !placement.cliHold(x) && (!x.payer || !accountWait(x.payer, this.payerLive(x.payer), this.ports.account(x.payer)))
        && subagentMemory(x, row.env, placement.loads.get(x.host)?.ramMb ?? 0, this.policy, this.ports.now(), placement.memoryBaseline.get(x.host)).admitted
        && !row.env.avoidHosts?.includes(x.host) && (retryAllowed || (!avoid.has(x.host) && !row.avoidBodies.has(x.id)))) : undefined;
      if (b) p = { kind: 'run', body: b };
    }
    if (p.kind === 'wait') this.ports.event?.({ kind: 'wait', taskId, reason: p.reason });
    return p;
  }

  private start(row: Row, body: BodyFact): void {
    const id = ++attemptSeq;
    const now = this.ports.now();
    const ac = new AbortController();
    const baselineFreeMb = [...this.peers].flatMap(p => [...p.attempts.values()]).find(a => a.body.host === body.host && a.baselineFreeMb !== undefined)?.baselineFreeMb ?? body.ramFreeMb;
    const memory = body.kind === 'in-process' || row.env.isolationLevel !== undefined ? subagentMemory(body, row.env, this.loads().get(body.host)?.ramMb ?? 0, this.policy, now, baselineFreeMb) : undefined;
    const a: Attempt = { id, row, body, ac, startedAt: now, leaseUntil: now + this.policy.leaseTtlS * 1000, preemptAt: null, reservedRssMb: memory?.reservedRssMb, baselineFreeMb };
    row.live = a;
    row.attempts++;
    if (row.checkpoint) { row.env = { ...row.env, resume: row.checkpoint }; this.resumed++; }
    this.attempts.set(id, a);
    attemptOwner.set(id, this);
    if (this.attempts.size > this.peakLive) this.peakLive = this.attempts.size;
    const ctx: AttemptContext = {
      signal: ac.signal,
      attempt: row.attempts,
      heartbeat: () => { attemptOwner.get(id)?.beat(id); },
      checkpoint: (step, state) => { attemptOwner.get(id)?.saveCheckpoint(id, step, state); },
    };
    this.ports.event?.({ kind: 'placed', taskId: row.env.taskId, bodyId: body.id,
      ...(memory ? { memory } : {}),
      reason: body.kind === 'hetero-cli' ? `work fit and fallback pace; host room; payer ${body.payer}` : 'shape order and host room' });
    let p: Promise<TaskResult>;
    try { p = this.ports.run(row.env, body, ctx); } catch (e) { p = Promise.reject(e); }
    p.then(
      (r) => { attemptOwner.get(id)?.settleAttempt(id, r, null); },
      (e) => { attemptOwner.get(id)?.settleAttempt(id, null, e); },
    );
  }

  beat(id: number): void {
    const a = this.attempts.get(id);
    if (!a) return;
    if (a.memoryEvict) return;
    if (this.ports.now() > a.leaseUntil) { this.lose(a, 'lease-expired'); this.pump(); return; }
    a.leaseUntil = this.ports.now() + this.policy.leaseTtlS * 1000;
  }

  saveCheckpoint(id: number, step: string, state: unknown): void {
    const a = this.attempts.get(id);
    if (!a || a.row.live !== a || a.memoryEvict) return;
    if (this.ports.now() > a.leaseUntil) { this.lose(a, 'lease-expired'); this.pump(); return; }
    const index = (a.row.checkpoint?.index ?? 0) + 1;
    const ref = this.ports.store(`${a.row.env.taskId}/checkpoint/${index}`, JSON.stringify({ step, state }));
    a.row.checkpoint = { step, index, ref };
    this.beat(id);
  }

  /** End the attempt's lease (exactly once). */
  private endAttempt(a: Attempt): void {
    if (!this.attempts.delete(a.id)) return;
    // attemptOwner keeps the id: a late answer from this attempt is routed here and counted as a duplicate
    if (a.row.live === a) a.row.live = null;
  }

  settleAttempt(id: number, result: TaskResult | null, err: unknown): void {
    if (this.forward) { this.head().settleAttempt(id, result, err); return; }
    const a = this.attempts.get(id);
    if (!a) { attemptOwner.delete(id); this.duplicatesDropped++; this.pump(); return; }   // a lost / reclaimed / cancelled attempt answering late
    attemptOwner.delete(id);
    if (this.ports.now() > a.leaseUntil) { this.lose(a, 'lease-expired'); this.duplicatesDropped++; this.pump(); return; }
    const row = a.row;
    if (a.memoryEvict || (result === null && (err instanceof BodyLostError || a.preemptAt !== null))) { this.lose(a, err instanceof BodyLostError ? 'offline' : 'preempted'); this.pump(); return; }
    this.endAttempt(a);
    if ((a.body.kind === 'hetero-cli' || a.body.kind === 'in-process') && err instanceof CliStartError) {
      const at = this.ports.now();
      const previous = this.cliFailures.get(a.body.id);
      const count = (previous && previous.until === 0 ? previous.count : 0) + 1;
      const benched = count >= this.policy.cliStartFailures;
      const until = benched ? at + this.policy.cliCoolOffS * 1000 : previous && previous.until > at ? previous.until : 0;
      this.cliFailures.set(a.body.id, { count, at, until, reason: err.message });
      if (a.body.kind === 'in-process') row.avoidBodies.add(a.body.id);
      this.ports.event?.({ kind: 'start-failed', taskId: row.env.taskId, bodyId: a.body.id, reason: err.message });
      if (benched) this.ports.event?.({ kind: 'benched', taskId: row.env.taskId, bodyId: a.body.id, reason: `${err.message}; cool-off ${this.policy.cliCoolOffS}s` });
      row.losses++;
      if (row.losses <= this.policy.maxRedispatch) {
        row.queuedAt = at;
        this.redispatched++;
        this.queue.push(row.env.taskId);
        this.pump();
        return;
      }
    } else if ((a.body.kind === 'hetero-cli' || a.body.kind === 'in-process') && result !== null) {
      const failure = this.cliFailures.get(a.body.id);
      if (!failure || failure.at < a.startedAt) this.cliFailures.delete(a.body.id);
    }
    const r: TaskResult = result ?? { ok: false, output: `task crashed on ${a.body.id}: ${err instanceof Error ? err.message : String(err)}` };
    this.finish(row, r, a.body.host, a.body.kind);
    this.pump();
  }

  /** An attempt lost with its body: stop it, count the work lost, re-dispatch from the checkpoint (or fail once past the limit). */
  private lose(a: Attempt, why: 'offline' | 'lease-expired' | 'preempted' | 'left'): void {
    const row = a.row;
    a.ac.abort(why);
    this.endAttempt(a);
    if (row.delivered) return;
    if (why === 'lease-expired') this.reclaimed++;
    if (why === 'preempted') this.preempted++;
    row.lostOn.add(a.body.host);
    row.losses++;
    if (row.losses > this.policy.maxRedispatch) {
      this.finish(row, { ok: false, output: `lost ${row.losses} times (last: ${a.body.host} ${why}) — re-dispatch spent (${this.policy.maxRedispatch})` }, a.body.host, a.body.kind);
      return;
    }
    if (row.attempts > 0) row.attempts--;
    this.redispatched++;
    row.queuedAt = this.ports.now();
    this.queue.unshift(row.env.taskId);
  }

  private finish(row: Row, r: TaskResult, ranOn: string, body: BodyKind | 'none'): void {
    if (row.delivered) { this.duplicatesDropped++; return; }
    const ref = body === 'none' ? null : this.ports.store(`${row.env.taskId}/result`, r.output);
    row.delivered = { result: r, ranOn, body, ref };
    if (r.ok) this.delivered++; else this.failed++;
    const qi = this.queue.indexOf(row.env.taskId);
    if (qi >= 0) this.queue.splice(qi, 1);
    for (const o of row.origins) this.notify(row, o);
  }

  private notify(row: Row, origin: string, only?: { result: TaskResult; ranOn: string; body: BodyKind | 'none'; ref: string | null }): void {
    if (row.notified.has(origin)) return;
    const d = only ?? row.delivered;
    if (!d) return;
    row.notified.add(origin);
    const used = this.parentTokens.get(origin) ?? 0;
    const base: PoolNotification = {
      taskId: row.env.taskId, origin, ok: d.result.ok, body: d.body, ranOn: d.ranOn, ref: d.ref, summary: '',
      ...(d.result.workspace === undefined ? {} : { workspace: d.result.workspace }),
      attempts: row.attempts, resumedFrom: row.env.resume ? row.env.resume.step : null, at: this.ports.now(),
    };
    const cost = (n: PoolNotification): number => Math.ceil(JSON.stringify(n).length / this.policy.charsPerToken);
    const firstLine = (d.result.output.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, this.policy.summaryChars);
    let n: PoolNotification = { ...base, summary: firstLine };
    // the parent's context: past its budget the summary drops — the ref line stays (the parent reads the store on demand)
    if (used + cost(n) > this.policy.parentBudgetTokens) n = base;
    this.parentTokens.set(origin, used + cost(n));
    this.notifications++;
    this.notesPerTask.set(row.env.taskId, (this.notesPerTask.get(row.env.taskId) ?? 0) + 1);
    const deliver = this.delivers.get(origin) ?? this.delivers.get(this.captain);
    deliver?.(n);
  }

  acceptResult(taskId: string, ranOn: string, result: TaskResult): boolean {
    const h = this.head();
    if (h !== this) return h.acceptResult(taskId, ranOn, result);
    const row = this.rows.get(taskId);
    if (!row) return false;
    if (row.delivered) { this.duplicatesDropped++; return false; }
    const body = row.live?.body.kind ?? 'child-harness';
    if (row.live) { row.live.ac.abort('result arrived out of band'); if (!row.live.memoryEvict) this.endAttempt(row.live); }
    this.finish(row, result, ranOn, body);
    this.pump();
    return true;
  }

  tick(): void {
    const h = this.head();
    if (h !== this) { h.tick(); return; }
    const now = this.ports.now();
    const bodies = this.ports.bodies();
    const byId = new Map(bodies.map((b) => [b.id, b]));
    for (const a of [...this.attempts.values()]) {
      const fact = byId.get(a.body.id);
      const shape = shapeOf(a.row.env, this.policy);
      // Eviction only requests cancellation: keep accounting for the execution
      // until its promise settles, even after its lease or body disappears.
      if (a.memoryEvict) {
        const limitMin = atLeast(this.policy.timeoutMin[shape], 'body_wall_min');
        if (!a.row.delivered && now - a.startedAt > limitMin * 60_000)
          this.finish(a.row, { ok: false, output: `timeout after ${limitMin} min on ${a.body.host}` }, a.body.host, a.body.kind);
        continue;
      }
      if (!fact || !fact.online) { this.lose(a, fact ? 'offline' : 'left'); continue; }
      if (fact.goingAway && a.preemptAt === null) { a.preemptAt = now; a.ac.abort('preempt'); continue; }
      if (a.preemptAt !== null && now - a.preemptAt >= this.policy.preemptGraceS * 1000) { this.lose(a, 'preempted'); continue; }
      if (now > a.leaseUntil) { this.lose(a, 'lease-expired'); continue; }
      const limitMin = atLeast(this.policy.timeoutMin[shape], 'body_wall_min');
      if (now - a.startedAt > limitMin * 60_000) {
        a.ac.abort('timeout');
        this.endAttempt(a);
        this.finish(a.row, { ok: false, output: `timeout after ${limitMin} min on ${a.body.host}` }, a.body.host, a.body.kind);
      }
    }
    // Shed lowest isolation levels first, retaining reservations until aborted attempts settle.
    // An abort signal alone is not evidence that the memory was released.
    const loads = this.loads(bodies);
    const shedding = new Map<string, number>();
    const candidates = [...this.attempts.values()].filter(a => a.body.kind === 'in-process' || a.row.env.isolationLevel !== undefined)
      .sort((a, b) => MEMORY_LEVELS.indexOf(memoryLevel(a.row.env)) - MEMORY_LEVELS.indexOf(memoryLevel(b.row.env)) || a.id - b.id);
    for (const peer of this.peers) for (const a of peer.attempts.values()) if (a.memoryEvict) {
      const fact = byId.get(a.body.id) ?? a.body;
      shedding.set(fact.host, (shedding.get(fact.host) ?? 0) + a.reservedRssMb!);
    }
    for (const a of candidates) {
      if (a.memoryEvict) continue;
      const fact = byId.get(a.body.id) ?? a.body;
      const held = (loads.get(fact.host)?.ramMb ?? 0) - (shedding.get(fact.host) ?? 0);
      const memory = subagentMemory(fact, a.row.env, held, this.policy, now, a.baselineFreeMb);
      if (held <= memory.budgetMb) continue;
      a.memoryEvict = true;
      shedding.set(fact.host, (shedding.get(fact.host) ?? 0) + a.reservedRssMb!);
      this.ports.event?.({ kind: 'memory-evict', taskId: a.row.env.taskId, bodyId: fact.id, reason: 'RSS exceeds policy headroom; lowest isolation level first', memory });
      a.ac.abort('memory-pressure');
    }
    for (const id of [...this.queue]) {
      const row = this.rows.get(id)!;
      if (now - row.queuedAt > this.policy.unservedWaitMin * 60_000) {
        const why = this.placementFor(row, bodies);
        this.finish(row, { ok: false, output: `unserved for ${this.policy.unservedWaitMin} min — ${why.kind === 'wait' ? why.reason : 'no body'}` }, 'none', 'none');
      }
    }
    this.pump();
  }

  private pump(): void {
    if (this.forward) { this.head().pump(); return; }
    for (let i = 0; i < this.queue.length;) {
      const row = this.rows.get(this.queue[i]!);
      if (!row || row.delivered || row.live) { this.queue.splice(i, 1); continue; }
      const p = this.placementFor(row);
      if (p.kind === 'run') { this.queue.splice(i, 1); this.start(row, p.body); continue; }
      i++;
    }
    if (this.attempts.size === 0 && this.queue.length === 0) for (const w of this.idleWaiters.splice(0)) w();
  }

  cancel(reason: string, origin?: string): void {
    const h = this.head();
    if (h !== this) { h.cancel(reason, origin); return; }
    if (origin === undefined) this.cancelledAll = reason;
    for (const row of this.rows.values()) {
      if (row.delivered) continue;
      if (origin !== undefined && !row.origins.has(origin)) continue;
      if (origin !== undefined && row.origins.size > 1) {
        // another origin still wants it: this origin gets its one «cancelled» note, the task runs on for the others
        row.origins.delete(origin);
        this.cancelled++;
        this.notify(row, origin, { result: { ok: false, output: `cancelled: ${reason}` }, ranOn: 'none', body: 'none', ref: null });
        continue;
      }
      this.cancelled++;
      const live = row.live;
      if (live) { live.ac.abort('cancel'); if (!live.memoryEvict) this.endAttempt(live); }
      this.finish(row, { ok: false, output: `cancelled: ${reason}` }, live?.body.host ?? 'none', live ? live.body.kind : 'none');
    }
    this.pump();
  }

  merge(other: FleetPool): void {
    const o = other as PoolImpl;
    const h = this.head();
    if (o.head() === h) return;
    const src = o.head();
    const peers = new Set([...h.peers, ...src.peers]);
    for (const peer of peers) peer.peers = peers;
    let dups = 0;
    for (const [id, row] of src.rows) {
      const mine = h.rows.get(id);
      if (!mine) { h.rows.set(id, row); continue; }
      dups++;
      // the same task id in both pools: one task — its origins join; the other's attempt (if any) is stopped, its result a duplicate
      for (const og of row.origins) mine.origins.add(og);
      if (row.live) { row.live.ac.abort('merged duplicate'); src.attempts.delete(row.live.id); }
      if (mine.delivered) for (const og of row.origins) h.notify(mine, og);
    }
    for (const [aid, a] of src.attempts) { h.attempts.set(aid, a); attemptOwner.set(aid, h); }
    for (const id of src.queue) if (!h.queue.includes(id) && h.rows.get(id) && !h.rows.get(id)!.live && !h.rows.get(id)!.delivered) h.queue.push(id);
    for (const [id, failure] of src.cliFailures) {
      const existing = h.cliFailures.get(id);
      if (!existing || failure.at > existing.at) h.cliFailures.set(id, failure);
    }
    for (const [k, v] of src.delivers) if (!h.delivers.has(k)) h.delivers.set(k, v);
    for (const [k, v] of src.parentTokens) h.parentTokens.set(k, (h.parentTokens.get(k) ?? 0) + v);
    for (const [k, v] of src.notesPerTask) h.notesPerTask.set(k, (h.notesPerTask.get(k) ?? 0) + v);
    h.launched += src.launched - dups; h.delivered += src.delivered; h.failed += src.failed; h.notifications += src.notifications;
    src.rows.clear(); src.attempts.clear(); src.queue = [];
    src.forward = h;
    h.pump();
  }

  split(origin: string, deliver: (n: PoolNotification) => void): FleetPool {
    const h = this.head();
    const out = new PoolImpl(origin, h.policy, h.ports);
    out.peers = h.peers;
    h.peers.add(out);
    out.delivers.set(origin, deliver);
    for (const [id, failure] of h.cliFailures) out.cliFailures.set(id, failure);
    for (const [id, row] of [...h.rows]) {
      if (row.origins.size !== 1 || !row.origins.has(origin)) continue;
      h.rows.delete(id);
      out.rows.set(id, row);
      out.launched++;
      if (row.live) { h.attempts.delete(row.live.id); out.attempts.set(row.live.id, row.live); attemptOwner.set(row.live.id, out); }
      const qi = h.queue.indexOf(id);
      if (qi >= 0) { h.queue.splice(qi, 1); out.queue.push(id); }
    }
    h.delivers.set(origin, deliver);   // rows the captain keeps for this origin (shared with others) still reach it
    out.parentTokens.set(origin, h.parentTokens.get(origin) ?? 0);
    h.parentTokens.delete(origin);
    out.pump();
    return out;
  }

  snapshot(): FleetPoolSnapshot {
    const h = this.head();
    if (h !== this) return h.snapshot();
    const liveByBody: Record<string, number> = {};
    const liveByKind: Record<string, number> = {};
    for (const a of this.attempts.values()) {
      liveByBody[a.body.id] = (liveByBody[a.body.id] ?? 0) + 1;
      liveByKind[a.body.kind] = (liveByKind[a.body.kind] ?? 0) + 1;
    }
    const ranOn: Record<string, { body: string; host: string; attempts: number }> = {};
    const origins = new Set<string>(this.delivers.keys());
    for (const row of this.rows.values()) {
      for (const o of row.origins) origins.add(o);
      if (row.delivered) ranOn[row.env.taskId] = { body: row.delivered.body, host: row.delivered.ranOn, attempts: row.attempts };
    }
    return {
      captain: this.captain, origins: [...origins].sort(), live: this.attempts.size, queued: this.queue.length, peakLive: this.peakLive,
      liveByBody, liveByKind,
      leases: [...this.attempts.values()].map((a) => ({ taskId: a.row.env.taskId, body: a.body.id, host: a.body.host, until: a.leaseUntil })),
      launched: this.launched, delivered: this.delivered, failed: this.failed, notifications: this.notifications,
      notificationsPerTask: Object.fromEntries(this.notesPerTask), redispatched: this.redispatched, reclaimed: this.reclaimed,
      preempted: this.preempted, duplicatesDropped: this.duplicatesDropped, cancelled: this.cancelled, resumedFromCheckpoint: this.resumed,
      parentTokens: Object.fromEntries(this.parentTokens), ranOn,
    };
  }

  idle(): Promise<void> {
    const h = this.head();
    if (h !== this) return h.idle();
    return new Promise<void>((resolve) => { this.idleWaiters.push(resolve); this.pump(); });
  }
}

/** One pool. `captain` = the origin that owns it (a session id · an organ captain); `deliver` = that origin's notification sink. */
export function createFleetPool(opts: { captain: string; deliver: (n: PoolNotification) => void; ports: FleetPoolPorts; policy?: FleetPoolPolicy }): FleetPool {
  const p = new PoolImpl(opts.captain, opts.policy ?? loadFleetPoolPolicy(), opts.ports);
  p.delivers.set(opts.captain, opts.deliver);
  return p;
}

/** One line for status surfaces. */
export function formatFleetPoolLine(s: FleetPoolSnapshot): string {
  const kinds = Object.entries(s.liveByKind).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`).join(' · ') || 'none';
  return `fleet pool ${s.captain}: ${s.live} live (${kinds}) · queued ${s.queued} · peak ${s.peakLive} · delivered ${s.delivered} · failed ${s.failed} · redispatched ${s.redispatched} · reclaimed ${s.reclaimed} · preempted ${s.preempted} · duplicates dropped ${s.duplicatesDropped} · leases ${s.leases.length}`;
}

/** Admission primitive. The caller must supply an authenticated role and real
 * sanitization/work ports; admission alone does not attach a host to FleetPool. */
export class EnterprisePoolAdmission {
  private readonly admitted = new Set<string>();
  private readonly pending = new Set<string>();

  constructor(private readonly ports: {
    sanitize(host: string): Promise<void>;
    probe(host: string): Promise<boolean>;
  }) {}

  async register(role: string, host: string): Promise<void> {
    if (role !== 'admin') throw new Error('admin required');
    if (!host || this.pending.has(host) || this.admitted.has(host)) throw new Error('invalid or already registered host');
    this.pending.add(host);
    try {
      await this.ports.sanitize(host);
      if (!await this.ports.probe(host)) throw new Error('work probe failed');
      this.admitted.add(host);
    } finally {
      this.pending.delete(host);
    }
  }

  hosts(): readonly string[] { return [...this.admitted]; }
}
