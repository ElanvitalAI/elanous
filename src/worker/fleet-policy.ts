import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { BINDING_KINDS, isWorkerKind, type BindingKind, type WorkerKind } from '../nexus/worker-registry/types.js';
import { WORKER_OPERATIONS, type WorkerOperation } from './contract.js';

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

export function normalizeWorkerFleetPolicy(policy?: WorkerFleetPolicy, path?: string): WorkerFleetPolicy {
  if (!policy) return loadWorkerFleetPolicy(path);
  return policy.brief ? policy : { ...policy, brief: loadWorkerFleetPolicy(path).brief };
}

/** Fill a refusal line's {placeholders}. */
export function refusalLine(policy: WorkerFleetPolicy, key: string, vars: Readonly<Record<string, string>>): string {
  const template = policy.refusals[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? `{${name}}`);
}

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
