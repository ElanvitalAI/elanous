// INVEST-SCHED-MARKET-HOURS (0.4.13 P2 · BOARD-TRIAGE-1129 SCHEDULE-TIME-MAP) E4 verification:
//   - Re-measures 168h weekly schedule time-maps in both US DST & Standard Time + KRX/NYSE/joint holidays
//   - Proves off-hours executions === 0 (`장외 시간 발화 0`) and missed in-session slots === 0 (`장중 결과 누락 0`)
//   - Verifies pure crontab alignment preview against `src/loops/__fixtures__/crontab-hq-1201.txt` (zero live host mutation)
//   - Verifies `runMarketPostureCycle` & `runPriceGuardCycle` `--market-hours-only` gate skips off-hours cleanly & runs in-session.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateInvestmentMarketWindow,
  INVESTMENT_MARKET_HOURS_SCHEDULES,
  isMarketHoursGateRequested,
  matchesKstCron,
  measureMarketHoursTimeMap,
  rewriteCrontabToMarketHours,
} from './market-hours-schedule.js';
import type { RegimeVector } from './regime-synth.js';
import { runMarketPostureCycle } from '../../scripts/market-posture-cycle.js';
import { runPriceGuardCycle } from '../../scripts/price-guard-cycle.js';

function sampleRegime(asOf: string): RegimeVector {
  return {
    axes: [],
    composite: 0.1,
    regimeLabel: 'NEUTRAL',
    transition: false,
    transitionAxes: [],
    asOf,
  };
}

