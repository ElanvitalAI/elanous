/**
 * RELEASE-WINDOW-QUIET (0.4.5 P1 · SCHEDULE-TIME-MAP.md ALIGN).
 *
 * Pure policy loader, quiet-window guard (cut T-1h 03:00 through publish+30m 06:30 KST),
 * schedule aligner (night-chain -> 00:30, backup -> 02:20, internal-dist -> install event,
 * Monday 06:00 pair -> 07:30 / 07:45, hourly :00 stampede offset spreading), and fail-closed
 * comparator against SCHEDULE-TIME-MAP.md.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const RELEASE_WINDOW_QUIET_POLICY_REL = 'graphs/policies/release-window-quiet.yaml';

export interface QuietWindowSpec {
  readonly start: string;
  readonly end: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly timezone: string;
}

export interface AlignRule {
  readonly id: string;
  readonly group: 'night-chain' | 'backup' | 'internal-dist' | 'monday-publish-slot';
  readonly fromCron: string;
  readonly toKind: 'cron' | 'event';
  readonly toCron?: string;
  readonly toTime?: string;
  readonly events?: readonly string[];
}

export interface HourlyZeroSpreadPolicy {
  readonly maxPerMinute: number;
  readonly candidateMinutes: readonly number[];
}

export interface ReleaseWindowQuietPolicy {
  readonly version: 1;
  readonly quietWindow: QuietWindowSpec;
  readonly exemptGraphs: readonly string[];
  readonly alignRules: readonly AlignRule[];
  readonly hourlyZeroSpread: HourlyZeroSpreadPolicy;
}

export interface ScheduleEntry {
  readonly id: string;
  readonly kind?: 'cron' | 'event';
  readonly cron?: string | null;
  readonly events?: readonly string[];
  readonly exempt?: boolean;
}

export interface ScheduleMoveRecord {
  readonly id: string;
  readonly group: AlignRule['group'];
  readonly fromCron: string;
  readonly toKind: 'cron' | 'event';
  readonly toCron: string | null;
  readonly toTime: string | null;
  readonly events: readonly string[];
}

export interface HourlySpreadRecord {
  readonly id: string;
  readonly fromCron: string;
  readonly toCron: string;
  readonly minute: number;
}

export interface ScheduleAlignResult {
  readonly entries: readonly ScheduleEntry[];
  readonly moves: readonly ScheduleMoveRecord[];
  readonly eventConversions: readonly ScheduleMoveRecord[];
  readonly spreadOffsets: readonly HourlySpreadRecord[];
  readonly quietWindowViolations: readonly string[];
  readonly hourlyZeroCountBefore: number;
  readonly hourlyZeroCountAfter: number;
  readonly maxMinuteBucketAfter: number;
  readonly minuteBucketsAfter: Readonly<Record<number, number>>;
}

export interface ScheduleTimeMapAnchors {
  readonly quietStart: string;
  readonly quietEnd: string;
  readonly nightChainStart: string;
  readonly backupTime: string;
  readonly mondayFirst: string;
  readonly mondaySecond: string;
  readonly internalDistEventDriven: boolean;
  readonly hourlyZeroSpreadDeclared: boolean;
}

export interface ReleaseWindowQuietVerdict {
  readonly pass: boolean;
  readonly verdict: 'pass' | 'fail' | 'hold-uncomparable';
  readonly reason: string;
  readonly mismatches: readonly string[];
  readonly aligned: ScheduleAlignResult | null;
  readonly mapAnchors: ScheduleTimeMapAnchors | null;
}

export const releaseWindowQuietPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, RELEASE_WINDOW_QUIET_POLICY_REL);

export function parseClockHHMM(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) throw new Error(`release-window-quiet policy: invalid HH:MM clock ${JSON.stringify(hhmm)}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatClockHHMM(totalMinute: number): string {
  const h = Math.floor(totalMinute / 60);
  const m = totalMinute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function parseReleaseWindowQuietPolicy(yamlText: string): ReleaseWindowQuietPolicy {
  const doc = (parseYaml(yamlText) ?? {}) as Record<string, unknown>;
  if (doc.version !== 1) throw new Error('release-window-quiet policy: version must be 1');

  const qw = (doc.quiet_window ?? {}) as Record<string, unknown>;
  if (typeof qw.start !== 'string' || typeof qw.end !== 'string' || typeof qw.timezone !== 'string' || !qw.timezone.trim()) {
    throw new Error('release-window-quiet policy: quiet_window requires start, end, timezone');
  }
  const startMinute = parseClockHHMM(qw.start);
  const endMinute = parseClockHHMM(qw.end);
  if (startMinute >= endMinute) {
    throw new Error(`release-window-quiet policy: quiet_window start (${qw.start}) must precede end (${qw.end})`);
  }

  const exemptRaw = doc.exempt_graphs;
  if (!Array.isArray(exemptRaw) || !exemptRaw.length || !exemptRaw.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error('release-window-quiet policy: exempt_graphs must be a non-empty string list');
  }

  const rulesRaw = doc.align_rules;
  if (!Array.isArray(rulesRaw) || !rulesRaw.length) {
    throw new Error('release-window-quiet policy: align_rules must be a non-empty list');
  }
  const validGroups = new Set(['night-chain', 'backup', 'internal-dist', 'monday-publish-slot']);
  const seenIds = new Set<string>();
  const alignRules: AlignRule[] = rulesRaw.map((raw, idx) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const group = typeof r.group === 'string' ? r.group.trim() : '';
    const fromCron = typeof r.from_cron === 'string' ? r.from_cron.trim() : '';
    const toKind = r.to_kind;
    if (!id || seenIds.has(id)) throw new Error(`release-window-quiet policy: duplicate or empty align_rules[${idx}].id`);
    seenIds.add(id);
    if (!validGroups.has(group)) throw new Error(`release-window-quiet policy: invalid group on ${id}`);
    if (!fromCron) throw new Error(`release-window-quiet policy: missing from_cron on ${id}`);
    if (toKind === 'cron') {
      const toCron = typeof r.to_cron === 'string' ? r.to_cron.trim() : '';
      const toTime = typeof r.to_time === 'string' ? r.to_time.trim() : '';
      if (!toCron || !toTime) throw new Error(`release-window-quiet policy: cron rule ${id} needs to_cron and to_time`);
      parseClockHHMM(toTime);
      return { id, group: group as AlignRule['group'], fromCron, toKind, toCron, toTime };
    }
    if (toKind === 'event') {
      const events = r.events;
      if (!Array.isArray(events) || !events.length || !events.every((e) => typeof e === 'string' && e.trim().length > 0)) {
        throw new Error(`release-window-quiet policy: event rule ${id} needs non-empty events list`);
      }
      return { id, group: group as AlignRule['group'], fromCron, toKind, events: events.map((e) => e.trim()) };
    }
    throw new Error(`release-window-quiet policy: invalid to_kind on ${id}`);
  });

  const spread = (doc.hourly_zero_spread ?? {}) as Record<string, unknown>;
  const maxPerMinute = spread.max_per_minute;
  const candidates = spread.candidate_minutes;
  if (typeof maxPerMinute !== 'number' || !Number.isInteger(maxPerMinute) || maxPerMinute < 1) {
    throw new Error('release-window-quiet policy: hourly_zero_spread.max_per_minute must be an integer >= 1');
  }
  if (
    !Array.isArray(candidates)
    || !candidates.length
    || !candidates.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 59)
  ) {
    throw new Error('release-window-quiet policy: hourly_zero_spread.candidate_minutes must be integers in 1..59');
  }

  return {
    version: 1,
    quietWindow: { start: qw.start.trim(), end: qw.end.trim(), startMinute, endMinute, timezone: qw.timezone.trim() },
    exemptGraphs: exemptRaw.map((v) => v.trim()),
    alignRules,
    hourlyZeroSpread: { maxPerMinute, candidateMinutes: [...candidates] },
  };
}

export function loadReleaseWindowQuietPolicy(repoRoot = resolve(import.meta.dir, '../..')): ReleaseWindowQuietPolicy {
  const path = releaseWindowQuietPolicyPath(repoRoot);
  return parseReleaseWindowQuietPolicy(readFileSync(path, 'utf8'));
}

function expandFieldValues(field: string, min: number, max: number): number[] {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rangePart, stepPart] = trimmed.split('/');
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return [];
    let lo = min;
    let hi = max;
    if (rangePart !== '*') {
      const dash = rangePart!.indexOf('-');
      if (dash >= 0) {
        lo = Number(rangePart!.slice(0, dash));
        hi = Number(rangePart!.slice(dash + 1));
      } else {
        lo = Number(rangePart);
        hi = stepPart ? max : lo;
      }
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) return [];
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** Extract fixed daily/weekly wallclock HH:MM firing minutes for a 5-field cron (excluding sub-hourly wildcard hours). */
export function fixedCronClockMinutes(cron: string): number[] {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return [];
  const [minField, hourField] = fields;
  if (!minField || !hourField || hourField === '*' || hourField.startsWith('*/')) return [];
  const mins = expandFieldValues(minField, 0, 59);
  const hours = expandFieldValues(hourField, 0, 23);
  const result: number[] = [];
  for (const h of hours) {
    for (const m of mins) result.push(h * 60 + m);
  }
  return result;
}

