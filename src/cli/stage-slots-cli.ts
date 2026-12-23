import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { stageSignals, waitP50Min } from '../kit/stage-slots/index.js';
import { parseSignalFile, readStageSignals, stageSignalsPath, stageSlotsPolicyPath, stageRunsPath } from '../kit/stage-slots/live.js';

interface Resize {
  at: string;
  stage: string;
  slotsBefore: number;
  slotsAfter: number;
  reason: string;
  runId: string;
}

interface M4BaselinePolicy {
  release: string;
  label: string;
  stages: string[];
}

export interface StageSlotTableSummary {
  observed: number;
  total: number;
  complete: boolean;
}

export interface StageSlotBaselineSummary extends StageSlotTableSummary {
  release: string;
  label: string;
  tag: string;
  stages: string[];
}

function isResize(value: unknown): value is Resize {
  const r = value as Partial<Resize> | null;
  return typeof r?.at === 'string' && typeof r.stage === 'string' && typeof r.reason === 'string'
    && typeof r.runId === 'string' && Number.isSafeInteger(r.slotsBefore) && Number.isSafeInteger(r.slotsAfter);
}

function parseM4Baseline(raw: unknown, declaredStages: ReadonlySet<string>): M4BaselinePolicy {
  const b = raw as Partial<M4BaselinePolicy> | null;
  if (
    !b || typeof b.release !== 'string' || !b.release.trim()
    || typeof b.label !== 'string' || !b.label.trim()
    || !Array.isArray(b.stages) || !b.stages.length
    || !b.stages.every(stage => typeof stage === 'string' && declaredStages.has(stage.trim()))
  ) {
    throw new Error('stage-slots policy: invalid table.m4_baseline');
  }
  return { release: b.release.trim(), label: b.label.trim(), stages: b.stages.map(s => s.trim()) };
}

export function stageSlotRows(opts: { stateRoot?: string; window?: string } = {}, now = Date.now()) {
  const { stages, table } = parse(readFileSync(stageSlotsPolicyPath(), 'utf8')) as {
    stages: Record<string, unknown>;
    table: { window_days: number; names: Record<string, string>; extra?: Record<string, string>; m4_baseline?: unknown };
  };
  const sources = Object.keys(stages).map(key => [table.names[key] ?? key, key] as const);
  const entries = [...sources, ...Object.entries(table.extra ?? {})];
  const declared = new Set(entries.flatMap(([name, source]) => [name, source]));
  const m4 = parseM4Baseline(table.m4_baseline, declared);
  const m4RawSet = new Set(m4.stages);
  const baselineTag = `M4(${m4.release})`;
  const duration = opts.window ?? `${Math.max(1, Math.floor(table.window_days))}d`;
  const match = /^(\d+)([mhd])$/u.exec(duration);
  const minutes = Number(match?.[1]) * (match?.[2] === 'd' ? 24 * 60 : match?.[2] === 'h' ? 60 : 1);
  if (!Number.isSafeInteger(minutes * 60_000) || minutes <= 0) throw new Error('Use a positive --window such as 30m, 12h or 7d');
  const since = now - minutes * 60_000;
  const signals = readStageSignals(stageSignalsPath(opts.stateRoot));
  const runs = parseSignalFile(stageRunsPath(opts.stateRoot)).filter(isResize)
    .filter(r => Date.parse(r.at) > since && Date.parse(r.at) <= now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let baselineObserved = 0;
  let baselineTotal = 0;
  let observed = 0;
  const rows = entries.map(([name, source]) => {
    const observations = (key: string) => stageSignals(signals, key)
      .filter(s => !s.carried && s.at > since && s.at <= now);
    const direct = observations(name);
    const samples = direct.length ? direct : observations(source);
    const last = runs.filter(r => r.stage === source || r.stage === name).at(-1);
    const p50 = waitP50Min(samples, now, minutes);
    const inBaseline = m4RawSet.has(source) || m4RawSet.has(name);
    if (p50 !== null) observed++;
    if (inBaseline) {
      baselineTotal++;
      if (p50 !== null) baselineObserved++;
    }
    return [name, samples.at(-1)?.waiting ?? '-', p50 ?? '-',
      last ? `${last.slotsBefore}→${last.slotsAfter}` : '-', last?.at ?? '-', last?.runId ?? '-', last?.reason ?? '-',
      inBaseline ? baselineTag : '-'].map(String);
  });
  const baseline: StageSlotBaselineSummary = {
    release: m4.release,
    label: m4.label,
    tag: baselineTag,
    stages: m4.stages.map(s => table.names[s] ?? s),
    observed: baselineObserved,
    total: baselineTotal,
    complete: baselineTotal > 0 && baselineObserved === baselineTotal,
  };
  const summary: StageSlotTableSummary = {
    observed,
    total: rows.length,
    complete: rows.length > 0 && observed === rows.length,
  };
  return { duration, rows, baseline, summary };
}

export function stageSlotsTable(opts: { stateRoot?: string; window?: string } = {}, now = Date.now()): string {
  const { duration, rows, baseline, summary } = stageSlotRows(opts, now);
  rows.unshift(['Stage', 'Queue', 'Wait p50 (min)', 'Slots', 'Changed at', 'Run ID', 'Reason', 'Baseline']);
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map(row => row[i]!.length)));
  const baselineStatus = baseline.complete ? 'complete' : 'pending';
  const tableStatus = summary.complete ? 'complete' : 'incomplete';
  return [
    `Stage slots · ${duration} · latest change per stage · - = no observation`,
    ...rows.map(row => row.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd()),
    `${baseline.label} (${baseline.release}): ${baseline.observed}/${baseline.total} stages with p50 (${baselineStatus}) · weekly table: ${summary.observed}/${summary.total} stages observed (${tableStatus})`,
  ].join('\n');
}
