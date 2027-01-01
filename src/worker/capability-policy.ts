// CAPSULE-RUN-TO-COMPLETION · WORKER-CAPABILITY-PARITY (WORKER-UNIFY §19-3 rule 3) — the turn / tool-round / continuation
// limits of every capsule body come from graphs/policies/worker-capability.yaml, never from a code constant. One loader,
// read once per process (the file ships with the install under graphs/).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** When repeated calls count as a loop. See no-progress-guard.ts. */
export interface NoProgressRule {
  readonly calls: number;
  readonly minutes: number;
  readonly waitingMinutes: number;
  readonly slowCallSec: number;
  readonly refusals: number;
  readonly lookEvery: number;
}

/** A count of `null` in the file is no limit (Infinity). */
export interface WorkerCapabilityPolicy {
  readonly subagent: {
    readonly defaultMaxTurns: number;
    readonly maxTurnsCeiling: number;
    readonly continueInsideCap: number;
    readonly budgetMinutesCeiling: number;
  };
  readonly mission: {
    readonly headlessMaxTurns: number;
    readonly headlessContinueCap: number;
    readonly defaultMaxRounds: number;
    readonly stuckRounds: number;
  };
  readonly noProgress: NoProgressRule;
}

export const workerCapabilityPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  resolve(repoRoot, 'graphs/policies/worker-capability.yaml');

function int(value: unknown, field: string, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new Error(`worker-capability policy: ${field} must be an integer ≥ ${min}`);
  }
  return value;
}

/** `null` = no limit. A missing key is still an error. */
const count = (value: unknown, field: string): number => value === null ? Infinity : int(value, field, 1);

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`worker-capability policy: ${field} must be a map`);
  return value as Record<string, unknown>;
}

export function parseWorkerCapabilityPolicy(text: string): WorkerCapabilityPolicy {
  const root = record(parseYaml(text), 'root');
  const sub = record(root.subagent, 'subagent');
  const mission = record(root.mission, 'mission');
  const defaultMaxTurns = count(sub.default_max_turns, 'subagent.default_max_turns');
  const maxTurnsCeiling = count(sub.max_turns_ceiling, 'subagent.max_turns_ceiling');
  if (defaultMaxTurns > maxTurnsCeiling) throw new Error('worker-capability policy: subagent.default_max_turns exceeds max_turns_ceiling');
  const loop = record(root.no_progress, 'no_progress');
  if (Number(loop.look_every) > Number(loop.refusals)) throw new Error('worker-capability policy: no_progress.look_every exceeds refusals: no repeated call would ever be run again');
  return {
    subagent: {
      defaultMaxTurns,
      maxTurnsCeiling,
      continueInsideCap: int(sub.continue_inside_cap, 'subagent.continue_inside_cap', 0),
      budgetMinutesCeiling: int(sub.budget_minutes_ceiling, 'subagent.budget_minutes_ceiling', 1),
    },
    mission: {
      headlessMaxTurns: count(mission.headless_max_turns, 'mission.headless_max_turns'),
      headlessContinueCap: int(mission.headless_continue_cap, 'mission.headless_continue_cap', 0),
      defaultMaxRounds: count(mission.default_max_rounds, 'mission.default_max_rounds'),
      stuckRounds: int(mission.stuck_rounds, 'mission.stuck_rounds', 1),
    },
    noProgress: {
      calls: int(loop.calls, 'no_progress.calls', 1),
      minutes: int(loop.minutes, 'no_progress.minutes', 0),
      waitingMinutes: int(loop.waiting_minutes, 'no_progress.waiting_minutes', 1),
      slowCallSec: int(loop.slow_call_sec, 'no_progress.slow_call_sec', 1),
      refusals: int(loop.refusals, 'no_progress.refusals', 1),
      lookEvery: int(loop.look_every, 'no_progress.look_every', 2),
    },
  };
}

let cached: WorkerCapabilityPolicy | null = null;

/** The shipped policy (cached). A missing or broken file throws — a silent fallback would be a hidden code constant. */
export function loadWorkerCapabilityPolicy(path = workerCapabilityPolicyPath()): WorkerCapabilityPolicy {
  const isDefault = path === workerCapabilityPolicyPath();
  if (isDefault && cached) return cached;
  if (!existsSync(path)) throw new Error(`worker-capability policy missing: ${path}`);
  const policy = parseWorkerCapabilityPolicy(readFileSync(path, 'utf8'));
  if (isDefault) cached = policy;
  return policy;
}