export function isMinuteInQuietWindow(minuteOfDay: number, policy: ReleaseWindowQuietPolicy): boolean {
  return minuteOfDay >= policy.quietWindow.startMinute && minuteOfDay < policy.quietWindow.endMinute;
}

export function isCronInQuietWindow(cron: string, policy: ReleaseWindowQuietPolicy): boolean {
  const mins = fixedCronClockMinutes(cron);
  return mins.some((m) => isMinuteInQuietWindow(m, policy));
}

export function kstMinuteOfDay(now: Date): number {
  const kstMs = now.getTime() + 9 * 60 * 60 * 1000;
  const kst = new Date(kstMs);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

export function isNowInQuietWindow(now: Date, policy: ReleaseWindowQuietPolicy): boolean {
  return isMinuteInQuietWindow(kstMinuteOfDay(now), policy);
}

export function isQuietWindowExempt(graphId: string, policy: ReleaseWindowQuietPolicy): boolean {
  return policy.exemptGraphs.includes(graphId);
}

/** True for recurring top-of-hour (:00) crons that drive the :00 stampede (e.g., `0 * * * *`, `0 *\/2 * * *`, `0 8-20 * * *`). */
export function isHourlyZeroCron(cron: string): boolean {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minField, hourField] = fields;
  if (minField !== '0') return false;
  if (hourField === '*' || hourField!.startsWith('*/') || hourField!.includes('-') || hourField!.includes(',')) {
    return true;
  }
  return false;
}

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Align a schedule table against the RELEASE-WINDOW-QUIET policy:
 *  1) Applies explicit quiet-window moves (night-chain -> 00:30+, backup -> 02:20, Monday 06:00 -> 07:30/07:45).
 *  2) Converts internal-dist from quiet-window cron to install/publish event trigger.
 *  3) Spreads non-exempt hourly :00 stampede crons deterministically across non-:00 candidate minutes.
 */
