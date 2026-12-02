import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  evaluateLegacyDeleteReadiness,
  LEGACY_DELETE_TARGET_DATE,
  readLegacyEngineShadow,
  recordLegacyEngineShadow,
  resolveEngineSelectionSource,
  RUN_SELF_IMPLEMENT_INNER_CALLERS,
} from './legacy-delete-prep.js';

describe('SI-LEGACY-DELETE-PREP (caller inventory, 2-week shadow telemetry, zero-fallback readiness)', () => {
  test('caller inventory matches the single live call site of runSelfImplementInner in orchestrator.ts', () => {
    expect(RUN_SELF_IMPLEMENT_INNER_CALLERS).toHaveLength(1);
    expect(RUN_SELF_IMPLEMENT_INNER_CALLERS[0]?.file).toBe('src/self-implement/orchestrator.ts');

    const orchestratorPath = resolve(import.meta.dir, '../orchestrator.ts');
    const source = readFileSync(orchestratorPath, 'utf8');
    // Match actual invocations (`runSelfImplementInner(`) excluding the `async function runSelfImplementInner(` declaration.
    const invocations = source.match(/(?<!function\s)runSelfImplementInner\s*\(/g) ?? [];
    expect(invocations.length).toBe(RUN_SELF_IMPLEMENT_INNER_CALLERS.length);
  });

  test('recordLegacyEngineShadow and readLegacyEngineShadow persist JSONL telemetry cleanly', () => {
    const root = mkdtempSync(join(tmpdir(), 'si-legacy-shadow-'));
    try {
      recordLegacyEngineShadow({
        runId: 'run-1',
        engine: 'graph',
        source: resolveEngineSelectionSource('graph', 'legacy', {}),
        recordedAt: '2026-12-05T00:00:00.000Z',
        caller: 'runSelfImplement',
      }, root);
      recordLegacyEngineShadow({
        runId: 'run-2',
        engine: 'legacy',
        source: resolveEngineSelectionSource(undefined, undefined, {}),
        recordedAt: '2026-12-06T00:00:00.000Z',
        caller: 'runSelfImplement',
      }, root);

      const records = readLegacyEngineShadow(root);
      expect(records).toHaveLength(2);
      expect(records[0]?.engine).toBe('graph');
      expect(records[0]?.source).toBe('explicit');
      expect(records[1]?.engine).toBe('legacy');
      expect(records[1]?.source).toBe('default');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('evaluateLegacyDeleteReadiness enforces 14-day window, 0 legacy fallbacks, caller cap, and 2026-12-19 gate', () => {
    const cutoverDayMs = Date.parse(`${LEGACY_DELETE_TARGET_DATE}T12:00:00.000Z`);
    const cleanRecords = [
      { runId: 'g-1', engine: 'graph' as const, source: 'config' as const, recordedAt: '2026-12-05T12:00:00.000Z', caller: 'runSelfImplement' },
      { runId: 'g-2', engine: 'graph' as const, source: 'config' as const, recordedAt: '2026-12-18T12:00:00.000Z', caller: 'runSelfImplement' },
    ];

    const ready = evaluateLegacyDeleteReadiness(cleanRecords, { nowMs: cutoverDayMs });
    expect(ready.readyToDelete).toBe(true);
    expect(ready.legacyFallbackCount).toBe(0);
    expect(ready.graphRunCount).toBe(2);
    expect(ready.observedWindowDays).toBe(14);
    expect(ready.blockers).toEqual([]);

    const beforeDate = evaluateLegacyDeleteReadiness(cleanRecords, {
      nowMs: Date.parse('2026-12-18T12:00:00.000Z'),
    });
    expect(beforeDate.readyToDelete).toBe(false);
    expect(beforeDate.blockers.some((b) => b.includes(LEGACY_DELETE_TARGET_DATE))).toBe(true);

    const withFallback = evaluateLegacyDeleteReadiness([
      ...cleanRecords,
      { runId: 'l-1', engine: 'legacy', source: 'explicit', recordedAt: '2026-12-12T00:00:00.000Z', caller: 'runSelfImplement' },
    ], { nowMs: cutoverDayMs });
    expect(withFallback.readyToDelete).toBe(false);
    expect(withFallback.legacyFallbackCount).toBe(1);
    expect(withFallback.blockers.some((b) => b.includes('legacy fallback'))).toBe(true);

    const extraCaller = evaluateLegacyDeleteReadiness(cleanRecords, {
      nowMs: cutoverDayMs,
      observedCallerCount: 2,
    });
    expect(extraCaller.readyToDelete).toBe(false);
    expect(extraCaller.blockers.some((b) => b.includes('unexpected callers'))).toBe(true);
  });
});
