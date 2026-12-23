// RUNNER-SPLIT-BUDGET (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Pure budget ledger, KST day validation, loop-budget parsing, cost metering, and S2 correction
// budget validation helpers extracted with zero behavior change.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import { S2_DECLARATION_RULES } from '../app-build/s2-declaration-rules.js';
import { parseLoopWallDurationMs } from '../loop-wall-budget.js';
import { lastJsonObject } from '../runner-primitives.js';
import type { GraphLoopBudgetScope, S2CorrectionBudget } from '../runner-types.js';

export type BudgetLockRunner = <T>(file: string, work: () => T) => T;

export interface GraphLoopBudgetLedger {
  version: 1;
  runsPerDay: Record<string, Record<string, string[]>>;
  llmCalls: Record<string, number>;
}

/** A finite, non-negative `costUsd` in a node's JSON output; anything else is unmeasured. */
export function reportedCostUsd(output: unknown): { costUsd: number } | { invalid: boolean } {
  const object = lastJsonObject(output);
  const cost = object?.exit === 'done' && object.cost && typeof object.cost === 'object' && !Array.isArray(object.cost)
    ? (object.cost as Record<string, unknown>).usd : undefined;
  const value = object?.costUsd === undefined ? cost : object.costUsd;
  if (value === undefined || (value === null && object?.costUsd === undefined && object?.exit === 'done')) return { invalid: false };
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? { costUsd: value } : { invalid: true };
}

export function isS2CorrectionBudget(value: unknown): value is S2CorrectionBudget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const budget = value as Record<string, unknown>;
  return Object.keys(budget).sort().join() === 'catalogSnapshotDigest,deadlineAtMs,maxCorrections,maxTotalVisits'
    && Number.isSafeInteger(budget.maxCorrections) && Number(budget.maxCorrections) > 0
    && Number(budget.maxCorrections) <= S2_DECLARATION_RULES.limits.maxCorrections
    && Number.isSafeInteger(budget.maxTotalVisits) && Number(budget.maxTotalVisits) > 0
    && Number(budget.maxTotalVisits) <= S2_DECLARATION_RULES.limits.maxTotalVisits
    && Number.isSafeInteger(budget.deadlineAtMs) && Number(budget.deadlineAtMs) > 0
    && typeof budget.catalogSnapshotDigest === 'string' && /^[a-f0-9]{64}$/u.test(budget.catalogSnapshotDigest);
}

export function readGraphLoopBudgetLedger(file: string, initializedMarker: string): GraphLoopBudgetLedger {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    const ledger = value as Partial<GraphLoopBudgetLedger>;
    if (ledger.version !== 1 || !ledger.runsPerDay || typeof ledger.runsPerDay !== 'object' || Array.isArray(ledger.runsPerDay) ||
        !ledger.llmCalls || typeof ledger.llmCalls !== 'object' || Array.isArray(ledger.llmCalls)) throw new Error('invalid shape');
    const runsPerDay = Object.create(null) as GraphLoopBudgetLedger['runsPerDay'];
    for (const [graphId, rawDays] of Object.entries(ledger.runsPerDay)) {
      if (!rawDays || typeof rawDays !== 'object' || Array.isArray(rawDays) || Object.values(rawDays).some((runs) =>
        !Array.isArray(runs) || !runs.every((runId) => typeof runId === 'string'))) throw new Error('invalid daily run entries');
      runsPerDay[graphId] = Object.assign(Object.create(null), rawDays);
    }
    if (Object.values(ledger.llmCalls).some((count) => !Number.isSafeInteger(count) || count < 0)) throw new Error('invalid provider call entries');
    const safeLedger = { version: 1 as const, runsPerDay, llmCalls: Object.assign(Object.create(null), ledger.llmCalls) };
    // A ledger may predate the marker (or the process may have crashed between
    // publishing the first ledger and its marker), so a valid ledger can seed it.
    ensureGraphLoopBudgetMarker(initializedMarker);
    return safeLedger;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (existsSync(initializedMarker)) throw new Error(`graph loop budget ledger missing after initialization: ${file}`, { cause: error });
      return { version: 1, runsPerDay: Object.create(null), llmCalls: Object.create(null) };
    }
    throw new Error(`graph loop budget ledger is unreadable: ${file}`, { cause: error });
  }
}