export function alignScheduleTable(
  inputEntries: readonly ScheduleEntry[],
  policy: ReleaseWindowQuietPolicy,
): ScheduleAlignResult {
  const ruleById = new Map(policy.alignRules.map((r) => [r.id, r]));
  const moves: ScheduleMoveRecord[] = [];
  const eventConversions: ScheduleMoveRecord[] = [];
  const spreadOffsets: HourlySpreadRecord[] = [];
  const minuteBuckets: Record<number, number> = {};

  let hourlyZeroCountBefore = 0;
  for (const entry of inputEntries) {
    if ((entry.kind ?? 'cron') === 'cron' && entry.cron && isHourlyZeroCron(entry.cron)) {
      hourlyZeroCountBefore += 1;
    }
  }

  const intermediate: ScheduleEntry[] = inputEntries.map((entry) => {
    const rule = ruleById.get(entry.id);
    if (!rule) return { ...entry, kind: entry.kind ?? 'cron' };
    if (rule.toKind === 'event') {
      const rec: ScheduleMoveRecord = {
        id: entry.id,
        group: rule.group,
        fromCron: entry.cron ?? rule.fromCron,
        toKind: 'event',
        toCron: null,
        toTime: null,
        events: [...(rule.events ?? [])],
      };
      moves.push(rec);
      eventConversions.push(rec);
      return { id: entry.id, kind: 'event', cron: null, events: [...(rule.events ?? [])], exempt: entry.exempt };
    }
    const rec: ScheduleMoveRecord = {
      id: entry.id,
      group: rule.group,
      fromCron: entry.cron ?? rule.fromCron,
      toKind: 'cron',
      toCron: rule.toCron ?? null,
      toTime: rule.toTime ?? null,
      events: [],
    };
    moves.push(rec);
    return { ...entry, kind: 'cron', cron: rule.toCron ?? entry.cron };
  });

  // Deterministic spread of non-exempt hourly :00 crons across candidate minutes.
  const candidates = policy.hourlyZeroSpread.candidateMinutes;
  const maxPerMin = policy.hourlyZeroSpread.maxPerMinute;

  const entries: ScheduleEntry[] = intermediate.map((entry) => {
    if (entry.kind !== 'cron' || !entry.cron) return entry;
    if (entry.exempt || isQuietWindowExempt(entry.id, policy)) return entry;
    if (!isHourlyZeroCron(entry.cron)) return entry;

    const startIdx = stableHash(entry.id) % candidates.length;
    let chosenMinute = candidates[startIdx]!;
    for (let step = 0; step < candidates.length; step++) {
      const cand = candidates[(startIdx + step) % candidates.length]!;
      const used = minuteBuckets[cand] ?? 0;
      if (used < maxPerMin) {
        chosenMinute = cand;
        break;
      }
      // Fallback: pick the least-loaded candidate if all reached maxPerMin.
      if (used < (minuteBuckets[chosenMinute] ?? 0)) {
        chosenMinute = cand;
      }
    }
    minuteBuckets[chosenMinute] = (minuteBuckets[chosenMinute] ?? 0) + 1;
    const fields = entry.cron.trim().split(/\s+/);
    const toCron = `${chosenMinute} ${fields.slice(1).join(' ')}`;
    spreadOffsets.push({ id: entry.id, fromCron: entry.cron, toCron, minute: chosenMinute });
    return { ...entry, cron: toCron };
  });

  const quietWindowViolations: string[] = [];
  let hourlyZeroCountAfter = 0;
  for (const entry of entries) {
    if (entry.kind !== 'cron' || !entry.cron) continue;
    if (!entry.exempt && !isQuietWindowExempt(entry.id, policy) && isCronInQuietWindow(entry.cron, policy)) {
      quietWindowViolations.push(`${entry.id}:${entry.cron}`);
    }
    if (isHourlyZeroCron(entry.cron)) hourlyZeroCountAfter += 1;
  }

  const maxMinuteBucketAfter = Object.values(minuteBuckets).reduce((acc, n) => (n > acc ? n : acc), 0);

  return {
    entries,
    moves,
    eventConversions,
    spreadOffsets,
    quietWindowViolations,
    hourlyZeroCountBefore,
    hourlyZeroCountAfter,
    maxMinuteBucketAfter,
    minuteBucketsAfter: minuteBuckets,
  };
}

