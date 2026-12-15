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
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { BINDING_KINDS, isWorkerKind, type BindingKind, type WorkerKind, type WorkerRow } from '../nexus/worker-registry/types.js';
import {
  WORKER_OPERATIONS,
  WORKER_TERMINAL_STATES,
  type MessageEnvelope,
  type WorkerIsolation,
  type WorkerOperation,
  type WorkerOwnEvent,
  type WorkerState,
} from './contract.js';

// ---------- policy (graphs/policies/worker-fleet.yaml) ----------

export interface FleetDriverPolicy {
  readonly id: string;
  readonly label: string;
  readonly contractKind: WorkerKind;
  readonly receives: readonly BindingKind[];
  readonly operations: readonly WorkerOperation[];
  readonly collectTailLines: number;
  readonly startupRestart?: { readonly runtime: string; readonly exitLineSuffix: string; readonly maxRestarts: number };
  readonly defaultRuntime: string | null;
  readonly runtimes: Readonly<Record<string, readonly string[]>>;
  /** CHILD-HARNESS-ELN-MODEL-ARGV: runtimes whose brain rides the child env (ELANOUS_LLM_MODEL) instead of an argv {model} slot —
   *  the door's brain pick treats them the same as an argv slot (a named-brain runtime with no params.model takes the door's brain).
   *  Optional: a driver with no such runtime (or a hand-written literal) leaves it unset. */
  readonly modelEnvRuntimes?: readonly string[];
  /** Measured cost per capsule — null = not measured yet (CAPSULE-LADDER-RAM-PER-RESULT cost table). */
  readonly cost: { readonly rssMb: number | null; readonly minutes: number | null; readonly source: string };
  /** child-harness: capsule worktrees and salvage patches, relative to the repo the capsule works in. */
  readonly workspaceDir: string | null;
  readonly salvageDir: string | null;
}

export interface WorkerFleetPolicy {
  /** Cheapest first (WORKER-UNIFY §18-1). */
  readonly ladder: readonly string[];
  readonly drivers: Readonly<Record<string, FleetDriverPolicy>>;
  readonly refusals: Readonly<Record<string, string>>;
  readonly observeMaxEvents: number;
  readonly brief?: { readonly verifyHow: string };
}

