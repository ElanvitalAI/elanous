/**
 * kit/smart-merge — the one shared module for «what a PR changes» and «bring a PR onto main» (CEO 11-27 · SMART-MERGE-ONE 11-29).
 * Public door = ./api.ts (refresh · refreshSync · resolve · guard · deletionLines · isCase · caseFor · SmartMergeResult).
 * Callers: land graph finisher (REFRESH · STACK rebuild · LLM capsule), review delta (range-diff), land-graph receipts
 * (patch-id reuse), review carry / virtual-rebase proofs (patch-id parse), `eln land smart-merge`, the train-manager triage.
 */
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export interface HematopoiesisRecipe {
  id: string; lineage: string; needs: string[]; tools: string[]; brain: string;
  rights: string[]; supervisor: string; input_schema: { required: string[] };
  output: string; max_wall_min: number; push_to_pr: boolean;
  [key: string]: unknown;
}
export interface HematopoiesisPolicy {
  schema: 'hematopoiesis/1'; owner: string; pool: Record<string, unknown>;
  stem: Record<string, unknown>; progenitors: Record<string, unknown>;
  cytokines: Record<string, unknown>; recipes: HematopoiesisRecipe[];
  [key: string]: unknown;
}

/** Load the pool declaration; missing, unreadable or invalid policies throw. */
export function loadHematopoiesisPolicy(path: string | URL = new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url)): HematopoiesisPolicy {
  return parseHematopoiesisPolicy(readFileSync(path, 'utf8'));
}

function parseHematopoiesisPolicy(text: string): HematopoiesisPolicy {
  const object = (value: unknown, path: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${path}: expected mapping`);
    return value as Record<string, unknown>;
  };
  const string = (value: unknown, path: string): void => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid ${path}: expected non-empty string`);
  };
  const list = (value: unknown, path: string): void => {
    if (!Array.isArray(value) || !value.length) throw new Error(`Invalid ${path}: expected non-empty list`);
    value.forEach((item, i) => string(item, `${path}[${i}]`));
  };
  const number = (value: unknown, path: string, min: number): void => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`Invalid ${path}: expected number >= ${min}`);
  };
  const p = object(parseYaml(text), 'policy');
  if (p.schema !== 'hematopoiesis/1') throw new Error('Invalid policy.schema');
  string(p.owner, 'policy.owner');
  const pool = object(p.pool, 'policy.pool');
  for (const key of ['hosts', 'refuse_hosts', 'reset_on_release']) list(pool[key], `pool.${key}`);
  number(pool.max_jobs_per_cell, 'pool.max_jobs_per_cell', 1);
  string(pool.reset_failure, 'pool.reset_failure');
  const lineage = (value: unknown, path: string, progenitor: boolean): void => {
    const l = object(value, path);
    if (progenitor) string(l.parent, `${path}.parent`);
    number(l.min, `${path}.min`, 0);
    number(l.max, `${path}.max`, 0);
    if ((l.max as number) < (l.min as number)) throw new Error(`Invalid ${path}: max < min`);
    list(l.needs, `${path}.needs`);
    if (!progenitor) list(l.excludes, `${path}.excludes`);
  };
  lineage(p.stem, 'stem', false);
  const progenitors = object(p.progenitors, 'policy.progenitors');
  for (const [name, value] of Object.entries(progenitors)) lineage(value, `progenitors.${name}`, true);
  const cytokines = object(p.cytokines, 'policy.cytokines');
  string(cytokines.writer, 'cytokines.writer');
  string(cytokines.formula, 'cytokines.formula');
  list(cytokines.upper_bounds, 'cytokines.upper_bounds');
  number(cytokines.idle_zero_minutes, 'cytokines.idle_zero_minutes', 0);
  const signals = object(cytokines.signals, 'cytokines.signals');
  for (const [name, weights] of Object.entries(signals)) {
    for (const [signal, weight] of Object.entries(object(weights, `signals.${name}`))) number(weight, `signals.${name}.${signal}`, 0);
  }
  if (!Array.isArray(p.recipes) || !p.recipes.length) throw new Error('Invalid policy.recipes: expected non-empty list');
  const recipes = p.recipes.map((value: unknown, i: number) => {
    const r = object(value, `recipes[${i}]`);
    for (const key of ['id', 'lineage', 'brain', 'supervisor', 'output']) string(r[key], `recipes[${i}].${key}`);
    for (const key of ['needs', 'tools', 'rights']) list(r[key], `recipes[${i}].${key}`);
    list(object(r.input_schema, `recipes[${i}].input_schema`).required, `recipes[${i}].input_schema.required`);
    number(r.max_wall_min, `recipes[${i}].max_wall_min`, Number.MIN_VALUE);
    if (r.push_to_pr !== undefined && typeof r.push_to_pr !== 'boolean') throw new Error(`Invalid recipes[${i}].push_to_pr`);
    return { ...r, push_to_pr: r.push_to_pr ?? false } as HematopoiesisRecipe;
  });
  return { ...p, recipes } as HematopoiesisPolicy;
}

