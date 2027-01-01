/** A conjunction of optional local days, local hours and comparisons against event fields. */
export type WhenComparison = Readonly<{ field: string; op: 'is' | 'is-not' | 'more' | 'less' | 'contains'; value: string }>;
export type RuleWhen = Readonly<{ zone?: string; from?: string; to?: string; days?: readonly number[]; time?: Readonly<{ start: string; end: string }>; comparisons?: readonly WhenComparison[] }>;
export type WhenFailure = 'day' | 'time' | 'comparison';
export type WhenResult = Readonly<{ holds: true }> | Readonly<{ holds: false; reason: WhenFailure; comparison?: number }>;

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clock = (v: unknown): v is string => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const minute = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3)); // not-policy: clock units

/** Reject malformed conditions rather than accidentally allowing an event through. */
export function checkWhen<T extends { zone: string }>(value: T): LegacyWhen;
export function checkWhen(value: unknown): RuleWhen;
export function checkWhen(value: unknown): RuleWhen {
  if (record(value) && ('zone' in value || 'from' in value || 'to' in value)) return checkLegacyWhen(value);
  if (!record(value) || Object.keys(value).some(k => !['days', 'time', 'comparisons'].includes(k))) throw new Error('when');
  const out: { days?: number[]; time?: { start: string; end: string }; comparisons?: WhenComparison[] } = {};
  if (value.days !== undefined) {
    if (!Array.isArray(value.days) || !value.days.length || value.days.some(d => !Number.isInteger(d) || d < 0 || d > 6) || new Set(value.days).size !== value.days.length) throw new Error('when'); // not-policy: weekdays are numbered Sunday through Saturday
    out.days = [...value.days];
  }
  if (value.time !== undefined) {
    if (!record(value.time) || Object.keys(value.time).some(k => !['start', 'end'].includes(k)) || !clock(value.time.start) || !clock(value.time.end) || value.time.start === value.time.end) throw new Error('when');
    out.time = { start: value.time.start, end: value.time.end };
  }
  if (value.comparisons !== undefined) {
    if (!Array.isArray(value.comparisons) || value.comparisons.length > 3) throw new Error('when'); // not-policy: form supports at most three comparisons
    out.comparisons = value.comparisons.map((c: unknown) => {
      if (!record(c) || Object.keys(c).some(k => !['field', 'op', 'value'].includes(k)) || typeof c.field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(c.field) || typeof c.value !== 'string' || !['is', 'is-not', 'more', 'less', 'contains'].includes(c.op as string)) throw new Error('when');
      return { field: c.field, op: c.op as WhenComparison['op'], value: c.value };
    });
  }
  return out;
}

const numeric = (s: string): number | null => {
  const raw = s.trim();
  if (raw.includes(',') && !/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw)) return null;
  const text = raw.replace(/,/g, '');
  if (!text || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

/** The end is exclusive; after midnight, an overnight span belongs to its starting day. */
export function evaluateWhen(when: RuleWhen | undefined, at: number, zone: string, fields: Readonly<Record<string, string>>): WhenResult {
  if (!when) return { holds: true };
  if (when.zone) { const failure = whenFailure(when as LegacyWhen, at, fields); return failure ? { holds: false, reason: failure === 'value' ? 'comparison' : failure } : { holds: true }; }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const part = (name: string): string => parts.find(p => p.type === name)?.value ?? '';
  let day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday'));
  const now = Number(part('hour')) * 60 + Number(part('minute')); // not-policy: clock units
  if (when.time) {
    const start = minute(when.time.start), end = minute(when.time.end);
    const overnight = start > end;
    if (!(overnight ? now >= start || now < end : now >= start && now < end)) return { holds: false, reason: 'time' };
    if (overnight && now < end) day = (day + 6) % 7; // not-policy: previous weekday in a seven-day week
  }
  if (when.days && !when.days.includes(day)) return { holds: false, reason: 'day' };
  for (const [index, c] of (when.comparisons ?? []).entries()) {
    const actual = Object.hasOwn(fields, c.field) ? fields[c.field] : undefined;
    let holds = false;
    if (typeof actual === 'string') {
      if (c.op === 'is') holds = actual === c.value;
      else if (c.op === 'is-not') holds = actual !== c.value;
      else if (c.op === 'contains') holds = actual.includes(c.value);
      else {
        const a = numeric(actual), b = numeric(c.value);
        holds = a !== null && b !== null && (c.op === 'more' ? a > b : a < b);
      }
    }
    if (!holds) return { holds: false, reason: 'comparison', comparison: index };
  }
  return { holds: true };
}

type LegacyComparison = Readonly<{ field: string; op: 'is' | 'is-not' | 'more' | 'less' | 'contains'; value: string }>;
type LegacyWhen = Readonly<{ days?: readonly number[]; from?: string; to?: string; zone: string; comparisons?: readonly LegacyComparison[] }>;
type LegacyFailure = 'day' | 'time' | 'value';

const legacyRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const legacyClock = (v: unknown): v is string => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const legacyMinute = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3)); // not-policy: clock units and positions

