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

function isResize(value: unknown): value is Resize {
  const r = value as Partial<Resize> | null;
  return typeof r?.at === 'string' && typeof r.stage === 'string' && typeof r.reason === 'string'
    && typeof r.runId === 'string' && Number.isSafeInteger(r.slotsBefore) && Number.isSafeInteger(r.slotsAfter);
}

export function stageSlotRows(opts: { stateRoot?: string; window?: string } = {}, now = Date.now()) {
  const { stages, table } = parse(readFileSync(stageSlotsPolicyPath(), 'utf8')) as {
    stages: Record<string, unknown>;
    table: { window_days: number; names: Record<string, string>; extra?: Record<string, string> };
  };
  const duration = opts.window ?? `${Math.max(1, Math.floor(table.window_days))}d`;
  const match = /^(\d+)([mhd])$/u.exec(duration);
  const minutes = Number(match?.[1]) * (match?.[2] === 'd' ? 24 * 60 : match?.[2] === 'h' ? 60 : 1);
  if (!Number.isSafeInteger(minutes * 60_000) || minutes <= 0) throw new Error('Use a positive --window such as 30m, 12h or 7d');
  const since = now - minutes * 60_000;
  const signals = readStageSignals(stageSignalsPath(opts.stateRoot));
  const runs = parseSignalFile(stageRunsPath(opts.stateRoot)).filter(isResize)
    .filter(r => Date.parse(r.at) > since && Date.parse(r.at) <= now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const sources = Object.keys(stages).map(key => [table.names[key] ?? key, key] as const);
  const rows = [...sources, ...Object.entries(table.extra ?? {})].map(([name, source]) => {
    const observations = (key: string) => stageSignals(signals, key)
      .filter(s => !s.carried && s.at > since && s.at <= now);
    const direct = observations(name);
    const samples = direct.length ? direct : observations(source);
    const last = runs.filter(r => r.stage === source || r.stage === name).at(-1);
    return [name, samples.at(-1)?.waiting ?? '-', waitP50Min(samples, now, minutes) ?? '-',
      last ? `${last.slotsBefore}→${last.slotsAfter}` : '-', last?.at ?? '-', last?.runId ?? '-', last?.reason ?? '-'].map(String);
  });
  return { duration, rows };
}

export function stageSlotsTable(opts: { stateRoot?: string; window?: string } = {}, now = Date.now()): string {
  const { duration, rows } = stageSlotRows(opts, now);
  rows.unshift(['Stage', 'Queue', 'Wait p50 (min)', 'Slots', 'Changed at', 'Run ID', 'Reason']);
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map(row => row[i]!.length)));
  return [`Stage slots · ${duration} · latest change per stage · - = no observation`,
    ...rows.map(row => row.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd())].join('\n');
}