/**
 * Parse SCHEDULE-TIME-MAP.md alignment anchors.
 * Throws if any required anchor is absent so a corrupted or unreadable map fails closed.
 */
export function parseScheduleTimeMap(markdownText: string): ScheduleTimeMapAnchors {
  if (!markdownText.trim()) throw new Error('time-map-empty');
  const has = (token: string): boolean => markdownText.includes(token);
  const quietWindowOk = has('03:00') && has('06:30');
  const nightChainOk = has('00:30');
  const backupOk = has('02:20');
  const mondayOk = has('06:00') && has('07:30') && has('07:45');
  const internalDistEventDriven = has('publish-internal-dist') && (has('installed-version') || has('설치 사건'));
  const hourlyZeroSpreadDeclared = has(':00') && (has('35~38') || has('폭주'));

  if (!quietWindowOk || !nightChainOk || !backupOk || !mondayOk || !internalDistEventDriven || !hourlyZeroSpreadDeclared) {
    throw new Error('time-map-missing-anchors');
  }
  return {
    quietStart: '03:00',
    quietEnd: '06:30',
    nightChainStart: '00:30',
    backupTime: '02:20',
    mondayFirst: '07:30',
    mondaySecond: '07:45',
    internalDistEventDriven,
    hourlyZeroSpreadDeclared,
  };
}

/**
 * Fail-closed verification comparing an execution schedule table against SCHEDULE-TIME-MAP.md.
 * Any schedule or map read error yields `hold-uncomparable` (`pass: false`).
 */