export function ensureGraphLoopBudgetMarker(file: string): void {
  if (existsSync(file)) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, '{"version":1}\n', { flag: 'wx' });
    try { renameSync(temporary, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function writeGraphLoopBudgetLedger(file: string, initializedMarker: string, ledger: GraphLoopBudgetLedger): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(ledger)}\n`, { flag: 'wx' });
    renameSync(temporary, file);
    ensureGraphLoopBudgetMarker(initializedMarker);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function kstCalendarDay(instant: string): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) throw new Error('graph loop budget requires a valid run start time');
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function validKstCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function graphLoopBudget(graph: GraphTemplateSpec): { runsPerDay?: number; llmCalls?: number; wallMs?: number; wallRaw?: string } {
  // Release graph policies are namespaced in loop.ext; absorb owns this budget contract.
  const budget = (graph.loop?.budget ?? graph.loop?.ext?.['absorb.budget']) as Readonly<Record<string, unknown>> | undefined;
  if (!budget) return {};
  const read = (key: 'runs_per_day' | 'llm_calls'): number | undefined => {
    const value = budget[key];
    if (value === undefined) return undefined;
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(`loop.budget.${key} must be a positive safe integer`);
    return value as number;
  };
  const runsPerDay = read('runs_per_day');
  const llmCalls = read('llm_calls');
  const wallRaw = budget.wall === undefined ? undefined : String(budget.wall).trim();
  const wallMs = budget.wall === undefined ? undefined : parseLoopWallDurationMs(budget.wall);
  return {
    ...(runsPerDay === undefined ? {} : { runsPerDay }),
    ...(llmCalls === undefined ? {} : { llmCalls }),
    ...(wallMs === undefined ? {} : { wallMs, wallRaw }),
  };
}

export function reserveDailyGraphRun(
  root: string,
  graphId: string,
  runId: string,
  startedAt: string,
  limit: number,
  withLock: BudgetLockRunner,
): void {
  const ledgerPath = join(root, 'graph-runs', '.loop-budget-ledger.json');
  const initializedMarker = join(root, '.graph-loop-budget-ledger.initialized');
  withLock(ledgerPath, () => {
    const ledger = readGraphLoopBudgetLedger(ledgerPath, initializedMarker);
    const day = kstCalendarDay(startedAt);
    const graphDays = ledger.runsPerDay[graphId] ??= Object.create(null) as Record<string, string[]>;
    const runs = graphDays[day] ??= [];
    if (runs.includes(runId)) return;
    if (runs.length >= limit) throw new Error(`loop budget runs_per_day exceeded for ${graphId} on ${day}: ${limit}`);
    runs.push(runId);
    writeGraphLoopBudgetLedger(ledgerPath, initializedMarker, ledger);
  });
}

export function reserveGraphProviderCalls(
  root: string,
  scopes: readonly GraphLoopBudgetScope[],
  withLock: BudgetLockRunner,
): void {
  const unique = [...new Map(scopes.map((scope) => [`${scope.graphId}\0${scope.runId}`, scope])).values()];
  if (!unique.length) return;
  const ledgerPath = join(root, 'graph-runs', '.loop-budget-ledger.json');
  const initializedMarker = join(root, '.graph-loop-budget-ledger.initialized');
  withLock(ledgerPath, () => {
    const ledger = readGraphLoopBudgetLedger(ledgerPath, initializedMarker);
    const keys = unique.map((scope) => [scope, JSON.stringify([scope.graphId, scope.runId])] as const);
    for (const [scope, key] of keys) {
      if ((ledger.llmCalls[key] ?? 0) >= scope.llmCalls)
        throw new Error(`loop budget llm_calls exceeded for ${scope.graphId}/${scope.runId}: ${scope.llmCalls}`);
    }
    for (const [, key] of keys) ledger.llmCalls[key] = (ledger.llmCalls[key] ?? 0) + 1;
    writeGraphLoopBudgetLedger(ledgerPath, initializedMarker, ledger);
  });
}
