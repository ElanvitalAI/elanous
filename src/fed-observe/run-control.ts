// FED-SNAPSHOT-SINGLE-FLIGHT — the run control of `eln fed snapshot` / `eln fed kpi` (single flight ⊕ cache TTL ⊕ hard
// deadline · kit/single-flight). The numbers live in fed-observe.yaml next to this file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { fedStatePath } from '../fed-state/ledger.js';
import type { SingleFlightPolicy } from '../kit/single-flight/index.js';

export interface RunControl extends SingleFlightPolicy { readonly deadlineMs: number; readonly graceMs: number; readonly advancedMaxAgeMs: number }

// An unreadable policy file keeps the guard on (never «no cache · no deadline»): the same numbers as fed-observe.yaml.
export const RUN_CONTROL_FALLBACK: RunControl = { ttlMs: 120_000, waitMs: 40_000, staleLockMs: 300_000, pollMs: 500, deadlineMs: 120_000, graceMs: 5_000, advancedMaxAgeMs: 900_000 };

export function parseRunControl(text: string): RunControl {
  const o = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const sec = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v * 1000 : d);
  return { ttlMs: sec(o.cacheTtlSeconds, RUN_CONTROL_FALLBACK.ttlMs), waitMs: sec(o.waitSeconds, RUN_CONTROL_FALLBACK.waitMs),
    staleLockMs: sec(o.staleLockSeconds, RUN_CONTROL_FALLBACK.staleLockMs), pollMs: RUN_CONTROL_FALLBACK.pollMs,
    deadlineMs: sec(o.hardDeadlineSeconds, RUN_CONTROL_FALLBACK.deadlineMs), graceMs: sec(o.killGraceSeconds, RUN_CONTROL_FALLBACK.graceMs),
    advancedMaxAgeMs: sec(o.advancedMaxAgeSeconds, RUN_CONTROL_FALLBACK.advancedMaxAgeMs) };
}

export function readRunControl(file: string = join(import.meta.dir, 'fed-observe.yaml')): RunControl {
  try { return parseRunControl(readFileSync(file, 'utf8')); } catch { return RUN_CONTROL_FALLBACK; }
}

/** `<state>/fed-state/snapshots/` — the saved snapshots, the KPI cache and the run locks. */
export function fedSnapshotDir(root?: string): string { return join(dirname(fedStatePath(root)), 'snapshots'); }

// ── light ⊕ advanced (대표 12-02 10:5x «git 조회 부분을 advanced 에서만 · 가벼운 부분 무거운 부분 나눠주세요») ─────────────
// The light snapshot (default) makes no git call and no board walk; the values that need them come from the last --advanced
// run, saved here with its time. The advanced run is the only writer.
export interface AdvancedValues {
  readonly at: string;
  /** judge queue (green triage over `git log origin/main`) */
  readonly judge: { readonly queue: number; readonly medianWaitMin: number | null } | null;
  /** landed/h over the last hour (main's first-parent «(#N)» commits) */
  readonly landedPerHour: number | null;
  /** idle hands with claimable work (the live board walk of every seat) */
  readonly idleWithWork: readonly string[] | null;
  /** PRs landed in the hand-pool window (48 h · `git log origin/main`) */
  readonly landedPrs: readonly number[] | null;
}
export const advancedValuesPath = (dir: string = fedSnapshotDir()): string => join(dir, 'advanced.json');

export function writeAdvancedValues(v: AdvancedValues, dir: string = fedSnapshotDir()): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = `${advancedValuesPath(dir)}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(v)}\n`); renameSync(tmp, advancedValuesPath(dir));
    return true;
  } catch { return false; }
}

/** The last advanced values while younger than `maxAgeMs` (null = none · too old · unreadable) ⊕ their age. */
export function readAdvancedValues(nowMs: number, maxAgeMs: number, dir: string = fedSnapshotDir()): { values: AdvancedValues; ageMs: number } | null {
  try {
    const p = advancedValuesPath(dir);
    if (!existsSync(p)) return null;
    const v = JSON.parse(readFileSync(p, 'utf8')) as AdvancedValues;
    const age = nowMs - Date.parse(v.at);
    return Number.isFinite(age) && age >= 0 && age <= maxAgeMs ? { values: v, ageMs: age } : null;
  } catch { return null; }
}
