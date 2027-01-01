// SUBAGENT-SCALE-OUT (0.4.5 P0 · 대표 12-04 01:09 «서브에이전트도 하니스 자식처럼 병렬 구조나 스케일아웃이 되어서 아웃풋을 늘릴 수 있나요?»).
//
// S: an eln session's background subagents run in-process (src/skills/tools/agent.ts) under one fixed ceiling of 11 live
//    agents per session, on the session's own host; past it a launch waits on the shared admission queue.
// C: the ceiling was a constant, not the host — a 64 GiB host and a loaded 4-core host both got 11 — and nothing could run a
//    subagent anywhere else, so a session's output stopped at 11 at a time however many worker hosts sat idle.
// Q: how does one session run more subagents at once without OOM, without a second delivery path, and without the parent
//    caring where a child ran?
// A: (1) the local ceiling is sized from host RAM/CPU by graphs/policies/subagent-scale-out.yaml (same formula family as the
//    fleet batch); (2) a launch past it — or a heavy one — is dispatched with the SAME envelope to a child harness on a worker
//    host or a Pod (a port: the body is the caller's); (3) the parent still receives exactly one notification per child, keyed
//    by task id (first result wins, later ones are dropped and counted); a host that goes offline re-dispatches the launch,
//    a crashed child is one failure notification and its lease is released.
// 세 얼굴: 관측 = snapshot() (local · remote · queued · peak · outputs/hour · leases · redispatched · duplicates dropped) ·
//          판단 근거 = the policy file ⊕ the host facts ⊕ the hosts the port offers ·
//          수복과 인계 = re-dispatch on offline · one failure notification on crash · the local queue when no host is left.
// UNIFIED-FLEET-POOL (대표 12-04 05:44 «서브에이전트의 10여 개 제약은 왜 있나요?»): no count binds here any more — the local ceiling is the
// fleet pool's in-process body against this host's RAM/CPU (floor 1 for liveness, no 11, no 24) and a remote host takes children
// while its own RAM/CPU has room (no session budget 40, no live 20, no per-host 6). Placement for every body: src/worker/fleet-pool.ts.
import { atLeast } from './work-limits.js';
import policyDoc from '../../graphs/policies/subagent-scale-out.yaml';
import { loadFleetPoolPolicy, type FleetPoolPolicy } from './fleet-pool.js';

// ---------- policy ----------

export type OverflowTarget = 'child-harness' | 'pod';

export interface SubagentScaleOutPolicy {
  readonly sessionFanoutCeiling: number;
  readonly overflow: {
    readonly targets: readonly OverflowTarget[];
    readonly heavyBudgetMinutes: number;
    readonly heavySubagentTypes: readonly string[];
    readonly maxRedispatch: number;
    readonly remoteTimeoutMin: number;
  };
  readonly maxDepth: number;
  readonly kpiWindowMin: number;
  readonly kpiLedgerMaxLines: number;
  readonly kpiStaleMin: number;
}

const FILE = 'graphs/policies/subagent-scale-out.yaml';
const TARGETS: readonly OverflowTarget[] = ['child-harness', 'pod'];