/** Reject malformed conditions rather than allowing a rule to run more broadly than intended. */
function checkLegacyWhen(value: unknown): LegacyWhen {
  if (!legacyRecord(value) || Object.keys(value).some(k => !['days', 'from', 'to', 'zone', 'comparisons'].includes(k))) throw new Error('when');
  if (typeof value.zone !== 'string' || !value.zone) throw new Error('when');
  try { new Intl.DateTimeFormat('en', { timeZone: value.zone }).format(0); } catch { throw new Error('when'); }
  if (value.days !== undefined && (!Array.isArray(value.days) || value.days.length === 0 || value.days.some(d => !Number.isInteger(d) || d < 0 || d > 6))) throw new Error('when'); // not-policy: weekday indexes Sunday through Saturday
  if ((value.from !== undefined || value.to !== undefined) && (!legacyClock(value.from) || !legacyClock(value.to) || value.from === value.to)) throw new Error('when');
  if (value.comparisons !== undefined && (!Array.isArray(value.comparisons) || value.comparisons.length > 3 || value.comparisons.some(c => !legacyRecord(c) || Object.keys(c).some(k => !['field', 'op', 'value'].includes(k)) || typeof c.field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(c.field) || !['is', 'is-not', 'more', 'less', 'contains'].includes(String(c.op)) || typeof c.value !== 'string'))) throw new Error('when'); // not-policy: comparison limit and existing field-name shape
  return value as LegacyWhen;
}

/** The selected day is the day on which a span starts, including its after-midnight part. */
export function whenFailure(when: LegacyWhen | undefined, at: number, fields: Readonly<Record<string, string>>): LegacyFailure | null {
  if (!when) return null;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: when.zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const part = (type: string): string => parts.find(p => p.type === type)?.value ?? '';
  let day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(part('weekday'));
  const now = Number(part('hour')) * 60 + Number(part('minute')); // not-policy: minutes per hour
  if (when.from && when.to) {
    const from = legacyMinute(when.from), to = legacyMinute(when.to);
    if (from > to && now < to) day = (day + 6) % 7; // not-policy: preceding weekday in a seven-day week
    if (when.days && !when.days.includes(day)) return 'day';
    if (!(from < to ? now >= from && now < to : now >= from || now < to)) return 'time';
  } else if (when.days && !when.days.includes(day)) return 'day';
  for (const c of when.comparisons ?? []) {
    if (!Object.prototype.hasOwnProperty.call(fields, c.field) || typeof fields[c.field] !== 'string') return 'value';
    const actual = fields[c.field]!;
    if (c.op === 'more' || c.op === 'less') {
      const number = (s: string): number => {
        const trimmed = s.trim();
        if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(trimmed)) return NaN;
        return Number(trimmed.replace(/,/g, ''));
      };
      const a = number(actual), b = number(c.value);
      if (!Number.isFinite(a) || !Number.isFinite(b) || !(c.op === 'more' ? a > b : a < b)) return 'value';
    } else if (!(c.op === 'is' ? actual === c.value : c.op === 'is-not' ? actual !== c.value : actual.includes(c.value))) return 'value';
  }
  return null;
}