export { refresh, refreshSync, resolve, guard, deletionLines, handBusy, isCase, caseFor, loadSmartMergePolicy, type SmartMergeResult, type SmartMergeRequest, type SmartMergePolicy } from './api.js';
export { mergeAppendOnly, parseMergeTreeConflictPaths } from './append-merge.js';
export { mergeTree } from './merge-tree.js';
export { hasConflictMarkers, hasLadderConflictMarkers } from './conflict-markers.js';
export { patchIdFromOutput, stablePatchId, prDelta, deltaBetween, deltaSince, SHA40, type PrDelta, type DeltaSince } from './delta.js';
export { revertGuard, removedLines, type RevertGuardResult, type ForeignRemoval } from './revert-guard.js';
export { RERERE_ARGS, parseDiff3, resolveHunkStructurally, resolveFileStructurally, importUnion, runLadderSync, runLadderLlm, conflictCard, type LlmResolve, type FileConflict, type Hunk } from './conflict-ladder.js';
export { smartRefresh, smartRefreshSync, pickParent, acquirePrLock, type SmartRefreshInput, type SmartRefreshResult } from './smart-refresh.js';
export { defaultSmartMergeLlm } from './llm.js';
export {
  isProviderFailureOutput,
  mergeWorktreeThroughKit,
  resolveStoppedWorktree,
  type MergeWorktreeThroughKitOpts,
  type ResolveStoppedWorktreeOpts,
  type WorktreeMergeOutcome,
  type WorktreeMergeStatus,
} from './worktree-merge.js';
export { detectStaleBaseRevert, type StaleRevertResult } from '../../land-guard/stale-base-revert.js';
export {
  buildBundleTrailers,
  classifyConflict,
  computeDeltaPatchId,
  gitAssembleBundleCandidate,
  isSecurity4Delta,
  loadSmartMergeV2Policy,
  loadSmartMergeV2State,
  parseSmartMergeV2Policy,
  runSmartMergeV2,
  type BundlePrRecord,
  type ConflictKind,
  type ConflictResolutionOutcome,
  type SmartMergeV2Delta,
  type SmartMergeV2Event,
  type SmartMergeV2Metrics,
  type SmartMergeV2PersistedState,
  type SmartMergeV2Policy,
  type SmartMergeV2Ports,
  type SmartMergeV2RunResult,
  type StructuralRepairCell,
} from './v2.js';
export {
  defaultLsRemoteRunner, parseLsRemoteRefs, resolvePrViaLsRemote, resolveSmartMergePrTarget, isPrStillOpenWithLsRemoteFallback,
  type LsRemoteRun, type LsRemoteRunner, type ParsedLsRemote, type PrRefResolveFailureReason, type PrRefResolveFail,
  type PrRefResolveOk, type PrRefResolveResult, type PrRefResolveSource, type ResolvePrViaLsRemoteOpts,
  type ResolveSmartMergeTargetOpts, type SnapshotPrSummary, type StillOpenFallbackOpts,
} from './pr-ref-resolve.js';
