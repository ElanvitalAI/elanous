import { folderUsage, treeBodyUsage } from '../resource-ledger/body-usage.js';
import { bodyCostRecorder } from '../resource-ledger/body-cost-recorder.js';
import { bodyManifest, pickBody, loadBodyPickPolicy, type BodyCapability, type BodyNeeds, type BodyPickRow } from './body-picker.js';
// WORKER-UNIFY-V2 core — one worker contract (spawn · observe · send · steer · collect · stop) over hand tabs and TA.
//
// S: the registry is one (src/nexus/worker-registry · els panes live in it since #42027), and each device already has an
//    adapter that registers and stops (els pane · RunShell script · harness · mission · browser). But the unified surface a
//    supervisor holds (src/els/worker-registry.ts UnifiedWorker) carries only stop + completion; spawn, send, steer and
//    collect are still per-device calls (`els new/do/send/read` for a hand tab, `runTaWorker` for a TA graph run).
// C: a supervisor that wants «give this cell to a worker, nudge it, read its answer» must know the kind — so TA and hand
//    tabs cannot be supervised side by side, and `kind: auto` has nowhere to land.
// Q: what is the one call surface that makes a hand tab and a TA run look the same to the caller?
// A: this fleet. A driver per worker family answers the six operations; the fleet keeps the binding (worker id → driver,
//    ref), writes the one registry (register or adopt · state · steer/output/tool/result/stopped watch events), and refuses
//    an operation a driver does not declare with the policy's line. Which driver answers and why is
//    graphs/policies/worker-fleet.yaml; which driver a `kind: auto` request goes to is the selector's answer (a port).
import { bodyResidence, type ResidenceReceipt } from './residence.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerRow } from '../nexus/worker-registry/types.js';
import {
  WORKER_TERMINAL_STATES,
  type MessageEnvelope,
  type WorkerIsolation,
  type WorkerOperation,
  type WorkerOwnEvent,
  type WorkerState,
} from './contract.js';

import { normalizeWorkerFleetPolicy, pickByCost, refusalLine, type FleetDriverPolicy, type WorkerFleetPolicy } from './fleet-policy.js';
import { spawnModel } from './fleet-runtime.js';
import { appendSupplyLedgerRow, issueSupplyReceipt, loadSupplyContracts, requisitionFromGoalContract, supplyLedgerPath } from '../kit/supply-requisition/index.js';

export { loadWorkerFleetPolicy, normalizeWorkerFleetPolicy, parseWorkerFleetPolicy, pickByCost, refusalLine,
  workerFleetPolicyPath, type FleetDriverPolicy, type WorkerFleetPolicy } from './fleet-policy.js';
export { fillRuntimeArgv, spawnModel } from './fleet-runtime.js';

// ---------- driver contract ----------

