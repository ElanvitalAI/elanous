// WORK-LIMITS: the time floors every body shares. Why one file: graphs/policies/work-limits.yaml.
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir, loadOpsRegistry, withOpsValues } from '../kit/ops-values/reader.js';
import { debug } from '../debug/log.js';
import { capsulePushValues } from './capsule-push-values.js';

const FILE = 'work-limits.yaml';
export const WORK_LIMITS_ENV = 'ELANOUS_WORK_LIMITS';
export const WORK_LIMIT_KEYS = ['body_wall_min', 'command_default_sec', 'command_max_sec', 'command_silent_sec', 'batch_long_percent', 'batch_memory_floor_mb'] as const;
export type WorkLimitKey = typeof WORK_LIMIT_KEYS[number];
export type WorkLimits = Readonly<Partial<Record<WorkLimitKey, number>>>;

type Env = Readonly<Record<string, string | undefined>>;

/** Whole numbers inside the registered range; anything else is dropped, so a bad value never becomes a limit. */
function valid(raw: unknown): WorkLimits {
  const doc = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const { reg, error } = loadOpsRegistry();
  if (!reg && error && !error.startsWith('ENOENT:')) throw new Error(`ops-values registry: ${error}`);
  const rules = reg?.keys ?? [];
  return Object.fromEntries(WORK_LIMIT_KEYS.flatMap(key => {
    const value = doc[key], rule = rules.find(r => r.pattern === `${FILE}#${key}`);
    return rule && typeof value === 'number' && Number.isInteger(value) && value >= (rule.min ?? 1) && value <= (rule.max ?? Infinity) ? [[key, value]] : [];
  }));
}

function sent(env: Env): WorkLimits | null {
  const text = env[WORK_LIMITS_ENV];
  if (!text) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return {}; }
  return valid(parsed);
}

/** The values in force here: this host's YAML and ledger, then what the launcher sent. */
export function workLimits(env: Env = process.env, stateRoot?: string): WorkLimits {
  let own: WorkLimits = {};
  try { own = valid(withOpsValues(FILE, parse(readFileSync(join(policiesDir(), FILE), 'utf8')), stateRoot ? { stateRoot } : {})); }
  catch (e) { if (e instanceof Error && e.message.startsWith('ops-values registry:')) throw e; /* readers keep their own numbers */ }
  return { ...own, ...sent(env) };
}

/** What a launcher adds to the environment of a body on another host. Empty when no value is set. */
export function workLimitsEnv(limits: WorkLimits = workLimits(), stateRoot?: string): Record<string, string> {
  return { [WORK_LIMITS_ENV]: JSON.stringify({ ...limits, foreign_pr: capsulePushValues(stateRoot) }) };
}

/** The same for a body that takes its goal from the spot queue: one field of the step, because no shell exports anything there. */
export function workLimitsStep(): { workLimits?: string } {
  const text = workLimitsEnv()[WORK_LIMITS_ENV];
  return text ? { workLimits: text } : {};
}

/** A reader's own number, raised to the shared floor. */
export const atLeast = (own: number, key: WorkLimitKey, limits: WorkLimits = workLimits()): number => Math.max(own, limits[key] ?? 0);

/** How long the implementing child of a harness run may work: a little less than the body, so its result is still collected. */
export function implementWallSec(own: number, limits: WorkLimits = workLimits()): number {
  return Math.max(own, (limits.body_wall_min ?? 0) * 60 - 300);
}

/** A body's start record: the values in force in its own environment, next to what its launcher sent. A sent value that did not arrive
 *  whole is an error row (`mismatch`), because a value everyone believes was changed would otherwise still be the old one. */
export function logWorkLimits(body: string, env: Env = process.env, launcher: Env = env): WorkLimits {
  const limits = workLimits(env), text = launcher[WORK_LIMITS_ENV];
  let asked: Record<string, unknown> | string = {};
  if (text) try { asked = JSON.parse(text) as Record<string, unknown>; } catch { asked = text; }
  const lost = typeof asked === 'string' ? ['unreadable'] : Object.entries(asked).filter(([key, value]) => limits[key as WorkLimitKey] !== value).map(([key]) => key);
  debug.log('worker.limits', lost.length ? 'mismatch' : 'received', { body, ...limits, from: text ? 'launcher' : 'host', ...(lost.length ? { sent: asked, lost } : {}) },
    lost.length ? { level: 'error' } : undefined);
  return limits;
}