export function verifyScheduleAgainstTimeMap(opts: {
  readonly scheduleEntries?: readonly ScheduleEntry[] | null;
  readonly scheduleReadError?: string;
  readonly timeMapText?: string | null;
  readonly timeMapReadError?: string;
  readonly policy: ReleaseWindowQuietPolicy;
}): ReleaseWindowQuietVerdict {
  if (opts.scheduleReadError || !opts.scheduleEntries) {
    return {
      pass: false,
      verdict: 'hold-uncomparable',
      reason: `schedule-read-failed:${opts.scheduleReadError ?? 'missing'}`,
      mismatches: [],
      aligned: null,
      mapAnchors: null,
    };
  }
  if (opts.timeMapReadError || typeof opts.timeMapText !== 'string') {
    return {
      pass: false,
      verdict: 'hold-uncomparable',
      reason: `time-map-read-failed:${opts.timeMapReadError ?? 'missing'}`,
      mismatches: [],
      aligned: null,
      mapAnchors: null,
    };
  }

  let mapAnchors: ScheduleTimeMapAnchors;
  try {
    mapAnchors = parseScheduleTimeMap(opts.timeMapText);
  } catch (error) {
    return {
      pass: false,
      verdict: 'hold-uncomparable',
      reason: `time-map-malformed:${error instanceof Error ? error.message : String(error)}`,
      mismatches: [],
      aligned: null,
      mapAnchors: null,
    };
  }

  const aligned = alignScheduleTable(opts.scheduleEntries, opts.policy);
  const mismatches: string[] = [];

  if (aligned.quietWindowViolations.length > 0) {
    mismatches.push(`quiet-window-violations:${aligned.quietWindowViolations.join(',')}`);
  }
  if (opts.policy.quietWindow.start !== mapAnchors.quietStart || opts.policy.quietWindow.end !== mapAnchors.quietEnd) {
    mismatches.push(`quiet-window-mismatch:policy=${opts.policy.quietWindow.start}-${opts.policy.quietWindow.end},map=${mapAnchors.quietStart}-${mapAnchors.quietEnd}`);
  }

  const byId = new Map(aligned.entries.map((e) => [e.id, e]));
  const moveById = new Map(aligned.moves.map((m) => [m.id, m]));

  const nightStart = moveById.get('memory-lifecycle');
  if (byId.has('memory-lifecycle') && nightStart?.toTime !== mapAnchors.nightChainStart) {
    mismatches.push(`night-chain-start:${nightStart?.toTime ?? 'unmoved'}!=${mapAnchors.nightChainStart}`);
  }
  const backupMove = moveById.get('elanous-backup');
  if (byId.has('elanous-backup') && backupMove?.toTime !== mapAnchors.backupTime) {
    mismatches.push(`backup-time:${backupMove?.toTime ?? 'unmoved'}!=${mapAnchors.backupTime}`);
  }
  const internalDist = byId.get('publish-internal-dist');
  if (internalDist && (internalDist.kind !== 'event' || !(internalDist.events ?? []).includes('installed-version.changed'))) {
    mismatches.push('publish-internal-dist-not-install-event');
  }
  const mon1 = moveById.get('verify-restore');
  if (byId.has('verify-restore') && mon1?.toTime !== mapAnchors.mondayFirst) {
    mismatches.push(`monday-first:${mon1?.toTime ?? 'unmoved'}!=${mapAnchors.mondayFirst}`);
  }
  const mon2 = moveById.get('buzz-dict-evolve');
  if (byId.has('buzz-dict-evolve') && mon2?.toTime !== mapAnchors.mondaySecond) {
    mismatches.push(`monday-second:${mon2?.toTime ?? 'unmoved'}!=${mapAnchors.mondaySecond}`);
  }
  if (aligned.hourlyZeroCountBefore > 0 && aligned.hourlyZeroCountAfter > 0) {
    mismatches.push(`hourly-zero-unspread:${aligned.hourlyZeroCountAfter}`);
  }
  if (aligned.maxMinuteBucketAfter > opts.policy.hourlyZeroSpread.maxPerMinute) {
    mismatches.push(`hourly-spread-bucket-exceeded:${aligned.maxMinuteBucketAfter}>${opts.policy.hourlyZeroSpread.maxPerMinute}`);
  }

  return {
    pass: mismatches.length === 0,
    verdict: mismatches.length === 0 ? 'pass' : 'fail',
    reason: mismatches.length === 0 ? 'aligned-with-schedule-time-map' : mismatches[0]!,
    mismatches,
    aligned,
    mapAnchors,
  };
}