export const workerFleetPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'worker-fleet.yaml');

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const measured = (v: unknown): number | null | undefined => (v === null ? null : typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const relDir = (v: unknown): string | null => (typeof v === 'string' && v.trim() && !v.startsWith('/') && !v.split('/').includes('..') ? v : null);

/** Parse the policy. An invalid file is an error with every problem listed — the fleet never runs on a guessed table. */
export function parseWorkerFleetPolicy(text: string): { policy: WorkerFleetPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let raw: Record<string, unknown> = {};
  try {
    const v = parseYaml(text) as unknown;
    if (v && typeof v === 'object') raw = v as Record<string, unknown>;
    else errors.push('worker-fleet policy: not a mapping');
  } catch (error) {
    errors.push(`worker-fleet policy: ${error instanceof Error ? error.message : String(error)}`);
  }
  const drivers: Record<string, FleetDriverPolicy> = {};
  const rawDrivers = raw.drivers && typeof raw.drivers === 'object' ? (raw.drivers as Record<string, unknown>) : {};
  for (const [id, value] of Object.entries(rawDrivers)) {
    const d = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const kind = typeof d.contract_kind === 'string' ? d.contract_kind : '';
    if (!isWorkerKind(kind)) errors.push(`drivers.${id}.contract_kind: ${kind || '(missing)'} is not a registry kind`);
    const receives = strings(d.receives);
    for (const b of receives) if (!(BINDING_KINDS as readonly string[]).includes(b)) errors.push(`drivers.${id}.receives: unknown binding ${b}`);
    const operations = strings(d.operations);
    for (const op of operations) if (!(WORKER_OPERATIONS as readonly string[]).includes(op)) errors.push(`drivers.${id}.operations: unknown operation ${op}`);
    if (!operations.includes('spawn') || !operations.includes('stop')) errors.push(`drivers.${id}.operations: spawn and stop are required`);
    const tail = count(d.collect_tail_lines);
    if (tail === null) errors.push(`drivers.${id}.collect_tail_lines: a positive integer is required`);
    const runtimes: Record<string, readonly string[]> = {};
    if (d.runtimes && typeof d.runtimes === 'object') {
      for (const [name, argv] of Object.entries(d.runtimes as Record<string, unknown>)) {
        const list = strings(argv);
        if (list.length === 0) errors.push(`drivers.${id}.runtimes.${name}: an argv list is required`);
        runtimes[name] = list;
      }
    }
    const defaultRuntime = typeof d.default_runtime === 'string' ? d.default_runtime : null;
    if (defaultRuntime !== null && !runtimes[defaultRuntime]) errors.push(`drivers.${id}.default_runtime: ${defaultRuntime} is not in runtimes`);
    const modelEnvRuntimes = strings(d.model_env).filter((r) => {
      if (runtimes[r]) return true;
      errors.push(`drivers.${id}.model_env: ${r} is not in runtimes`);
      return false;
    });
    const restart = d.startup_restart as Record<string, unknown> | undefined;
    let startupRestart: FleetDriverPolicy['startupRestart'];
    if (restart !== undefined) {
      const runtime = restart?.runtime;
      const exitLineSuffix = restart?.exit_line_suffix;
      const maxRestarts = count(restart?.max_restarts);
      if (typeof runtime !== 'string' || !Object.hasOwn(runtimes, runtime)
        || typeof exitLineSuffix !== 'string' || !exitLineSuffix.trim() || maxRestarts === null) {
        errors.push(`drivers.${id}.startup_restart: requires a known runtime, exit line suffix and positive restart limit`);
      } else {
        startupRestart = { runtime, exitLineSuffix, maxRestarts };
      }
    }
    const c = (d.cost && typeof d.cost === 'object' ? d.cost : {}) as Record<string, unknown>;
    const rssMb = measured(c.rss_mb);
    const minutes = measured(c.minutes);
    if (rssMb === undefined) errors.push(`drivers.${id}.cost.rss_mb: a number ≥ 0 or null is required`);
    if (minutes === undefined) errors.push(`drivers.${id}.cost.minutes: a number ≥ 0 or null is required`);
    if (typeof c.source !== 'string' || !c.source.trim()) errors.push(`drivers.${id}.cost.source: required (where the number came from)`);
    const workspaceDir = d.workspace_dir === undefined ? null : relDir(d.workspace_dir);
    const salvageDir = d.salvage_dir === undefined ? null : relDir(d.salvage_dir);
    if (d.workspace_dir !== undefined && workspaceDir === null) errors.push(`drivers.${id}.workspace_dir: a relative path without ..`);
    if (d.salvage_dir !== undefined && salvageDir === null) errors.push(`drivers.${id}.salvage_dir: a relative path without ..`);
    drivers[id] = {
      id,
      label: typeof d.label === 'string' ? d.label : id,
      contractKind: kind as WorkerKind,
      receives: receives as BindingKind[],
      operations: operations as WorkerOperation[],
      collectTailLines: tail ?? 0,
      ...(startupRestart ? { startupRestart } : {}),
      defaultRuntime,
      runtimes,
      modelEnvRuntimes,
      cost: { rssMb: rssMb ?? null, minutes: minutes ?? null, source: typeof c.source === 'string' ? c.source : '' },
      workspaceDir,
      salvageDir,
    };
  }
  if (Object.keys(drivers).length === 0) errors.push('worker-fleet policy: drivers is empty');
  const ladder = strings(raw.ladder);
  if (ladder.length === 0) errors.push('ladder: a list of driver ids is required');
  for (const id of ladder) if (!drivers[id]) errors.push(`ladder: ${id} is not a driver`);
  for (const id of Object.keys(drivers)) if (!ladder.includes(id)) errors.push(`ladder: driver ${id} is missing`);
  const refusals: Record<string, string> = {};
  if (raw.refusals && typeof raw.refusals === 'object') {
    for (const [k, v] of Object.entries(raw.refusals as Record<string, unknown>)) if (typeof v === 'string') refusals[k] = v;
  }
  for (const key of ['unsupported', 'auto-without-selector', 'unknown-driver', 'unknown-worker', 'terminal', 'no-candidate']) {
    if (!refusals[key]) errors.push(`refusals.${key}: required`);
  }
  const observe = (raw.observe && typeof raw.observe === 'object' ? raw.observe : {}) as Record<string, unknown>;
  const maxEvents = count(observe.max_events);
  if (maxEvents === null) errors.push('observe.max_events: a positive integer is required');
  const brief = (raw.brief && typeof raw.brief === 'object' ? raw.brief : {}) as Record<string, unknown>;
  const verifyHow = typeof brief.verify_how === 'string' ? brief.verify_how : '';
  if (!verifyHow.trim()) errors.push('brief.verify_how: a non-empty string is required');
  return errors.length > 0 ? { policy: null, errors } : { policy: { ladder, drivers, refusals, observeMaxEvents: maxEvents!, brief: { verifyHow } }, errors };
}

export function loadWorkerFleetPolicy(path = workerFleetPolicyPath()): WorkerFleetPolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const parsed = parseWorkerFleetPolicy(readFileSync(path, 'utf8'));
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** A model id as a worker runs it (provider/model · acp `claude:…`/`agy:…` · `[1m]` suffix) — the same shape els/http.ts accepts
 *  for a pane's model. Never free text: it lands in an argv and in the registry row. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,127}$/; // not-policy: syntax shape of an id, not a routing rule

/** params.model → the brain id · null = none given · `{ bad }` = given but not a model id. */
export function spawnModel(params: Readonly<Record<string, unknown>> | undefined): string | null | { readonly bad: string } {
  const v = params?.model;
  if (v === undefined || v === null) return null;
  return typeof v === 'string' && MODEL_ID.test(v) ? v : { bad: typeof v === 'string' ? v : typeof v };
}

/** A runtime argv with its {goal} / {model} slots filled. A slot with no value throws — the fleet refuses before this. */
export function fillRuntimeArgv(argv: readonly string[], values: { readonly goal?: string; readonly model?: string | null }): string[] {
  return argv.map((a) => a.replace(/\{(goal|model)\}/g, (slot, name: 'goal' | 'model') => {
    const v = values[name];
    if (typeof v !== 'string' || !v) throw new Error(`runtime argv slot ${slot} has no value`);
    return v;
  }));
}

/** Fill a refusal line's {placeholders}. */
export function refusalLine(policy: WorkerFleetPolicy, key: string, vars: Readonly<Record<string, string>>): string {
  const template = policy.refusals[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? `{${name}}`);
}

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

export interface FleetDriverCollect {
  readonly phaseTimings?: CapsulePhaseTimings;
  readonly graph?: FleetGraphCollect;
  readonly tail?: string;
  readonly result?: { readonly ok: boolean; readonly summary: string; readonly outputPr?: string };
}

/** One worker family. Optional operations are the ones the policy may leave out; the fleet refuses before calling. */
export interface FleetDriver {
  readonly id: string;
  spawn(input: FleetSpawnInput, policy: FleetDriverPolicy, emit: (event: WorkerOwnEvent) => void, fleetPolicy?: WorkerFleetPolicy): Promise<FleetDriverSpawned>;
  send?(ref: string, envelope: MessageEnvelope): Promise<string>;
  steer?(ref: string, input: string): Promise<string>;
  /** `state` = the registry row's state now (a driver whose rows els writes reads its outcome from it). */
  collect(ref: string, policy: FleetDriverPolicy, state: WorkerState): Promise<FleetDriverCollect>;
  stop(ref: string, reason: string): Promise<string>;
  /** A registry row another writer owns that this driver answers for (hand: the els pane row) → its ref, else null. */
  adoptRow?(row: WorkerRow): string | null;
  /** The capsule's last stage after it ended (WORKER-UNIFY §18-3): salvage what has no remote, then remove its workspace. */
  cleanup?(ref: string, policy: FleetDriverPolicy): Promise<FleetCleanup>;
  /** Resident memory of the capsule now (bytes) · null = not measurable (in-process subagent: shared with the parent). */
  rss?(ref: string): Promise<number | null>;
}

/** What the capsule's cleanup did. `left` non-empty = it could not clean (the KPI «worktrees left per capsule»). */
export interface FleetCleanup {
  readonly salvaged: readonly string[];
  readonly removed: readonly string[];
  readonly left: readonly { readonly path: string; readonly reason: string }[];
  /** Worktrees kept ON PURPOSE for autopsy (ELAN-WORKDIR-CONTRACT · a body that failed by itself) — not residue, swept after max age. */
  readonly kept?: readonly { readonly path: string; readonly reason: string }[];
}

// ---------- fleet ----------

export type FleetTarget = string | 'auto';

export interface FleetSpawnRequest extends FleetSpawnInput {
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

/** Cheapest allowed driver: the first candidate on the ladder, unless a later candidate has a lower MEASURED rss than it
 *  (both measured). Unmeasured costs never count as cheap. */
export function pickByCost(policy: WorkerFleetPolicy, candidates: readonly string[]): { target: string; reason: string } | null {
  const onLadder = policy.ladder.filter((id) => candidates.includes(id));
  if (onLadder.length === 0) return null;
  let best = onLadder[0]!;
  for (const id of onLadder.slice(1)) {
    const a = policy.drivers[best]!.cost.rssMb;
    const b = policy.drivers[id]!.cost.rssMb;
    if (a !== null && b !== null && b < a) best = id;
  }
  const rss = policy.drivers[best]!.cost.rssMb;
  return { target: best, reason: `ladder pick ${best} of [${onLadder.join(' · ')}] (rss ${rss === null ? 'unmeasured' : `${rss}MB`})` };
}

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
  readonly result: { readonly ok: boolean; readonly summary: string; readonly outputPr?: string } | null;
  readonly tail: string | null;
  /** Set once the capsule ended and its cleanup ran (null = still running or the driver has no workspace). */
  readonly cleanup: FleetCleanup | null;
  readonly measurement?: { readonly driver: string; readonly rss_mb: number | null; readonly minutes: number; readonly source: string };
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
  /** Registry rows this fleet answers for — the supervisor's target list. */
  list(): readonly { readonly workerId: string; readonly driver: string; readonly state: WorkerState }[];
  /** Registry writes that failed (the worker still runs; the count is the observation). */
  readonly ledgerErrors: number;
  /** KPI rows for the capsules this fleet ran — `landings` comes from the landing ledger. */
  kpi(input: { readonly landings: number }): FleetKpi;
}

export interface WorkerFleetOpts {
  readonly store: WorkerRegistryStore;
  readonly drivers: readonly FleetDriver[];
  readonly policy?: WorkerFleetPolicy;
  readonly select?: FleetSelect;
  readonly now?: () => Date;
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

export function normalizeWorkerFleetPolicy(policy?: WorkerFleetPolicy, path?: string): WorkerFleetPolicy {
  if (!policy) return loadWorkerFleetPolicy(path);
  return policy.brief ? policy : { ...policy, brief: loadWorkerFleetPolicy(path).brief };
}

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
    if (!b.driver.rss || b.endedAtMs !== null) return;
    try {
      const v = await b.driver.rss(b.ref);
      if (v === null || !Number.isFinite(v) || v < 0) return;
      b.lastRss = v;
      b.peakRss = Math.max(b.peakRss ?? 0, v);
    } catch { /* unmeasured this time */ }
  };

  /** The capsule ended: stamp the end once and run its cleanup once (collect → salvage → remove · §18-3). */
  const finish = (b: Binding): Promise<FleetCleanup | null> => {
    if (b.endedAtMs === null) b.endedAtMs = now().getTime();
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
      let spawned: FleetDriverSpawned;
      try {
        spawned = await driver.spawn(request, dp, emit, policy);
      } catch (error) {
        if (request.cellId && opts.door) safeDoor(() => opts.door!.release(request), undefined);
        return { ok: false, refused: `${target} spawn: ${error instanceof Error ? error.message : String(error)}`, selection };
      }
      const existing = opts.store.getWorker(spawned.registryId);
      const adopted = spawned.adopt && existing !== undefined;
      if (!adopted) {
        try {
          opts.store.registerWorker({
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
              operations: dp.operations,
              fleet: { driver: dp.id, ref: spawned.ref },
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
        startedAtMs: now().getTime(), endedAtMs: null, lastRss: null, peakRss: null, cleanup: null, cleaning: null };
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
        source: b.peakRss === null ? 'unmeasured' : `${b.driver.id} driver rss`,
      } : undefined;
      return { workerId, state, final, result: b.result && got.result?.outputPr ? { ...b.result, outputPr: got.result.outputPr } : b.result, tail: got.tail ?? null, cleanup, ...(got.graph ? { graph: got.graph } : {}), ...(got.phaseTimings ? { phaseTimings: got.phaseTimings } : {}), ...(measurement ? { measurement } : {}) };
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
