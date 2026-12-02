// INVEST-SCHED-MARKET-HOURS (0.4.13 P2 · BOARD-TRIAGE-1129 SCHEDULE-TIME-MAP):
// Aligns 24x7 investment domain schedules (`market-posture` */5, `price-guard` */10)
// to KR (KRX + NXT) & US (NYSE/NASDAQ pre/regular/after) market-hours windows.
// Single market clock source of truth: `marketSessions()` in `./finance.js`.

import { marketSessions, type MarketSessions } from './finance.js';

export type InvestmentMarketWindowMode = 'exchange-sessions' | 'regular-only';

export interface InvestmentMarketWindowStatus {
  readonly open: boolean;
  readonly mode: InvestmentMarketWindowMode;
  readonly activeMarkets: readonly ('KR' | 'US')[];
  readonly krSession: string;
  readonly usSession: string;
  readonly krHoliday: boolean;
  readonly usHoliday: boolean;
  readonly kstLabel: string;
  readonly etLabel: string;
  readonly reason: string;
}

export interface InvestmentScheduleAlignmentSpec {
  readonly jobId: 'market-posture' | 'price-guard';
  readonly scriptPath: string;
  readonly cadenceMinutes: 5 | 10;
  readonly legacyCron: string;
  /** Coarse KST cron windows eliminating Sat 11:00–Mon 07:59 KST (~46h/wk) at cron level. */
  readonly alignedCronsKst: readonly string[];
  readonly cliFlag: '--market-hours-only';
}

/**
 * Canonical KST market-hours cron windows for investment cycles:
 *   - Mon 08:00–23:55 KST (KR NXT opens 08:00 KST; Mon 00:00–07:59 KST is Sun ET closed)
 *   - Tue–Fri 00:00–23:55 KST (continuous US after/KR NXT/KR regular/US pre/US regular)
 *   - Sat 00:00–10:55 KST (covers Fri US after-hours close at 09:00 DST / 10:00 Std KST)
 * Runtime `--market-hours-only` gate eliminates KRX/NYSE holidays and Sat 09:05–10:55 DST ticks
 * so off-hours executions are strictly 0 while missed in-session slots are strictly 0.
 */
export const INVESTMENT_MARKET_HOURS_SCHEDULES: Readonly<Record<'market-posture' | 'price-guard', InvestmentScheduleAlignmentSpec>> = {
  'market-posture': {
    jobId: 'market-posture',
    scriptPath: 'scripts/market-posture-cycle.ts',
    cadenceMinutes: 5,
    legacyCron: '*/5 * * * *',
    alignedCronsKst: [
      '*/5 8-23 * * 1',
      '*/5 * * * 2-5',
      '*/5 0-10 * * 6',
    ],
    cliFlag: '--market-hours-only',
  },
  'price-guard': {
    jobId: 'price-guard',
    scriptPath: 'scripts/price-guard-cycle.ts',
    cadenceMinutes: 10,
    legacyCron: '*/10 * * * *',
    alignedCronsKst: [
      '*/10 8-23 * * 1',
      '*/10 * * * 2-5',
      '*/10 0-10 * * 6',
    ],
    cliFlag: '--market-hours-only',
  },
};

/** Evaluates whether `now` falls inside an active KR/US investment market session. */
export function evaluateInvestmentMarketWindow(
  now: Date = new Date(),
  mode: InvestmentMarketWindowMode = 'exchange-sessions',
  sessionsOverride?: MarketSessions,
): InvestmentMarketWindowStatus {
  const s = sessionsOverride ?? marketSessions(now);
  const krOpen = mode === 'regular-only' ? s.kr === 'OPEN' : s.krLive;
  const usOpen = mode === 'regular-only' ? s.us.startsWith('OPEN') : s.usLive;
  const activeMarkets: ('KR' | 'US')[] = [];
  if (krOpen) activeMarkets.push('KR');
  if (usOpen) activeMarkets.push('US');
  const open = activeMarkets.length > 0;
  const reason = open
    ? `active:${activeMarkets.join('+')} (KR=${s.kr} · US=${s.us})`
    : `market-closed (KR=${s.kr} · US=${s.us})`;
  return {
    open,
    mode,
    activeMarkets,
    krSession: s.kr,
    usSession: s.us,
    krHoliday: s.krHoliday,
    usHoliday: s.usHoliday,
    kstLabel: s.kstLabel,
    etLabel: s.etLabel,
    reason,
  };
}

/** True iff CLI args or env request market-hours-only gating. */
export function isMarketHoursGateRequested(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (argv.includes('--force-off-hours')) return false;
  if (argv.includes('--market-hours-only')) return true;
  const flag = env.ELANOUS_INVEST_MARKET_HOURS?.trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

interface KstClockParts {
  readonly minute: number;
  readonly hour: number;
  readonly dayOfMonth: number;
  readonly month: number;
  readonly dayOfWeek: number; // 0=Sun..6=Sat
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

const KST_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function kstClockParts(date: Date): KstClockParts {
  const parts = KST_PARTS_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  return {
    minute: Number(get('minute')),
    hour: Number(get('hour')),
    dayOfMonth: Number(get('day')),
    month: Number(get('month')),
    dayOfWeek: WEEKDAY_INDEX[get('weekday')] ?? 0,
  };
}

function matchCronField(field: string, value: number, min: number, max: number): boolean {
  for (const rawPart of field.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return false;
    let start = min;
    let end = max;
    if (rangePart !== '*') {
      if (rangePart!.includes('-')) {
        const [a, b] = rangePart!.split('-').map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b)) return false;
        start = a!;
        end = b!;
      } else {
        const single = Number(rangePart);
        if (!Number.isInteger(single)) return false;
        start = single;
        end = stepPart !== undefined ? max : single;
      }
    }
    if (value >= start && value <= end && (value - start) % step === 0) {
      return true;
    }
  }
  return false;
}