export interface FleetSpawnInput {
  readonly goal?: string;
  readonly command?: string;
  /** Who asked (seat · loop agent · graph) — the registry owner of a row the fleet writes. */
  readonly owner: string;
  readonly cellId?: string;
  readonly parent?: string;
  readonly budget?: string;
  readonly isolation?: WorkerIsolation;
  /** Driver-specific fields (hand: ws · cwd · runtime · title or graph · input; TA: graph · input · correlationId) ⊕ `model` (any driver: the
   *  brain id — validated, filled into a runtime's {model} slot and written to capabilities.model of a row the fleet registers). */
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface FleetDriverSpawned {
  /** The driver's own handle (hand: pane id · TA: run id). */
  readonly ref: string;
  /** The registry row id for this worker. */
  readonly registryId: string;
  readonly paneId?: string | null;
  /** true: another writer (els) already registered this row — the fleet adopts it and never writes its state. */
  readonly adopt: boolean;
}

export interface FleetGraphCollect {
  readonly graphId: string;
  readonly runId: string;
  readonly status: import('../graph-runner/runner-types.js').GraphRunState['status'];
  readonly path: readonly string[];
  readonly outputs: Readonly<Record<string, unknown>>;
}

type CapsulePhaseTimings = NonNullable<ReturnType<typeof import('./child-harness-graph.js').readCapsulePhaseTimings>>;

export interface PromotionOutcome {
  readonly from: import('./capsule-isolation.js').IsolationLevel;
  readonly to: import('./capsule-isolation.js').IsolationLevel;
  readonly reason: string;
  readonly attemptBurned: boolean;
}

export interface FleetDriverCollect {
  readonly phaseTimings?: CapsulePhaseTimings;
  readonly graph?: FleetGraphCollect;
  readonly tail?: string;
  readonly result?: { readonly ok: boolean; readonly summary: string; /** The body's whole last answer. */ readonly reply?: string; readonly sessionId?: string | null; readonly brains?: readonly import('../agent/types.js').AnsweredBrain[]; readonly outputPr?: string; readonly graphRunId?: string; readonly stageTimings?: readonly import('./child-harness-graph.js').CapsuleStageTiming[]; readonly code?: import('./code-deliverable.js').CodeDeliverable; readonly pid?: number; readonly promotion?: PromotionOutcome; readonly member?: import('./union-member.js').UnionMember; readonly memberReceipt?: import('./child-harness-graph.js').UnionMemberReceipt };
}

/** One worker family. Optional operations are the ones the policy may leave out; the fleet refuses before calling. */
export interface FleetDriver {
  readonly capabilities?: () => BodyCapability;
  readonly id: string;
  spawn(input: FleetSpawnInput, policy: FleetDriverPolicy, emit: (event: WorkerOwnEvent) => void, fleetPolicy?: WorkerFleetPolicy, onPid?: (pid: number) => void): Promise<FleetDriverSpawned>;
  send?(ref: string, envelope: MessageEnvelope): Promise<string>;
  steer?(ref: string, input: string): Promise<string>;
  /** `state` = the registry row's state now (a driver whose rows els writes reads its outcome from it). */
  collect(ref: string, policy: FleetDriverPolicy, state: WorkerState): Promise<FleetDriverCollect>;
  stop(ref: string, reason: string): Promise<string>;
  /** A registry row another writer owns that this driver answers for (hand: the els pane row) → its ref, else null. */
  adoptRow?(row: WorkerRow): string | null;
  /** The capsule's last stage after it ended (WORKER-UNIFY §18-3): salvage what has no remote, then remove its workspace. */
  cleanup?(ref: string, policy: FleetDriverPolicy): Promise<FleetCleanup>;
  /** The home this driver gave the body (a resident process, a person's tab) · absent = the family's only home (bodyResidence). */
  residence?(ref: string): ResidenceReceipt | null;
  /** Resident memory of the capsule now (bytes). A subagent shares the batch process, so that driver reports the process RSS. */
  rss?(ref: string): Promise<number | null>;
  /** `rss` with the part type checks hold; used instead of it when it answers. */
  rssParts?(ref: string): Promise<{ bytes: number; checkBytes: number } | null>;
  scratchGib?(ref: string): number | null;
  /** The product-written handoff for a completed body, if its lifecycle provides one. */
  handoff?(ref: string): import('../kit/hetero-body/contract.js').HandoffReference | null;
  /** The folder the body works in: how a shared process tells one body's commands from another's. */
  folder?(ref: string): string | undefined;
}

/** What the capsule's cleanup did. `left` non-empty = it could not clean (the KPI «worktrees left per capsule»). */
export interface FleetCleanup {
  readonly salvaged: readonly string[];
  readonly removed: readonly string[];
  readonly left: readonly { readonly path: string; readonly reason: string }[];
  /** Worktrees kept ON PURPOSE for autopsy (ELAN-WORKDIR-CONTRACT · a body that failed by itself) — not residue, swept after max age. */
  readonly kept?: readonly { readonly path: string; readonly reason: string; readonly expiresAt?: string }[];
}

// ---------- fleet ----------

export type FleetTarget = string | 'auto';

export interface FleetSpawnRequest extends FleetSpawnInput {
  readonly needs?: BodyNeeds;
  readonly target: FleetTarget;
}

export interface FleetSelection {
  readonly target: string;
  readonly reason: string;
}

/** The selector answers with one target, or with the drivers the job's nature allows — then the ladder and the measured
 *  cost table pick (pickByCost). */
export type FleetSelectAnswer = FleetSelection | { readonly candidates: readonly string[]; readonly reason: string };
export type FleetSelect = (request: FleetSpawnRequest) => FleetSelectAnswer;

export type FleetOpResult = { readonly ok: true; readonly detail: string } | { readonly ok: false; readonly refused: string };

export type FleetSpawnResult =
  | { readonly ok: true; readonly workerId: string; readonly driver: string; readonly selection: FleetSelection | null }
  | { readonly ok: false; readonly refused: string; readonly selection: FleetSelection | null };

export interface FleetEventRecord {
  readonly seq: number;
  readonly event: WorkerOwnEvent;
  readonly at: string;
}

export interface FleetObservation {
  readonly workerId: string;
  readonly driver: string;
  readonly state: WorkerState;
  readonly events: readonly FleetEventRecord[];
  readonly lastSeq: number;
}

export interface FleetCollect {
  readonly phaseTimings?: CapsulePhaseTimings;
  readonly graph?: FleetGraphCollect;
  readonly workerId: string;
  readonly state: WorkerState;
  readonly final: boolean;
  readonly result: { readonly ok: boolean; readonly summary: string; readonly reply?: string; readonly sessionId?: string | null; readonly brains?: readonly import('../agent/types.js').AnsweredBrain[]; readonly outputPr?: string; readonly graphRunId?: string; readonly stageTimings?: readonly import('./child-harness-graph.js').CapsuleStageTiming[]; readonly code?: import('./code-deliverable.js').CodeDeliverable; readonly pid?: number; readonly promotion?: PromotionOutcome; readonly member?: import('./union-member.js').UnionMember; readonly memberReceipt?: import('./child-harness-graph.js').UnionMemberReceipt } | null;
  readonly tail: string | null;
  /** Set once the capsule ended and its cleanup ran (null = still running or the driver has no workspace). */
  readonly cleanup: FleetCleanup | null;
  /** Where the body lived, on its final collect. */
  readonly residence?: ResidenceReceipt;
  readonly measurement?: { readonly driver: string; readonly rss_mb: number | null; readonly minutes: number; readonly source: string;
    /** peak without the type checks inside it, and the peak of those checks */ readonly body_mb?: number; readonly check_mb?: number };
}

/** WORKER-UNIFY §18-2 KPI rows. */
export interface FleetKpi {
  readonly capsulesEnded: number;
  /** worktrees the cleanup could not remove, over all ended capsules (target 0). */
  readonly worktreesLeft: number;
  /** sum of the last sampled rss of live workers that are not working (bytes). */
  readonly idleRssBytes: number;
  /** Σ peak rss (GB) × lifetime (h) over ended capsules whose rss was sampled. */
  readonly gbHours: number;
  readonly gbHoursPerLanding: number | null;
  /** ended capsules with no rss sample (not in gbHours — counted, not guessed). */
  readonly unmeasured: number;
}

export interface WorkerFleet {
  readonly policy: WorkerFleetPolicy;
  spawn(request: FleetSpawnRequest): Promise<FleetSpawnResult>;
  observe(workerId: string, sinceSeq?: number): FleetObservation | { readonly refused: string };
  send(workerId: string, envelope: MessageEnvelope): Promise<FleetOpResult>;
  steer(workerId: string, input: string): Promise<FleetOpResult>;
  collect(workerId: string): Promise<FleetCollect | { readonly refused: string }>;
  stop(workerId: string, reason: string): Promise<FleetOpResult>;
  /** Memory this body holds now (MiB): its process tree, or in a shared process the commands in its folder. Null = not known. */
  bodyMb?(workerId: string): Promise<number | null>;
  /** The process group this body leads now. Null = it has none of its own, or it is not known. */
  bodyGroup?(workerId: string): number | null;
  /** The folder this body works in, when its kind has one of its own. */
  bodyFolder?(workerId: string): string | null;
  /** Registry rows this fleet answers for — the supervisor's target list. */
  list(): readonly { readonly workerId: string; readonly driver: string; readonly state: WorkerState }[];
  /** Registry writes that failed (the worker still runs; the count is the observation). */
  readonly ledgerErrors: number;
  /** KPI rows for the capsules this fleet ran — `landings` comes from the landing ledger. */
  kpi(input: { readonly landings: number }): FleetKpi;
}

export interface WorkerFleetOpts {
  /** How the memory of the commands in one folder is read; the process table of this machine when absent. */
  readonly folderGib?: (folder: string) => { gib: number; checkGib: number } | null;
  readonly store: WorkerRegistryStore;
  readonly drivers: readonly FleetDriver[];
  readonly policy?: WorkerFleetPolicy;
  readonly select?: FleetSelect;
  readonly now?: () => Date;
  readonly bodyPicks?: { read(): readonly BodyPickRow[]; append(row: BodyPickRow): void };
  /** WORKER-UNIFY-ONE-DOOR — the one assignment door (src/worker/assign.ts fleetDoor). Absent = the pre-door fleet. */
  readonly door?: FleetDoor;
}

/** The door's three hooks on a spawn: pick a brain · take the cell's lease before the driver runs · bind it to the row. */
export interface FleetDoor {
  /** The brain to open when the request names none and its runtime needs one (null = none — the fleet refuses as before). */
  brain(request: FleetSpawnRequest): string | null;
  /** request.cellId only: the offer rule ⊕ the lease (worker pending). A refusal ends the spawn before any process starts. */
  claim(request: FleetSpawnRequest, model: string | null): { readonly ok: true } | { readonly ok: false; readonly detail: string };
  /** The spawned worker's row id onto the lease row (same seat renews). */
  bind(request: FleetSpawnRequest, registryId: string, model: string | null): void;
  /** The driver failed: the lease goes back (the cell is offered again). */
  release(request: FleetSpawnRequest): void;
}

interface Binding {
  cost?: ReturnType<typeof bodyCostRecorder>;
  costPid?: number;
  group?: () => number | undefined;
  peakParts?: { body: number; check: number };
  sharedStart?: { rss: number; cpu: NodeJS.CpuUsage };
  readonly workerId: string;
  readonly driver: FleetDriver;
  readonly policy: FleetDriverPolicy;
  readonly ref: string;
  readonly adopted: boolean;
  readonly log: FleetEventRecord[];
  lastState: WorkerState | null;
  result: { ok: boolean; summary: string } | null;
  readonly startedAtMs: number;
  endedAtMs: number | null;
  lastRss: number | null;
  peakRss: number | null;
  cleanup: FleetCleanup | null;
  cleaning: Promise<FleetCleanup | null> | null;
}

const GB = 1024 ** 3; // not-policy: unit conversion
const HOUR_MS = 3_600_000; // not-policy: unit conversion

const terminal = (state: WorkerState): boolean => WORKER_TERMINAL_STATES.includes(state);

/** A door hook never breaks a spawn: a throw reads as the fallback (no brain · no claim · nothing bound). */
function safeDoor<T>(f: () => T, fallback: T): T { try { return f(); } catch { return fallback; } }

export function createWorkerFleet(opts: WorkerFleetOpts): WorkerFleet {
  const policy = normalizeWorkerFleetPolicy(opts.policy);
  const now = opts.now ?? (() => new Date());
  const drivers = new Map(opts.drivers.map((d) => [d.id, d]));
  const bindings = new Map<string, Binding>();
  let ledgerErrors = 0;
  const ledger = (write: () => unknown): void => {
    try { write(); } catch { ledgerErrors += 1; }
  };

  const record = (b: Binding, event: WorkerOwnEvent): void => {
    b.log.push({ seq: b.log.length + 1, event, at: now().toISOString() });
    if (event.kind === 'state') {
      b.lastState = event.state;
      if (!b.adopted) ledger(() => opts.store.setActualState(b.workerId, event.state));
    } else if (event.kind === 'output' || event.kind === 'tool') {
      ledger(() => opts.store.appendEvent({ workerId: b.workerId, type: event.kind }));
    } else if (event.kind === 'result') {
      b.result = { ok: event.ok, summary: event.summary ?? '' };
      ledger(() => opts.store.appendEvent({ workerId: b.workerId, type: 'result' }));
      if (!b.adopted) {
        const state: WorkerState = event.ok ? 'done' : 'failed';
        if (b.lastState !== state) record(b, { kind: 'state', state });
      }
      // the capsule ends itself: its cleanup runs now, not when someone happens to collect (§18-3)
      void finish(b);
    }
  };

  /** The registry row's state, folded into the log as a `state` event when another writer (els) moved it. */
  const currentState = (b: Binding): WorkerState => {
    const row = opts.store.getWorker(b.workerId);
    const state = row?.actualState ?? b.lastState ?? 'failed';
    if (b.adopted && state !== b.lastState) record(b, { kind: 'state', state });
    return state;
  };

  /** A worker this process did not spawn: a row the fleet wrote (capabilities.fleet) or an els pane row (worker-<pane>). */
  const rebind = (workerId: string): Binding | undefined => {
    const row: WorkerRow | undefined = opts.store.getWorker(workerId);
    if (!row) return undefined;
    let driverId: string | null = null;
    let ref: string | null = null;
    let adopted = false;
    try {
      const caps = row.capabilitiesJson ? (JSON.parse(row.capabilitiesJson) as { fleet?: { driver?: unknown; ref?: unknown } }) : {};
      if (typeof caps.fleet?.driver === 'string' && typeof caps.fleet.ref === 'string') { driverId = caps.fleet.driver; ref = caps.fleet.ref; }
    } catch { /* not a fleet row */ }
    if (!driverId) {
      for (const d of drivers.values()) {
        const adoptedRef = d.adoptRow?.(row) ?? null;
        if (adoptedRef) { driverId = d.id; ref = adoptedRef; adopted = true; break; }
      }
    }
    const driver = driverId ? drivers.get(driverId) : undefined;
    const dp = driverId ? policy.drivers[driverId] : undefined;
    if (!driver || !dp || !ref) return undefined;
    const b: Binding = { workerId, driver, policy: dp, ref, adopted, log: [], lastState: row.actualState, result: null,
      startedAtMs: Date.parse(row.createdAt) || now().getTime(), endedAtMs: null, lastRss: null, peakRss: null, cleanup: null, cleaning: null };
    bindings.set(workerId, b);
    return b;
  };

  const bound = (workerId: string): Binding | undefined => bindings.get(workerId) ?? rebind(workerId);

  /** Common gate for send · steer · stop: known worker · declared operation · not ended (stop on an ended worker is refused too). */
  const gate = (workerId: string, op: WorkerOperation): Binding | { refused: string } => {
    const b = bound(workerId);
    if (!b) return { refused: refusalLine(policy, 'unknown-worker', { id: workerId }) };
    if (!b.policy.operations.includes(op)) {
      const specific = policy.refusals[`${b.driver.id}-${op}`];
      const generic = refusalLine(policy, 'unsupported', { driver: b.driver.id, op, ops: b.policy.operations.join(' · ') });
      return { refused: specific ? `${generic} (${specific})` : generic };
    }
    const state = currentState(b);
    if (op !== 'observe' && op !== 'collect' && terminal(state)) return { refused: refusalLine(policy, 'terminal', { id: workerId, state, op }) };
    return b;
  };

  const run = async (b: Binding, op: WorkerOperation, call: () => Promise<string>): Promise<FleetOpResult> => {
    try {
      const detail = await call();
      return { ok: true, detail };
    } catch (error) {
      return { ok: false, refused: `${b.driver.id} ${op}: ${error instanceof Error ? error.message : String(error)}` };
    }
  };

  /** One rss sample (peak kept) — a driver without `rss` leaves the capsule unmeasured. */
  const sample = async (b: Binding): Promise<void> => {
    if (b.endedAtMs !== null) return;
    if (b.sharedStart) {
      const cpu = process.cpuUsage(b.sharedStart.cpu);
      b.cost?.observe({ gib: null,
        cpuSeconds: (cpu.user + cpu.system) / 1e6, scratchGib: null });
    }
    if (b.costPid) { const usage = treeBodyUsage(b.costPid); if (usage) b.cost?.observe(usage); }
    if (!b.driver.rss) return;
    try {
      // A body of a shared process holds what its own commands hold and its share of that process.
      const folder = b.sharedStart ? b.driver.folder?.(b.ref) : undefined, held = folder ? (opts.folderGib ?? folderUsage)(folder) : null;
      if (held) {
        const share = process.memoryUsage().rss / Math.max(1, [...bindings.values()].filter(o => o.sharedStart && o.endedAtMs === null).length);
        b.peakParts = { body: Math.max(b.peakParts?.body ?? 0, (held.gib - held.checkGib) * GB + share), check: Math.max(b.peakParts?.check ?? 0, held.checkGib * GB) };
      }
      const parts = await b.driver.rssParts?.(b.ref) ?? null;
      if (parts) b.peakParts = { body: Math.max(b.peakParts?.body ?? 0, parts.bytes - parts.checkBytes), check: Math.max(b.peakParts?.check ?? 0, parts.checkBytes) };
      const v = parts?.bytes ?? await b.driver.rss(b.ref);
      if (v === null || !Number.isFinite(v) || v < 0) return;
      // A shared process: only the growth since this body started is its own.
      if (!b.costPid) b.cost?.observe({ gib: Math.max(0, v - (b.sharedStart?.rss ?? 0)) / GB, cpuSeconds: null, scratchGib: null });
      b.lastRss = v;
      b.peakRss = Math.max(b.peakRss ?? 0, v);
    } catch { /* unmeasured this time */ }
  };

  /** The capsule ended: stamp the end once and run its cleanup once (collect → salvage → remove · §18-3). */
  const finish = (b: Binding): Promise<FleetCleanup | null> => {
    if (b.endedAtMs === null) {
      void sample(b);
      b.endedAtMs = now().getTime();
      ledger(() => { b.cost?.observe({ gib: null, cpuSeconds: null, scratchGib: b.driver.scratchGib?.(b.ref) ?? null }); b.cost?.end(b.result?.ok ? 'completed' : 'failed'); });
    }
    if (!b.cleaning) {
      b.cleaning = !b.driver.cleanup ? Promise.resolve(null) : b.driver.cleanup(b.ref, b.policy).then(
        (report) => report,
        (error: unknown) => ({ salvaged: [], removed: [], left: [{ path: b.ref, reason: `cleanup failed: ${error instanceof Error ? error.message : String(error)}` }] }),
      ).then((report) => {
        b.cleanup = report;
        if (report) ledger(() => opts.store.appendEvent({ workerId: b.workerId, type: 'output' }));
        return report;
      });
    }
    return b.cleaning;
  };

  return {
    policy,
    get ledgerErrors() { return ledgerErrors; },

    kpi({ landings }) {
      let ended = 0; let left = 0; let idle = 0; let gbHours = 0; let unmeasured = 0;
      for (const b of bindings.values()) {
        if (b.endedAtMs !== null) {
          ended += 1;
          left += b.cleanup?.left.length ?? 0;
          if (b.peakRss === null) unmeasured += 1;
          else gbHours += (b.peakRss / GB) * ((b.endedAtMs - b.startedAtMs) / HOUR_MS);
        } else if (b.lastState !== 'working' && b.lastRss !== null) idle += b.lastRss;
      }
      return { capsulesEnded: ended, worktreesLeft: left, idleRssBytes: idle, gbHours, gbHoursPerLanding: landings > 0 ? gbHours / landings : null, unmeasured };
    },

    async spawn(request) {
      let selection: FleetSelection | null = null;
      let target = request.target;
      if (request.needs) {
        if (!opts.bodyPicks) return { ok: false, refused: 'Body pick ledger is required', selection };
        try {
          const manifest = bodyManifest(policy, opts.drivers).filter(r => target === 'auto' || r.body === target);
          const pick = pickBody(manifest, request.needs, loadBodyPickPolicy(), opts.bodyPicks.read(), (opts.now?.() ?? new Date()).getTime());
          if ((request.params?.model && request.params.model !== pick.brain) || (request.params?.host && request.params.host !== pick.host))
            throw new Error('Body pick conflicts with an explicit brain or host');
          opts.bodyPicks.append(pick);
          target = pick.body;
          selection = { target, reason: pick.reason };
          request = { ...request, params: { ...request.params, model: pick.brain, host: pick.host, bodyPick: pick } };
        } catch (error) { return { ok: false, refused: String(error), selection }; }
      }
      if (target === 'auto') {
        if (!opts.select) return { ok: false, refused: refusalLine(policy, 'auto-without-selector', {}), selection };
        const answer = opts.select(request);
        if ('candidates' in answer) {
          const pick = pickByCost(policy, answer.candidates);
          if (!pick) return { ok: false, refused: refusalLine(policy, 'no-candidate', { offered: answer.candidates.join(' · ') || '(none)' }), selection: null };
          selection = { target: pick.target, reason: `${answer.reason} · ${pick.reason}` };
        } else selection = answer;
        target = selection.target;
      }
      const driver = drivers.get(target);
      const dp = policy.drivers[target];
      if (!driver || !dp) return { ok: false, refused: refusalLine(policy, 'unknown-driver', { driver: target }), selection };
      // the brain (AGY-ACP-DSP-WORKER · §19-8 ②): a model id or nothing — it goes into an argv and onto the registry row.
      let model = spawnModel(request.params);
      if (model !== null && typeof model === 'object') return { ok: false, refused: refusalLine(policy, 'bad-model', { model: JSON.stringify(model.bad) }), selection };
      if (!request.command && model === null) {
        const runtime = typeof request.params?.runtime === 'string' ? request.params.runtime : dp.defaultRuntime;
        // WORKER-UNIFY-ONE-DOOR — a runtime that runs on a named brain and was given none takes the door's brain
        // (worker-fleet.yaml assign.family_order ⊕ spawn_brains) instead of a refusal. A named-brain runtime is one with an
        // argv {model} slot (CHILD-HARNESS-ELN-MODEL-ARGV: or one declared in model_env — its brain rides the child env).
        const needsBrain = !!(runtime && (dp.runtimes[runtime]?.some((a) => a.includes('{model}')) || (dp.modelEnvRuntimes ?? []).includes(runtime!)));
        const picked = needsBrain ? safeDoor(() => opts.door?.brain(request) ?? null, null) : null;
        if (picked) { model = picked; request = { ...request, params: { ...(request.params ?? {}), model: picked } }; }
        else if (needsBrain) {
          return { ok: false, refused: refusalLine(policy, 'runtime-needs-model', { driver: target, runtime }), selection };
        }
      }
      const pending: WorkerOwnEvent[] = [];
      let binding: Binding | null = null;
      const emit = (event: WorkerOwnEvent): void => { if (binding) record(binding, event); else pending.push(event); };
      const brainId = typeof model === 'string' ? model : null;
      // WORKER-UNIFY-ONE-DOOR — a cell spawn takes the cell's lease first: a lease-held / umbrella cell never starts a process.
      if (request.cellId && opts.door) {
        const claim = safeDoor(() => opts.door!.claim(request, brainId), { ok: true } as const);
        if (!claim.ok) return { ok: false, refused: `${target} spawn: ${claim.detail}`, selection };
      }
      // The fleet is the common door, including launches which bypass fleet-batch. Only
      // invent paperwork when the caller did not already bring it. A ledger outage
      // must not prevent development; record the failure on the worker instead.
      let supply: { requisitionId?: string; supplyReceiptId?: string; supplyReceiptMissing?: string } = {};
      const suppliedReceipt = request.params?.supplyReceiptId;
      const suppliedReq = request.params?.requisitionId;
      if (typeof suppliedReceipt === 'string' || typeof suppliedReq === 'string') {
        supply = { ...(typeof suppliedReq === 'string' ? { requisitionId: suppliedReq } : {}), ...(typeof suppliedReceipt === 'string' ? { supplyReceiptId: suppliedReceipt } : {}) };
      } else {
        try {
          const contracts = loadSupplyContracts();
          const goalId = typeof request.params?.goalId === 'string' ? request.params.goalId : `fleet-${crypto.randomUUID()}`;
          const req = requisitionFromGoalContract({ goalId, requester: request.owner }, contracts);
          const decision = issueSupplyReceipt(req, contracts);
          if (decision.status !== 'issued') throw new Error(decision.reason);
          const receipt = decision.receipt;
          appendSupplyLedgerRow(supplyLedgerPath(), () => ({ kind: 'receipt', at: receipt.issuedAt, requisitionId: receipt.requisitionId, receiptId: receipt.receiptId, goalId: receipt.goalId, workKind: receipt.workKind, body: receipt.body, brain: receipt.brain, estimatedCalls: receipt.estimatedCalls, estimatedTokens: receipt.estimatedTokens, estimatedCostUsd: receipt.estimatedCostUsd }));
          supply = { requisitionId: receipt.requisitionId, supplyReceiptId: receipt.receiptId };
        } catch (error) {
          supply = { supplyReceiptMissing: error instanceof Error ? error.message : String(error) };
        }
      }
      request = { ...request, params: { ...request.params, ...supply } };
      // The first start can precede registration. Later turns must never update a reused id.
      let pid: number | undefined;
      let registered: WorkerRow | undefined;
      const onPid = (next: number) => {
        if (!Number.isSafeInteger(next) || next <= 0) return;
        pid = next;
        const row = registered;
        if (row) ledger(() => opts.store.recordWorkerPid(row.id, row.generation, next));
      };
      const sharedStart = driver.id === 'subagent' ? { rss: process.memoryUsage().rss, cpu: process.cpuUsage() } : undefined;
      let spawned: FleetDriverSpawned;
      try {
        spawned = await driver.spawn(request, dp, emit, policy, onPid);
      } catch (error) {
        if (request.cellId && opts.door) safeDoor(() => opts.door!.release(request), undefined);
        if (request.parent) ledger(() => {
          const failed = opts.store.registerWorker({
            id: `failed:${crypto.randomUUID()}`, kind: dp.contractKind, parent: request.parent,
            owner: request.owner, goal: request.goal, capabilities: { driver: dp.id },
          });
          opts.store.setActualState(failed.id, 'failed');
        });
        return { ok: false, refused: `${target} spawn: ${error instanceof Error ? error.message : String(error)}`, selection };
      }
      const existing = opts.store.getWorker(spawned.registryId);
      const adopted = spawned.adopt && existing !== undefined;
      if (!adopted) {
        try {
          registered = opts.store.registerWorker({
            id: spawned.registryId,
            kind: dp.contractKind,
            ...(request.goal ? { goal: request.goal } : {}),
            ...(request.command ? { command: request.command } : {}),
            ...(request.parent ? { parent: request.parent } : {}),
            owner: request.owner,
            ...(request.budget ? { budget: request.budget } : {}),
            ...(request.isolation ? { isolation: request.isolation } : {}),
            ...(spawned.paneId ? { paneId: spawned.paneId } : {}),
            bindings: dp.receives,
            capabilities: {
              ...(pid ? { pid } : {}),
              operations: dp.operations,
              fleet: { driver: dp.id, ref: spawned.ref },
              ...supply,
              ...(request.cellId ? { cellId: request.cellId } : {}),
              ...(selection ? { selection } : {}),
              // the brain this worker was opened with — profile.ts registryProfile classifies it (an adopted els row carries
              // the pane's observed model instead; the fleet never writes another writer's row).
              ...(typeof model === 'string' ? { model } : {}),
            },
          });
        } catch (error) {
          // no registry row = no supervision: the worker is stopped rather than left running unseen.
          await driver.stop(spawned.ref, 'registry refused the worker').catch(() => undefined);
          return { ok: false, refused: `${target} spawn: registry refused ${spawned.registryId}: ${error instanceof Error ? error.message : String(error)}`, selection };
        }
      }
      const b: Binding = { workerId: spawned.registryId, driver, policy: dp, ref: spawned.ref, adopted, log: [], lastState: adopted ? existing!.actualState : 'working', result: null,
        startedAtMs: now().getTime(), endedAtMs: null, lastRss: null, peakRss: sharedStart && Number.isFinite(sharedStart.rss) && sharedStart.rss >= 0 ? sharedStart.rss : null, cleanup: null, cleaning: null };
      ledger(() => {
        b.sharedStart = sharedStart;
        b.costPid = driver.id === 'child-harness' ? pid : undefined;
        if (driver.id === 'child-harness') b.group = () => pid;
        b.cost = bodyCostRecorder({ id: b.workerId, kind: driver.id, verb: 'work', platform: process.platform,
          brain: brainId ?? 'unknown', hostClass: process.arch, coverage: sharedStart ? 'shared-increment' : driver.rss ? 'process-tree' : 'unmeasured' }, { now: () => now().getTime() });
      });
      bindings.set(b.workerId, b);
      // RSS is sampled here and on every observe · collect · stop — the batch polls collect each poll_ms,
      // so the peak follows that cadence with no resident timer of its own (SETINTERVAL ratchet).
      if (driver.rss) await sample(b);
      binding = b;
      if (!adopted) record(b, { kind: 'state', state: 'working', message: selection ? `selected: ${selection.reason}` : `spawned by ${request.owner}` });
      for (const event of pending.splice(0)) record(b, event);
      if (request.cellId && opts.door) safeDoor(() => opts.door!.bind(request, b.workerId, brainId), undefined);
      return { ok: true, workerId: b.workerId, driver: dp.id, selection };
    },

    observe(workerId, sinceSeq = 0) {
      const b = bound(workerId);
      if (!b) return { refused: refusalLine(policy, 'unknown-worker', { id: workerId }) };
      const state = currentState(b);
      const events = b.log.filter((r) => r.seq > sinceSeq).slice(-policy.observeMaxEvents);
      return { workerId, driver: b.driver.id, state, events, lastSeq: b.log.length };
    },

    async send(workerId, envelope) {
      const b = gate(workerId, 'send');
      if ('refused' in b) return { ok: false, refused: b.refused };
      const result = await run(b, 'send', () => b.driver.send!(b.ref, envelope));
      if (result.ok) ledger(() => opts.store.appendEvent({ workerId, type: 'steer' }));
      return result;
    },

    async steer(workerId, input) {
      const b = gate(workerId, 'steer');
      if ('refused' in b) return { ok: false, refused: b.refused };
      const result = await run(b, 'steer', () => b.driver.steer!(b.ref, input));
      if (result.ok) ledger(() => opts.store.appendEvent({ workerId, type: 'steer' }));
      return result;
    },

    bodyGroup: workerId => bound(workerId)?.group?.() ?? null,
    bodyFolder: workerId => { const b = bound(workerId); return b?.driver.folder?.(b.ref) ?? null; },

    async bodyMb(workerId) {
      const b = bound(workerId);
      if (!b) return null;
      if (b.sharedStart) { const folder = b.driver.folder?.(b.ref), held = folder ? (opts.folderGib ?? folderUsage)(folder) : null; return held && held.gib * 1024; }
      const tree = b.costPid ? treeBodyUsage(b.costPid)?.gib : null;
      return tree != null ? tree * 1024 : b.lastRss === null ? null : b.lastRss / 1024 ** 2;
    },

    async collect(workerId) {
      const b = gate(workerId, 'collect');
      if ('refused' in b) return { refused: b.refused };
      await sample(b);
      let got: FleetDriverCollect;
      try { got = await b.driver.collect(b.ref, b.policy, currentState(b)); }
      catch (error) { return { refused: `${b.driver.id} collect: ${error instanceof Error ? error.message : String(error)}` }; }
      if (got.result && !b.result) record(b, { kind: 'result', ok: got.result.ok, summary: got.result.summary });
      const state = currentState(b);
      const final = terminal(state);
      const cleanup = final ? await finish(b) : null;
      const measurement = final && b.endedAtMs !== null ? {
        driver: b.driver.id, rss_mb: b.peakRss === null ? null : b.peakRss / (1024 ** 2),
        minutes: Math.max(0, b.endedAtMs - b.startedAtMs) / 60_000,
        ...(b.peakParts ? { body_mb: b.peakParts.body / (1024 ** 2), check_mb: b.peakParts.check / (1024 ** 2) } : {}),
        source: b.peakRss === null ? 'unmeasured' : b.driver.id === 'subagent' ? 'shared process' : `${b.driver.id} driver rss`,
      } : undefined;
      const residence = final ? bodyResidence(b.driver.id, workerId, b.driver.residence?.(b.ref)) : undefined;
      return { workerId, state, final, ...(residence ? { residence } : {}), result: b.result ? { ...got.result, ...b.result } : null, tail: got.tail ?? null, cleanup, ...(got.graph ? { graph: got.graph } : {}), ...(got.phaseTimings ? { phaseTimings: got.phaseTimings } : {}), ...(measurement ? { measurement } : {}) };
    },

    async stop(workerId, reason) {
      const b = gate(workerId, 'stop');
      if ('refused' in b) return { ok: false, refused: b.refused };
      await sample(b);
      const result = await run(b, 'stop', () => b.driver.stop(b.ref, reason));
      if (result.ok) {
        if (!b.adopted && reason.includes('wallclock-cap')) record(b, { kind: 'output', stream: 'stdout', text: `worker stopped: ${reason}\n` });
        ledger(() => opts.store.appendEvent({ workerId, type: 'stopped' }));
        if (!b.adopted && !terminal(b.lastState ?? 'working')) record(b, { kind: 'state', state: 'failed', message: `stopped: ${reason}` });
        const cleanup = await finish(b);
        if (cleanup && cleanup.left.length > 0) return { ok: true, detail: `${result.detail} · cleanup left ${cleanup.left.map((l) => `${l.path} (${l.reason})`).join(' · ')}` };
        if (cleanup) return { ok: true, detail: `${result.detail} · cleanup: salvaged ${cleanup.salvaged.length} · removed ${cleanup.removed.length}` };
      }
      return result;
    },

    list() {
      return [...bindings.values()].map((b) => ({ workerId: b.workerId, driver: b.driver.id, state: currentState(b) }));
    },
  };
}