/** Pure: validate the parsed policy document. Every bad key is named — the scale-out never runs on a guess. */
export function parseSubagentScaleOutPolicy(raw: unknown): SubagentScaleOutPolicy {
  const errors: string[] = [];
  const doc = (raw ?? {}) as Record<string, unknown>;
  const sect = (k: string): Record<string, unknown> => {
    const v = doc[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    errors.push(`${k}: a mapping is required`);
    return {};
  };
  const overflow = sect('overflow');
  const nesting = sect('nesting');
  const kpi = sect('kpi');
  const heavy = (overflow.heavy && typeof overflow.heavy === 'object' ? overflow.heavy : {}) as Record<string, unknown>;
  const num = (path: string, v: unknown, ok: (n: number) => boolean, what: string): number => {
    if (typeof v === 'number' && Number.isFinite(v) && ok(v)) return v;
    errors.push(`${path}: ${what}`);
    return 0;
  };
  const posInt = (path: string, v: unknown): number => num(path, v, (n) => Number.isInteger(n) && n > 0, 'a positive integer is required');
  const nonNegInt = (path: string, v: unknown): number => num(path, v, (n) => Number.isInteger(n) && n >= 0, 'an integer ≥ 0 is required');
  const targets = Array.isArray(overflow.targets) ? overflow.targets.map(String) : [];
  if (targets.length === 0 || targets.some((t) => !TARGETS.includes(t as OverflowTarget))) errors.push(`overflow.targets: a list of ${TARGETS.join(' | ')} is required`);
  const types = heavy.subagent_types === undefined ? [] : Array.isArray(heavy.subagent_types) ? heavy.subagent_types.map(String) : null;
  if (types === null) errors.push('overflow.heavy.subagent_types: a list is required');
  const p: SubagentScaleOutPolicy = {
    sessionFanoutCeiling: posInt('session_fanout_ceiling', doc.session_fanout_ceiling),
    overflow: {
      targets: targets as OverflowTarget[],
      heavyBudgetMinutes: posInt('overflow.heavy.budget_minutes_at_least', heavy.budget_minutes_at_least),
      heavySubagentTypes: types ?? [],
      maxRedispatch: nonNegInt('overflow.max_redispatch', overflow.max_redispatch),
      remoteTimeoutMin: posInt('overflow.remote_timeout_min', overflow.remote_timeout_min),
    },
    maxDepth: posInt('nesting.max_depth', nesting.max_depth),
    kpiWindowMin: posInt('kpi.window_min', kpi.window_min),
    kpiLedgerMaxLines: posInt('kpi.ledger_max_lines', kpi.ledger_max_lines),
    kpiStaleMin: posInt('kpi.stale_min', kpi.stale_min),
  };
  if (errors.length > 0) throw new Error(`${FILE}: ${errors.join('; ')}`);
  return p;
}

let cachedPolicy: SubagentScaleOutPolicy | null = null;
export function loadSubagentScaleOutPolicy(): SubagentScaleOutPolicy {
  const p = cachedPolicy ??= parseSubagentScaleOutPolicy(policyDoc);
  return { ...p, kpiStaleMin: atLeast(p.kpiStaleMin, 'body_wall_min'),
    overflow: { ...p.overflow, remoteTimeoutMin: atLeast(p.overflow.remoteTimeoutMin, 'body_wall_min') } };
}

// ---------- local ceiling ----------

export interface ScaleOutHost {
  /** Total RAM in MiB; null when only available RAM is known (then the OS reserve comes off the available RAM — as batchSlots). */
  readonly totalRamMb: number | null;
  /** RAM the OS says is available now (MiB). */
  readonly freeRamMb: number;
  readonly cpus: number;
  /** 1-minute load average. */
  readonly load1?: number;
}

export interface LocalCeiling {
  readonly ceiling: number;
  readonly ramSlots: number;
  readonly cpuSlots: number;
  readonly limitedBy: 'ram' | 'cpu' | 'liveness';
}

/** Pure: how many background subagents this host runs at once for one session — the fleet pool's in-process body against the
 *  host's RAM and CPU (graphs/policies/fleet-pool.yaml). No count: never below 1 (liveness), no upper cap. */
export function localSubagentCeiling(host: ScaleOutHost, pool: FleetPoolPolicy = loadFleetPoolPolicy()): LocalCeiling {
  const body = pool.bodies['in-process'];
  const usable = Math.max(0, host.totalRamMb === null ? host.freeRamMb - pool.osReserveMb : Math.min(host.totalRamMb - pool.osReserveMb, host.freeRamMb));
  const ramSlots = Math.floor(usable / body.rssMb);
  const cpuSlots = Math.floor(Math.max(0, host.cpus - Math.max(0, host.load1 ?? 0)) / body.cpu + 1e-9);
  let limitedBy: LocalCeiling['limitedBy'] = ramSlots <= cpuSlots ? 'ram' : 'cpu';
  let n = Math.min(ramSlots, cpuSlots);
  if (n < 1) { n = 1; limitedBy = 'liveness'; }
  return { ceiling: n, ramSlots, cpuSlots, limitedBy };
}

export const TEST_SCALE_OUT_HOST_ENV = 'ELANOUS_TEST_SCALE_OUT_HOST';
/** This host's facts now — the fleet batch's own reading (Linux MemAvailable · macOS reclaimable pages), loaded lazily so the
 *  Agent tool does not pull the fleet in at import. */
export function liveScaleOutHost(): ScaleOutHost {
  // `bun test` names a fixed host (test/preload-isolation.ts): a busy check server must not decide how many children a test may start.
  const fixed = process.env.NODE_ENV === 'test' ? process.env[TEST_SCALE_OUT_HOST_ENV] : undefined;
  if (fixed) return JSON.parse(fixed) as ScaleOutHost;
  const { liveBatchHost } = require('./fleet-batch.js') as typeof import('./fleet-batch.js');
  return liveBatchHost();
}

let processCeiling: LocalCeiling | null = null;
/** The ceiling of this process — sized once, at the first background launch (a session's ceiling does not move under it). */
export function liveSubagentCeiling(): LocalCeiling {
  processCeiling ??= localSubagentCeiling(liveScaleOutHost());
  return processCeiling;
}

// ---------- placement ----------

export interface SubagentEnvelope {
  /** The ONE address of this child — every notification names it (never the body that ran it). */
  readonly taskId: string;
  readonly description: string;
  readonly prompt: string;
  readonly subagentType: string;
  readonly budgetMinutes?: number;
  /** 0 = launched by a session turn · 1 = launched from inside a subagent (refused at nesting.max_depth). */
  readonly depth: number;
  /** Worker hosts this launch must not go to (a map-reduce retry of a shard that failed there). */
  readonly avoidHosts?: readonly string[];
  /** A command child instead of an agent child (map-reduce shards that run a program, e.g. a small tsc) — argv run as is. */
  readonly argv?: readonly string[];
  /** A fleet capsule receives cancellation over the SSH stdin channel. */
  readonly fleetCapsule?: boolean;
  /** The parent's universe (REMOTE-CHILD-TEST-UNIVERSE · src/worker/remote-universe.ts) — a test/sim parent's remote child runs
   *  the parent's tree in an isolated state root on the worker · absent = the live port stamps this process's universe. */
  readonly universe?: import('./remote-universe.js').UniverseStamp;
}

export interface OverflowHost {
  readonly name: string;
  readonly target: OverflowTarget;
  readonly online: boolean;
  /** Free child slots on that host (the census idle count or the Pod pool's free count). */
  readonly freeSlots: number;
}

export type SubagentPlacement =
  | { readonly kind: 'local' }
  | { readonly kind: 'remote'; readonly host: string; readonly target: OverflowTarget; readonly reason: 'ceiling' | 'heavy' }
  | { readonly kind: 'queue'; readonly reason: string }
  | { readonly kind: 'refused'; readonly reason: string };

export function isHeavyLaunch(env: SubagentEnvelope, policy: SubagentScaleOutPolicy): boolean {
  return (env.budgetMinutes ?? 0) >= policy.overflow.heavyBudgetMinutes || policy.overflow.heavySubagentTypes.includes(env.subagentType);
}

/** Pure: where one launch runs. Local while a slot is free (unless heavy) · else a remote host (targets in policy order,
 *  most free slots first, never a host already tried for this launch) · else the local queue. */
export function placeSubagent(input: {
  readonly envelope: SubagentEnvelope;
  readonly localLive: number;
  readonly localCeiling: number;
  readonly hosts: readonly OverflowHost[];
  readonly tried: readonly string[];
  readonly remoteLive: number;
  readonly remoteDispatched: number;
  readonly policy: SubagentScaleOutPolicy;
}): SubagentPlacement {
  const { envelope, policy } = input;
  if (envelope.depth >= policy.maxDepth)
    return { kind: 'refused', reason: `nested fan-out refused — a subagent (depth ${envelope.depth}) does not launch subagents (nesting.max_depth ${policy.maxDepth})` };
  const heavy = isHeavyLaunch(envelope, policy);
  const localFree = input.localLive < input.localCeiling;
  if (localFree && !heavy) return { kind: 'local' };
  const why = heavy ? 'heavy' as const : 'ceiling' as const;
  // no session budget, no live cap: a host's free slots are its own RAM/CPU room (the census / probe port answers them)
  for (const target of policy.overflow.targets) {
    const pick = input.hosts
      .filter((h) => h.target === target && h.online && h.freeSlots > 0 && !input.tried.includes(h.name))
      .sort((a, b) => b.freeSlots - a.freeSlots || a.name.localeCompare(b.name))[0];
    if (pick) return { kind: 'remote', host: pick.name, target, reason: why };
  }
  const noRemote = 'no worker host with a free slot';
  if (localFree) return { kind: 'local' };
  return { kind: 'queue', reason: `local ceiling ${input.localCeiling} full · ${noRemote}` };
}

// ---------- the scheduler (one per session) ----------

export interface ChildResult { readonly maker?: import('../kit/union-spec/another-maker.js').Maker; readonly provider?: string; readonly ok: boolean; readonly output: string; /** Loss or recovery reported by the member door. */ readonly why?: string; /** tools the member had, and how often it used one; not said = not measured (./local-member.ts) */ readonly given?: number; readonly used?: number; /** where a member of a union worked, with which kinds of body, and why not on a server (../kit/grid/member.ts) */ readonly ran?: { readonly on: string; readonly body?: readonly string[]; readonly minutes?: number; readonly why?: string; /** a line the answer quotes that does not stand where it says */ readonly unconfirmed?: string } }

/** A remote attempt that failed because its HOST went away (not the child) — re-dispatched elsewhere. */
export class HostOfflineError extends Error {
  constructor(readonly host: string) { super(`worker host ${host} went offline`); this.name = 'HostOfflineError'; }
}

export interface SubagentNotification {
  readonly taskId: string;
  readonly ok: boolean;
  readonly output: string;
  /** Where the delivered result ran — observation only; the parent addresses the child by taskId. */
  readonly ranOn: string;
  readonly at: number;
}

export interface ScaleOutPorts {
  /** `signal` aborts when the run is cancelled (a port that ignores it is settled as cancelled anyway; its late result is a
   *  counted duplicate). */
  readonly runLocal: (env: SubagentEnvelope, signal?: AbortSignal) => Promise<ChildResult>;
  readonly runRemote: (env: SubagentEnvelope, host: string, target: OverflowTarget, signal?: AbortSignal) => Promise<ChildResult>;
  /** Hosts a remote launch may go to, read at each placement. */
  readonly hosts: () => readonly OverflowHost[];
  /** The session's notification sink — independent of whether a parent turn is open. */
  readonly deliver: (n: SubagentNotification) => void;
  readonly now: () => number;
}

export interface ScaleOutSnapshot {
  readonly localCeiling: number;
  readonly localLive: number;
  readonly remoteLive: number;
  readonly queued: number;
  readonly concurrent: number;
  readonly peakConcurrent: number;
  readonly launched: number;
  readonly delivered: number;
  readonly failed: number;
  readonly remoteDispatched: number;
  readonly redispatched: number;
  readonly duplicatesDropped: number;
  readonly refused: number;
  readonly cancelled: number;
  readonly leases: readonly { readonly taskId: string; readonly host: string }[];
  readonly outputsInWindow: number;
  readonly outputsPerHour: number;
  readonly byHost: Readonly<Record<string, number>>;
}

export type LaunchAnswer =
  | { readonly accepted: true; readonly taskId: string; readonly placement: SubagentPlacement }
  | { readonly accepted: false; readonly taskId: string; readonly reason: string };

interface TaskRow {
  readonly env: SubagentEnvelope;
  readonly tried: string[];
  redispatches: number;
  delivered: boolean;
  /** attempt id of the attempt currently holding a slot or lease (null = none). */
  live: number | null;
}

export interface SubagentScaleOut {
  launch(env: SubagentEnvelope): LaunchAnswer;
  /** A result that arrived out of band (a remote result envelope read after its attempt was already given up · a transport
   *  that delivers twice). First result per task id wins; any later one is dropped and counted. Returns true when delivered. */
  acceptResult(taskId: string, ranOn: string, result: ChildResult): boolean;
  snapshot(): ScaleOutSnapshot;
  /** Resolves when nothing is live or queued. */
  idle(): Promise<void>;
  /** Stop: every queued and running child is answered once as failed «cancelled: <reason>» (running ones get their abort
   *  signal), every lease is released, later launches are refused. */
  cancel(reason: string): void;
}

export function createSubagentScaleOut(opts: { policy: SubagentScaleOutPolicy; localCeiling: number; ports: ScaleOutPorts }): SubagentScaleOut {
  const { policy, localCeiling, ports } = opts;
  const tasks = new Map<string, TaskRow>();
  const queue: string[] = [];
  const leases = new Map<number, { taskId: string; host: string }>();
  const deliveredAt: number[] = [];
  const byHost: Record<string, number> = {};
  let attemptSeq = 0;
  let localLive = 0;
  let remoteLive = 0;
  let peak = 0;
  let launched = 0;
  let delivered = 0;
  let failed = 0;
  let remoteDispatched = 0;
  let redispatched = 0;
  let duplicatesDropped = 0;
  let refused = 0;
  let cancelled = 0;
  let cancelReason: string | null = null;
  const aborts = new Map<number, AbortController>();
  const idleWaiters: (() => void)[] = [];

  const concurrent = (): number => localLive + remoteLive;
  const notePeak = (): void => { if (concurrent() > peak) peak = concurrent(); };
  const checkIdle = (): void => {
    if (concurrent() > 0 || queue.length > 0) return;
    for (const w of idleWaiters.splice(0)) w();
  };

  /** End the slot/lease held by an attempt (exactly once per attempt). */
  function endAttempt(row: TaskRow, attempt: number, where: 'local' | 'remote'): void {
    if (row.live !== attempt) return;
    row.live = null;
    aborts.delete(attempt);
    if (where === 'local') localLive--;
    else { remoteLive--; leases.delete(attempt); }
  }

  function settle(row: TaskRow, attempt: number, where: 'local' | 'remote', ranOn: string, result: ChildResult): void {
    endAttempt(row, attempt, where);
    if (row.delivered) { duplicatesDropped++; pump(); return; }
    row.delivered = true;
    if (result.ok) { delivered++; deliveredAt.push(ports.now()); byHost[ranOn] = (byHost[ranOn] ?? 0) + 1; } else failed++;
    ports.deliver({ taskId: row.env.taskId, ok: result.ok, output: result.output, ranOn, at: ports.now() });
    pump();
  }

  function start(row: TaskRow, placement: SubagentPlacement): void {
    const attempt = ++attemptSeq;
    row.live = attempt;
    const ac = new AbortController();
    aborts.set(attempt, ac);
    if (placement.kind === 'local') {
      localLive++;
      notePeak();
      ports.runLocal(row.env, ac.signal).then(
        (r) => settle(row, attempt, 'local', 'local', r),
        (e) => settle(row, attempt, 'local', 'local', { ok: false, output: `subagent crashed: ${e instanceof Error ? e.message : String(e)}` }),
      );
      return;
    }
    if (placement.kind !== 'remote') return;
    remoteLive++;
    if (row.tried.length === 0) remoteDispatched++;
    row.tried.push(placement.host);
    leases.set(attempt, { taskId: row.env.taskId, host: placement.host });
    notePeak();
    ports.runRemote(row.env, placement.host, placement.target, ac.signal).then(
      (r) => settle(row, attempt, 'remote', placement.host, r),
      (e) => {
        if (e instanceof HostOfflineError && !row.delivered && row.live === attempt && row.redispatches < policy.overflow.maxRedispatch) {
          endAttempt(row, attempt, 'remote');
          row.redispatches++;
          redispatched++;
          place(row);
          pump();
          return;
        }
        const why = e instanceof HostOfflineError ? `worker host ${placement.host} went offline and re-dispatch is spent (${row.redispatches}/${policy.overflow.maxRedispatch})` : `child crashed on ${placement.host}: ${e instanceof Error ? e.message : String(e)}`;
        settle(row, attempt, 'remote', placement.host, { ok: false, output: why });
      },
    );
  }

  function placementFor(row: TaskRow): SubagentPlacement {
    return placeSubagent({
      envelope: row.env, localLive, localCeiling, hosts: ports.hosts(), tried: [...row.tried, ...(row.env.avoidHosts ?? [])],
      remoteLive, remoteDispatched: row.tried.length > 0 ? 0 : remoteDispatched, policy,
    });
  }

  /** Place a row now, or queue it. A re-dispatched row whose hosts are spent goes to the FRONT of the queue. */
  function place(row: TaskRow): void {
    const p = placementFor(row);
    if (p.kind === 'local' || p.kind === 'remote') start(row, p);
    else if (row.tried.length > 0) queue.unshift(row.env.taskId);
    else queue.push(row.env.taskId);
  }

  function pump(): void {
    if (cancelReason !== null) { checkIdle(); return; }
    for (let i = 0; i < queue.length;) {
      const row = tasks.get(queue[i]!)!;
      const p = placementFor(row);
      if (p.kind === 'local' || p.kind === 'remote') { queue.splice(i, 1); start(row, p); continue; }
      // a heavy launch with no remote host left runs locally once a local slot frees (never refused for weight)
      if (localLive < localCeiling) { queue.splice(i, 1); start(row, { kind: 'local' }); continue; }
      i++;
    }
    checkIdle();
  }

  return {
    launch(env) {
      if (cancelReason !== null) { refused++; return { accepted: false, taskId: env.taskId, reason: `cancelled: ${cancelReason}` }; }
      if (tasks.has(env.taskId)) return { accepted: false, taskId: env.taskId, reason: `task ${env.taskId} already launched` };
      const first = placeSubagent({ envelope: { ...env, avoidHosts: [] }, localLive, localCeiling, hosts: [], tried: [], remoteLive, remoteDispatched, policy });
      if (first.kind === 'refused') { refused++; return { accepted: false, taskId: env.taskId, reason: first.reason }; }
      const row: TaskRow = { env, tried: [], redispatches: 0, delivered: false, live: null };
      tasks.set(env.taskId, row);
      launched++;
      const p = placementFor(row);
      if (p.kind === 'local' || p.kind === 'remote') start(row, p);
      else queue.push(env.taskId);
      return { accepted: true, taskId: env.taskId, placement: p };
    },
    acceptResult(taskId, ranOn, result) {
      const row = tasks.get(taskId);
      if (!row) return false;
      if (row.delivered) { duplicatesDropped++; return false; }
      if (row.live !== null) endAttempt(row, row.live, leases.has(row.live) ? 'remote' : 'local');
      const qi = queue.indexOf(taskId);
      if (qi >= 0) queue.splice(qi, 1);
      settle(row, -1, 'remote', ranOn, result);
      return true;
    },
    snapshot() {
      const now = ports.now();
      const windowMs = policy.kpiWindowMin * 60_000;
      const inWindow = deliveredAt.filter((t) => now - t <= windowMs).length;
      return {
        localCeiling, localLive, remoteLive, queued: queue.length, concurrent: concurrent(), peakConcurrent: peak,
        launched, delivered, failed, remoteDispatched, redispatched, duplicatesDropped, refused, cancelled,
        leases: [...leases.values()].map((l) => ({ ...l })),
        outputsInWindow: inWindow,
        outputsPerHour: Math.round((inWindow * 60) / policy.kpiWindowMin),
        byHost: { ...byHost },
      };
    },
    idle() {
      return new Promise<void>((resolve) => { idleWaiters.push(resolve); checkIdle(); });
    },
    cancel(reason) {
      if (cancelReason !== null) return;
      cancelReason = reason;
      for (const id of queue.splice(0)) {
        const row = tasks.get(id)!;
        cancelled++;
        settle(row, -1, 'local', 'none', { ok: false, output: `cancelled: ${reason}` });
      }
      for (const row of tasks.values()) {
        if (row.delivered || row.live === null) continue;
        const attempt = row.live;
        aborts.get(attempt)?.abort();
        cancelled++;
        settle(row, attempt, leases.has(attempt) ? 'remote' : 'local', leases.get(attempt)?.host ?? 'local', { ok: false, output: `cancelled: ${reason}` });
      }
      checkIdle();
    },
  };
}

/** One line for status surfaces (elan status · ops status). */
export function formatScaleOutKpiLine(s: ScaleOutSnapshot): string {
  return `subagents: ${s.concurrent} running (local ${s.localLive}/${s.localCeiling} · remote ${s.remoteLive}) · queued ${s.queued} · peak ${s.peakConcurrent} · outputs/h ${s.outputsPerHour} · delivered ${s.delivered} · failed ${s.failed} · redispatched ${s.redispatched} · duplicates dropped ${s.duplicatesDropped}`;
}
