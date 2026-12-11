import type { WorkflowDefinitionLike } from '../workflow-graph-layout';

export interface SchedulePayload {
  type: 'cron' | 'interval';
  cron?: string;
  interval?: number;
  timezone?: string;
  jitter_seconds?: number;
  max_runs?: number;
  enabled?: boolean;
  automation?: boolean;
}

export function writePayload(def: WorkflowDefinitionLike, nodeId: string, payload: SchedulePayload): WorkflowDefinitionLike {
  const compact: Record<string, unknown> = { type: payload.type };
  if (payload.type === 'cron' && payload.cron) compact.cron = payload.cron;
  if (payload.type === 'interval' && typeof payload.interval === 'number') compact.interval = payload.interval;
  if (payload.timezone) compact.timezone = payload.timezone;
  if (typeof payload.jitter_seconds === 'number') compact.jitter_seconds = payload.jitter_seconds;
  if (typeof payload.max_runs === 'number') compact.max_runs = payload.max_runs;
  if (typeof payload.enabled === 'boolean') compact.enabled = payload.enabled;
  if (payload.automation === true) compact.automation = true;
  return { ...def, nodes: (def.nodes ?? []).map(n => n.id === nodeId ? { ...n, scheduleTrigger: compact } : n) };
}

export type AutomationSelection =
  | { kind: 'daily'; days: number[]; time: string }
  | { kind: 'interval'; minutes: number };

/** Preview the next selected wall-clock occurrences in Asia/Seoul. */
export function automationNextRuns(selection: AutomationSelection, now: Date, count: number): Date[] {
  if (!automationCron(selection) || !Number.isFinite(now.getTime()) || !Number.isInteger(count) || count < 1) return [];
  const minuteMs = 60_000;
  const seoulOffsetMs = 9 * 60 * minuteMs;
  const result: Date[] = [];
  let cursor = Math.floor(now.getTime() / minuteMs) * minuteMs + minuteMs;
  while (result.length < count) {
    const local = new Date(cursor + seoulOffsetMs);
    const matches = selection.kind === 'daily'
      ? selection.days.includes(local.getUTCDay()) && `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}` === selection.time
      : (local.getUTCHours() * 60 + local.getUTCMinutes()) % selection.minutes === 0;
    if (matches) result.push(new Date(cursor));
    cursor += minuteMs;
  }
  return result;
}

/** Return null rather than silently scheduling an invalid or inexpressible selection. */
export function automationCron(selection: AutomationSelection): string | null {
  if (selection.kind === 'interval') {
    const n = selection.minutes;
    if (!Number.isInteger(n) || n < 1) return null;
    if (n <= 60 && 60 % n === 0) return n === 60 ? '0 * * * *' : `*/${n} * * * *`;
    if (n % 60 === 0 && n <= 1440 && 24 % (n / 60) === 0) return `0 */${n / 60} * * *`;
    return null;
  }
  const time = /^(\d{2}):(\d{2})$/.exec(selection.time);
  const days = [...new Set(selection.days)].sort((a, b) => a - b);
  if (!time || Number(time[1]) > 23 || Number(time[2]) > 59 || !days.length || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) return null;
  return `${Number(time[2])} ${Number(time[1])} * * ${days.join(',')}`;
}

/** Read a picker-made cron back into its selection so a reopened Automation shows its next runs again; null for any other cron. */
export function automationSelectionFromCron(cron: string): AutomationSelection | null {
  const text = cron.trim();
  let m = /^\*\/(\d+) \* \* \* \*$/.exec(text);
  if (m) return checked({ kind: 'interval', minutes: Number(m[1]) }, text);
  if (text === '0 * * * *') return { kind: 'interval', minutes: 60 };
  m = /^0 \*\/(\d+) \* \* \*$/.exec(text);
  if (m) return checked({ kind: 'interval', minutes: Number(m[1]) * 60 }, text);
  m = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6](?:,[0-6])*)$/.exec(text);
  if (m) {
    const time = `${m[2]!.padStart(2, '0')}:${m[1]!.padStart(2, '0')}`;
    return checked({ kind: 'daily', days: m[3]!.split(',').map(Number), time }, text);
  }
  return null;
}

function checked(selection: AutomationSelection, cron: string): AutomationSelection | null {
  return automationCron(selection) === cron ? selection : null;
}

// Source: Gregorian mean month = 365.2425 days / 12 — the average a monthly estimate is taken over.
const MEAN_MONTH_DAYS = 365.2425 / 12;
const MINUTES_PER_DAY = 1440;
const DAYS_PER_WEEK = 7;

export interface AutomationMonthlyEstimate {
  /** Mean runs in a month (rounded to one decimal). */
  readonly runsPerMonth: number;
  /** runsPerMonth × cost per run; null when the cost per run is unknown — never a guessed 0. */
  readonly usd: number | null;
}

/** Monthly runs ⊕ cost of a selection; a known per-run cost (e.g. a cost-badge total) turns into a monthly estimate. */
export function automationMonthlyEstimate(selection: AutomationSelection, costPerRunUsd?: number | null): AutomationMonthlyEstimate | null {
  if (!automationCron(selection)) return null;
  const runs = selection.kind === 'daily'
    ? new Set(selection.days).size * MEAN_MONTH_DAYS / DAYS_PER_WEEK
    : MEAN_MONTH_DAYS * MINUTES_PER_DAY / selection.minutes;
  const known = typeof costPerRunUsd === 'number' && Number.isFinite(costPerRunUsd) && costPerRunUsd >= 0;
  return {
    runsPerMonth: Math.round(runs * 10) / 10,
    usd: known ? Math.round(runs * costPerRunUsd * 100) / 100 : null,
  };
}