describe('INVEST-SCHED-MARKET-HOURS: schedule time-map & market-hours gate E4', () => {
  test('168h weekly time-map (US DST & US Standard Time) proves off-hours firing = 0 and missed in-session = 0', () => {
    const weeks = [
      // US DST week (Mon 2026-06-08 00:00 KST .. Mon 2026-06-15 00:00 KST)
      { label: 'dst-week', startIso: '2026-06-08T00:00:00+09:00' },
      // US Standard Time week (Mon 2026-12-07 00:00 KST .. Mon 2026-12-14 00:00 KST)
      { label: 'std-week', startIso: '2026-12-07T00:00:00+09:00' },
    ] as const;

    for (const week of weeks) {
      const posture = measureMarketHoursTimeMap({
        spec: INVESTMENT_MARKET_HOURS_SCHEDULES['market-posture'],
        startIso: week.startIso,
        durationHours: 168,
      });
      const priceGuard = measureMarketHoursTimeMap({
        spec: INVESTMENT_MARKET_HOURS_SCHEDULES['price-guard'],
        startIso: week.startIso,
        durationHours: 168,
      });

      // Full 168h baseline ticks: 168 * 12 = 2016 (*/5), 168 * 6 = 1008 (*/10)
      expect([posture.baseline24x7Ticks, priceGuard.baseline24x7Ticks]).toEqual([2016, 1008]);
      // Strict done-when: 장외 시간 발화 0 · 장중 결과 누락 0
      expect([posture.offHoursExecutions, posture.missedInSessionSlots]).toEqual([0, 0]);
      expect([priceGuard.offHoursExecutions, priceGuard.missedInSessionSlots]).toEqual([0, 0]);
      // Cron-level weekend suppression eliminates Sat 11:00..Mon 07:59 KST (45h = 540 ticks for */5, 270 for */10)
      expect([posture.offHoursSuppressedByCron, priceGuard.offHoursSuppressedByCron]).toEqual([540, 270]);
      expect(posture.inSessionExecutions).toBe(posture.inSessionExpectedSlots);
      expect(priceGuard.inSessionExecutions).toBe(priceGuard.inSessionExpectedSlots);
    }
  });

  test('KRX holiday, NYSE holiday, and joint holiday (2026-01-01) have zero off-hours firings and zero missed in-session slots', () => {
    // Joint holiday: 2026-01-01 15:00 KST = 2026-01-01 01:00 ET (Jan 1 in both KRX and NYSE calendars)
    const jan1Day = evaluateInvestmentMarketWindow(new Date('2026-01-01T15:00:00+09:00'));
    expect([jan1Day.open, jan1Day.krHoliday, jan1Day.usHoliday, jan1Day.activeMarkets]).toEqual([false, true, true, []]);

    // KRX holiday (2026-03-02 대체공휴일): KR closed during daytime, US opens in evening
    const krHolDay = evaluateInvestmentMarketWindow(new Date('2026-03-02T11:00:00+09:00'));
    expect([krHolDay.open, krHolDay.krHoliday, krHolDay.activeMarkets]).toEqual([false, true, []]);
    const krHolUsOpen = evaluateInvestmentMarketWindow(new Date('2026-03-02T23:30:00+09:00'));
    expect([krHolUsOpen.open, krHolUsOpen.activeMarkets]).toEqual([true, ['US']]);

    // NYSE holiday (2026-07-03 Independence Day observed): KR open daytime, US closed overnight
    const usHolKrOpen = evaluateInvestmentMarketWindow(new Date('2026-07-03T11:00:00+09:00'));
    expect([usHolKrOpen.open, usHolKrOpen.activeMarkets]).toEqual([true, ['KR']]);
    const usHolUsClosed = evaluateInvestmentMarketWindow(new Date('2026-07-03T23:30:00+09:00'));
    expect([usHolUsClosed.open, usHolUsClosed.usHoliday, usHolUsClosed.activeMarkets]).toEqual([false, true, []]);

    // 24h time-map across KRX holiday proves 0 off-hours firings and 0 missed US session slots
    const krHolMap = measureMarketHoursTimeMap({
      spec: INVESTMENT_MARKET_HOURS_SCHEDULES['market-posture'],
      startIso: '2026-03-02T00:00:00+09:00',
      durationHours: 24,
    });
    expect([krHolMap.offHoursExecutions, krHolMap.missedInSessionSlots]).toEqual([0, 0]);

    // Sunday KST matches zero aligned cron expressions
    expect(INVESTMENT_MARKET_HOURS_SCHEDULES['market-posture'].alignedCronsKst.some((expr) =>
      matchesKstCron(expr, new Date('2026-06-14T14:00:00+09:00')))).toBe(false);
  });

  test('pure crontab alignment preview rewrites only market-posture & price-guard from HQ fixture without mutating other lines', () => {
    const fixturePath = join(import.meta.dir, '../loops/__fixtures__/crontab-hq-1201.txt');
    const raw = readFileSync(fixturePath, 'utf8');
    const preview = rewriteCrontabToMarketHours(raw);

    expect(preview.rewrittenJobs).toEqual(['price-guard', 'market-posture']);
    expect(preview.text).toContain('*/5 8-23 * * 1 ');
    expect(preview.text).toContain('*/5 * * * 2-5 ');
    expect(preview.text).toContain('*/5 0-10 * * 6 ');
    expect(preview.text).toContain('scripts/market-posture-cycle.ts --market-hours-only');
    expect(preview.text).toContain('*/10 8-23 * * 1 ');
    expect(preview.text).toContain('scripts/price-guard-cycle.ts --market-hours-only');
    const lines = preview.text.split('\n');
    expect(lines.some((line) => line.startsWith('*/5 * * * * ') && line.includes('market-posture-cycle.ts'))).toBe(false);
    expect(lines.some((line) => line.startsWith('*/10 * * * * ') && line.includes('price-guard-cycle.ts'))).toBe(false);
    // Line count increased by +4 (each 1 legacy line -> 3 aligned lines: +2 * 2 = +4)
    expect(lines.length).toBe(raw.split('\n').length + 4);
  });

  test('market-posture & price-guard cycles skip off-hours with 0 quote/publish calls and execute normally in-session', () => {
    expect([
      isMarketHoursGateRequested(['--market-hours-only'], {}),
      isMarketHoursGateRequested([], { ELANOUS_INVEST_MARKET_HOURS: '1' }),
      isMarketHoursGateRequested(['--market-hours-only', '--force-off-hours'], { ELANOUS_INVEST_MARKET_HOURS: '1' }),
      isMarketHoursGateRequested([], {}),
    ]).toEqual([true, true, false, false]);

    const sundayKst = '2026-06-14T15:00:00+09:00';
    const krxOpenKst = '2026-06-09T10:30:00+09:00';

    // Market-posture off-hours -> skipped cleanly without loading regime or publishing
    let posturePublished = 0;
    const postureOff = runMarketPostureCycle({
      marketHoursOnly: true,
      now: () => Date.parse(sundayKst),
      loadRegime: () => sampleRegime(sundayKst),
      publish: () => { posturePublished += 1; return { ok: true }; },
    });
    expect([postureOff.published, postureOff.skippedMarketClosed, posturePublished]).toEqual([false, true, 0]);

    // Market-posture in-session -> runs & publishes normally
    const postureOn = runMarketPostureCycle({
      marketHoursOnly: true,
      now: () => Date.parse(krxOpenKst),
      loadRegime: () => sampleRegime(krxOpenKst),
      load: () => null,
      publish: () => { posturePublished += 1; return { ok: true }; },
    });
    expect([postureOn.published, postureOn.skippedMarketClosed ?? false, posturePublished]).toEqual([true, false, 1]);

    // Price-guard off-hours -> 0 quote calls, skippedMarketClosed = true
    let quoteCalls = 0;
    const pgOff = runPriceGuardCycle({
      marketHoursOnly: true,
      now: () => sundayKst,
      latestRegime: () => sampleRegime(sundayKst),
      quote: () => { quoteCalls += 1; return { close: 70000, changePct: 0, high: 70500, previousClose: 70000 }; },
    }, [], ['005930']);
    expect([pgOff.skippedMarketClosed, pgOff.snapshots.length, quoteCalls]).toEqual([true, 0, 0]);

    // Price-guard in-session -> quotes & evaluates normally (0 missed in-session results)
    const pgOn = runPriceGuardCycle({
      marketHoursOnly: true,
      now: () => krxOpenKst,
      latestRegime: () => sampleRegime(krxOpenKst),
      quote: () => { quoteCalls += 1; return { close: 70000, changePct: 0.5, high: 70500, previousClose: 69650 }; },
    }, [], ['005930']);
    expect([pgOn.skippedMarketClosed ?? false, pgOn.snapshots.length, quoteCalls]).toEqual([false, 1, 1]);
  });
});
