import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import type { LogLevel } from '../mss/logging/record.js';

export const GRAPH_OBS_CATEGORIES = Object.freeze([
  'graph.publish',
  'graph.design',
  'graph.loop',
  'plugin.bundle',
] as const);

export type GraphObsCategory = typeof GRAPH_OBS_CATEGORIES[number];

export interface GraphObsCategoriesPolicy {
  readonly version: number;
  readonly categories: Readonly<Record<GraphObsCategory, readonly string[]>>;
}

export interface EmitGraphObsOptions {
  readonly level?: LogLevel;
  readonly policy?: GraphObsCategoriesPolicy;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-obs-categories.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function isGraphObsCategory(value: string): value is GraphObsCategory {
  return (GRAPH_OBS_CATEGORIES as readonly string[]).includes(value);
}

export function parseGraphObsCategoriesPolicy(raw: unknown): GraphObsCategoriesPolicy {
  const doc = asRecord(raw);
  if (!doc || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0) {
    throw new Error('graph-obs-categories policy invalid version');
  }
  const rawCats = asRecord(doc.categories);
  if (!rawCats) {
    throw new Error('graph-obs-categories policy missing categories map');
  }
  const categories = {} as Record<GraphObsCategory, readonly string[]>;
  for (const cat of GRAPH_OBS_CATEGORIES) {
    const events = rawCats[cat];
    if (
      !Array.isArray(events)
      || events.length === 0
      || !events.every((item) => typeof item === 'string' && item.trim().length > 0)
    ) {
      throw new Error(`graph-obs-categories policy invalid event list for ${cat}`);
    }
    categories[cat] = Object.freeze(events.map((item) => item.trim()));
  }
  return Object.freeze({
    version: doc.version,
    categories: Object.freeze(categories),
  });
}

let cachedPolicy: GraphObsCategoriesPolicy | undefined;

export function loadGraphObsCategoriesPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): GraphObsCategoriesPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseGraphObsCategoriesPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

export function isAllowedGraphObsEvent(
  category: GraphObsCategory,
  event: string,
  policy: GraphObsCategoriesPolicy = loadGraphObsCategoriesPolicy(),
): boolean {
  const allowed = policy.categories[category];
  return Array.isArray(allowed) && allowed.includes(event);
}

/**
 * Emit a validated structured observation record under one of the four declared
 * graph-runner lifecycle categories (`graph.publish`, `graph.design`,
 * `graph.loop`, `plugin.bundle`). Fails closed on undeclared categories/events.
 */
export function emitGraphObsEvent(
  category: GraphObsCategory,
  event: string,
  data?: Readonly<Record<string, unknown>>,
  options: EmitGraphObsOptions = {},
): void {
  const policy = options.policy ?? loadGraphObsCategoriesPolicy();
  if (!isGraphObsCategory(category)) {
    throw new Error(`undeclared graph observation category: ${String(category)}`);
  }
  if (!isAllowedGraphObsEvent(category, event, policy)) {
    throw new Error(`undeclared graph observation event '${event}' for category '${category}'`);
  }
  debug.log(category, event, data, options.level ? { level: options.level } : undefined);
}

export function emitGraphPublishEvent(
  event: string,
  data?: Readonly<Record<string, unknown>>,
  options?: EmitGraphObsOptions,
): void {
  emitGraphObsEvent('graph.publish', event, data, options);
}

export function emitGraphDesignEvent(
  event: string,
  data?: Readonly<Record<string, unknown>>,
  options?: EmitGraphObsOptions,
): void {
  emitGraphObsEvent('graph.design', event, data, options);
}

export function emitGraphLoopEvent(
  event: string,
  data?: Readonly<Record<string, unknown>>,
  options?: EmitGraphObsOptions,
): void {
  emitGraphObsEvent('graph.loop', event, data, options);
}

export function emitPluginBundleEvent(
  event: string,
  data?: Readonly<Record<string, unknown>>,
  options?: EmitGraphObsOptions,
): void {
  emitGraphObsEvent('plugin.bundle', event, data, options);
}