/** Evaluates a standard 5-field cron expression in Asia/Seoul (KST). */
export function matchesKstCron(expr: string, now: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  const k = kstClockParts(now);
  const dowMatch = matchCronField(dowF, k.dayOfWeek, 0, 6)
    || (k.dayOfWeek === 0 && matchCronField(dowF, 7, 0, 7));
  return (
    matchCronField(minF, k.minute, 0, 59)
    && matchCronField(hourF, k.hour, 0, 23)
    && matchCronField(domF, k.dayOfMonth, 1, 31)
    && matchCronField(monF, k.month, 1, 12)
    && dowMatch
  );
}

export interface ScheduleTimeMapMeasurement {
  readonly jobId: 'market-posture' | 'price-guard';
  readonly startIso: string;
  readonly durationHours: number;
  readonly mode: InvestmentMarketWindowMode;
  readonly baseline24x7Ticks: number;
  readonly alignedCronTicks: number;
  readonly inSessionExpectedSlots: number;
  readonly inSessionExecutions: number;
  readonly offHoursExecutions: number;
  readonly offHoursSuppressedByCron: number;
  readonly offHoursSuppressedByGate: number;
  readonly missedInSessionSlots: number;
}

/**
 * Re-measures the schedule time-map minute by minute over `[startIso, startIso + durationHours)`
 * comparing 24x7 baseline vs aligned KST crons + runtime `--market-hours-only` gate.
 */
export function measureMarketHoursTimeMap(input: {
  readonly spec: InvestmentScheduleAlignmentSpec;
  readonly startIso: string;
  readonly durationHours: number;
  readonly mode?: InvestmentMarketWindowMode;
  readonly runtimeGateEnabled?: boolean;
}): ScheduleTimeMapMeasurement {
  const mode = input.mode ?? 'exchange-sessions';
  const runtimeGateEnabled = input.runtimeGateEnabled ?? true;
  const startMs = Date.parse(input.startIso);
  const totalMinutes = input.durationHours * 60;

  let baseline24x7Ticks = 0;
  let alignedCronTicks = 0;
  let inSessionExpectedSlots = 0;
  let inSessionExecutions = 0;
  let offHoursExecutions = 0;
  let offHoursSuppressedByGate = 0;

  for (let offset = 0; offset < totalMinutes; offset += 1) {
    const t = new Date(startMs + offset * 60_000);
    const baselineHit = matchesKstCron(input.spec.legacyCron, t);
    const alignedHit = input.spec.alignedCronsKst.some((expr) => matchesKstCron(expr, t));
    if (!baselineHit && !alignedHit) continue;
    const windowOpen = evaluateInvestmentMarketWindow(t, mode).open;

    if (baselineHit) {
      baseline24x7Ticks += 1;
      if (windowOpen) inSessionExpectedSlots += 1;
    }
    if (alignedHit) {
      alignedCronTicks += 1;
      if (windowOpen) {
        inSessionExecutions += 1;
      } else if (runtimeGateEnabled) {
        offHoursSuppressedByGate += 1;
      } else {
        offHoursExecutions += 1;
      }
    }
  }

  return {
    jobId: input.spec.jobId,
    startIso: input.startIso,
    durationHours: input.durationHours,
    mode,
    baseline24x7Ticks,
    alignedCronTicks,
    inSessionExpectedSlots,
    inSessionExecutions,
    offHoursExecutions,
    offHoursSuppressedByCron: baseline24x7Ticks - alignedCronTicks,
    offHoursSuppressedByGate,
    missedInSessionSlots: inSessionExpectedSlots - inSessionExecutions,
  };
}

export interface CrontabAlignmentPreview {
  readonly text: string;
  readonly rewrittenJobs: readonly ('market-posture' | 'price-guard')[];
  readonly untouchedLines: number;
}

/**
 * Pure non-mutating preview that rewrites 24x7 `market-posture-cycle.ts` and `price-guard-cycle.ts`
 * crontab entries into market-hours aligned entries with `--market-hours-only` (for CEO/OP approval).
 */
export function rewriteCrontabToMarketHours(crontabText: string): CrontabAlignmentPreview {
  const outLines: string[] = [];
  const rewrittenJobs: ('market-posture' | 'price-guard')[] = [];
  let untouchedLines = 0;

  const specs = [
    INVESTMENT_MARKET_HOURS_SCHEDULES['market-posture'],
    INVESTMENT_MARKET_HOURS_SCHEDULES['price-guard'],
  ] as const;

  for (const line of crontabText.split('\n')) {
    const trimmed = line.trim();
    const matchedSpec = (!trimmed || trimmed.startsWith('#'))
      ? undefined
      : specs.find((spec) => trimmed.startsWith(`${spec.legacyCron} `) && trimmed.includes(spec.scriptPath));

    if (!matchedSpec) {
      outLines.push(line);
      untouchedLines += 1;
      continue;
    }

    const commandBody = trimmed.slice(matchedSpec.legacyCron.length).trim();
    const gatedCommand = commandBody.includes(matchedSpec.cliFlag)
      ? commandBody
      : commandBody.replace(matchedSpec.scriptPath, `${matchedSpec.scriptPath} ${matchedSpec.cliFlag}`);

    for (const cronExpr of matchedSpec.alignedCronsKst) {
      outLines.push(`${cronExpr} ${gatedCommand}`);
    }
    rewrittenJobs.push(matchedSpec.jobId);
  }

  return {
    text: outLines.join('\n'),
    rewrittenJobs,
    untouchedLines,
  };
}
