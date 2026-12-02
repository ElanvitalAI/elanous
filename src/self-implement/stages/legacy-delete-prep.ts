/**
 * SI-LEGACY-DELETE-PREP (0.4.12 P2):
 * Deletion readiness preparation for `runSelfImplementInner` / legacy switch driver
 * (scheduled deletion date: 2026-12-19):
 *   1. Frozen caller inventory (`RUN_SELF_IMPLEMENT_INNER_CALLERS`)
 *   2. 2-week append-only shadow telemetry (`recordLegacyEngineShadow` / `readLegacyEngineShadow`)
 *   3. Zero-fallback deletion readiness verdict (`evaluateLegacyDeleteReadiness`)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { SelfImplementEngine } from './si-engine.js';

export interface LegacyCallerEntry {
  readonly file: string;
  readonly symbol: string;
  readonly role: string;
}

/** Frozen inventory of every permitted call site of `runSelfImplementInner`. */
export const RUN_SELF_IMPLEMENT_INNER_CALLERS: readonly LegacyCallerEntry[] = [
  {
    file: 'src/self-implement/orchestrator.ts',
    symbol: 'runSelfImplement',
    role: 'sole-entrypoint',
  },
] as const;

export const LEGACY_DELETE_TARGET_DATE = '2026-12-19';

export type EngineSelectionSource = 'explicit' | 'env' | 'config' | 'default';

export interface LegacyEngineShadowRecord {
  readonly runId: string;
  readonly engine: SelfImplementEngine;
  readonly source: EngineSelectionSource;
  readonly recordedAt: string;
  readonly caller: string;
}

export function legacyShadowTelemetryPath(stateRoot = effectiveInstanceRoot()): string {
  return join(stateRoot, 'self-implement', 'legacy-shadow-telemetry.jsonl');
}

export function resolveEngineSelectionSource(
  explicit?: SelfImplementEngine,
  configured?: SelfImplementEngine,
  env: NodeJS.ProcessEnv = process.env,
): EngineSelectionSource {
  if (explicit === 'graph' || explicit === 'legacy') return 'explicit';
  const envEngine = env.ELANOUS_SELF_IMPLEMENT_ENGINE;
  if (envEngine === 'graph' || envEngine === 'legacy') return 'env';
  if (configured === 'graph' || configured === 'legacy') return 'config';
  return 'default';
}

/** Fail-soft append-only shadow telemetry record for legacy vs graph engine selection. */
export function recordLegacyEngineShadow(
  record: LegacyEngineShadowRecord,
  stateRoot = effectiveInstanceRoot(),
): void {
  const file = legacyShadowTelemetryPath(stateRoot);
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
  } catch {
    // Shadow telemetry must never interrupt or fail a self-implement run.
  }
}

export function readLegacyEngineShadow(stateRoot = effectiveInstanceRoot()): LegacyEngineShadowRecord[] {
  const file = legacyShadowTelemetryPath(stateRoot);
  if (!existsSync(file)) return [];
  const records: LegacyEngineShadowRecord[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<LegacyEngineShadowRecord>;
      if (
        typeof parsed.runId === 'string' &&
        (parsed.engine === 'legacy' || parsed.engine === 'graph') &&
        typeof parsed.recordedAt === 'string' &&
        Number.isFinite(Date.parse(parsed.recordedAt)) &&
        typeof parsed.caller === 'string'
      ) {
        records.push({
          runId: parsed.runId,
          engine: parsed.engine,
          source: parsed.source === 'explicit' || parsed.source === 'env' || parsed.source === 'config'
            ? parsed.source
            : 'default',
          recordedAt: parsed.recordedAt,
          caller: parsed.caller,
        });
      }
    } catch {
      // Skip malformed partial lines without failing readiness evaluation.
    }
  }
  return records;
}

export interface LegacyDeleteReadinessOptions {
  readonly nowMs?: number;
  readonly requiredWindowDays?: number;
  readonly targetDeleteDate?: string;
  readonly observedCallerCount?: number;
}

export interface LegacyDeleteReadinessVerdict {
  readonly readyToDelete: boolean;
  readonly legacyFallbackCount: number;
  readonly graphRunCount: number;
  readonly observedWindowDays: number;
  readonly requiredWindowDays: number;
  readonly targetDeleteDate: string;
  readonly callers: readonly LegacyCallerEntry[];
  readonly blockers: readonly string[];
}

const MS_PER_DAY = 86_400_000;

/**
 * Evaluate whether `runSelfImplementInner` / legacy switch driver can be safely deleted:
 * requires caller inventory intact, >= 14 days of shadow telemetry, >= 1 graph run,
 * 0 legacy fallbacks inside the measurement window, and on/after `targetDeleteDate` (2026-12-19).
 */
export function evaluateLegacyDeleteReadiness(
  records: readonly LegacyEngineShadowRecord[],
  options: LegacyDeleteReadinessOptions = {},
): LegacyDeleteReadinessVerdict {
  const nowMs = options.nowMs ?? Date.now();
  const requiredWindowDays = options.requiredWindowDays ?? 14; // 출처: 0.4.12 SI-LEGACY-DELETE-PREP 2-week shadow window
  const targetDeleteDate = options.targetDeleteDate ?? LEGACY_DELETE_TARGET_DATE;
  const observedCallerCount = options.observedCallerCount ?? RUN_SELF_IMPLEMENT_INNER_CALLERS.length;

  const windowStartMs = nowMs - requiredWindowDays * MS_PER_DAY;
  const inWindow = records.filter((r) => {
    const ts = Date.parse(r.recordedAt);
    return Number.isFinite(ts) && ts >= windowStartMs && ts <= nowMs;
  });

  const legacyFallbackCount = inWindow.filter((r) => r.engine === 'legacy').length;
  const graphRunCount = inWindow.filter((r) => r.engine === 'graph').length;
  const earliestMs = inWindow.reduce<number | null>((min, r) => {
    const ts = Date.parse(r.recordedAt);
    return min === null || ts < min ? ts : min;
  }, null);
  const observedWindowDays = earliestMs === null
    ? 0
    : Math.max(0, Math.floor((nowMs - earliestMs) / MS_PER_DAY));

  const blockers: string[] = [];
  if (observedCallerCount > RUN_SELF_IMPLEMENT_INNER_CALLERS.length) {
    blockers.push(`unexpected callers detected: ${observedCallerCount} > ${RUN_SELF_IMPLEMENT_INNER_CALLERS.length}`);
  }
  if (graphRunCount === 0) {
    blockers.push('no graph-engine runs observed in shadow window');
  }
  if (observedWindowDays < requiredWindowDays) {
    blockers.push(`shadow window too short: ${observedWindowDays}d < ${requiredWindowDays}d`);
  }
  if (legacyFallbackCount > 0) {
    blockers.push(`legacy fallback still active: ${legacyFallbackCount} run(s) in window`);
  }
  const targetMs = Date.parse(`${targetDeleteDate}T00:00:00.000Z`);
  if (Number.isFinite(targetMs) && nowMs < targetMs) {
    blockers.push(`scheduled deletion date ${targetDeleteDate} not yet reached`);
  }

  return {
    readyToDelete: blockers.length === 0,
    legacyFallbackCount,
    graphRunCount,
    observedWindowDays,
    requiredWindowDays,
    targetDeleteDate,
    callers: RUN_SELF_IMPLEMENT_INNER_CALLERS,
    blockers,
  };
}
