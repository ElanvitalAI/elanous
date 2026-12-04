import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  auditOpWakeRhythm,
  effectivePulseCadenceMin,
  loadOpRhythmPolicy,
  readAwayMode,
  renderRetroSignalBrief,
  retroHourFilePath,
  shouldWriteHourlyRetro,
} from './op-rhythm-one-pulse.js';

const dirs: string[] = [];
const tmpDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'op-rhythm-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('OP-RHYTHM-ONE-PULSE unit contracts', () => {
  test('loadOpRhythmPolicy parses YAML SSOT and fails closed when build wake cap exceeds 2/h', () => {
    const policy = loadOpRhythmPolicy();
    expect(policy.version).toBe(1);
    expect(policy.maxWakesPerHourBuild).toBe(2);
    expect(policy.awayCadenceMin).toBe(30);
    expect(policy.skipRetroPhases).toEqual(['night']);
    expect(policy.retiredCrons.map((c) => c.id)).toEqual([
      'op-cron-fire-1',
      'op-cron-fire-2',
      'op-cron-fire-3',
      'op-cron-fire-4',
      'op-cron-fire-5',
      'op-hourly-retro-send',
    ]);

    const dir = tmpDir();
    const bad = join(dir, 'bad.yaml');
    writeFileSync(
      bad,
      [
        'version: 1',
        'rhythm: { max_wakes_per_hour_build: 7, away_cadence_min: 30, retro_file_template: "{seatState}/OP/retro/{yyyymmdd}-{hh}.md", skip_retro_phases: [night] }',
        'retired_crons: [{ id: x, pattern: x, absorbed_by: op-pulse, role: r }]',
        'retro_brief: { top_events_limit: 5, growth_multiplier: 2, sections: ["0. log"] }',
      ].join('\n'),
      'utf8',
    );
    expect(() => loadOpRhythmPolicy(bad)).toThrow(/exceeds contract limit 2/);
  });

  test('away mode tightens build cadence from 60m to 30m (2/h cap) without standalone op-cron-fire 5', () => {
    const seatState = tmpDir();
    expect(readAwayMode(seatState)).toBe(false);
    expect(effectivePulseCadenceMin('build', 60, false)).toBe(60);

    mkdirSync(join(seatState, 'OP', 'tools', '.tg-op'), { recursive: true });
    writeFileSync(join(seatState, 'OP', 'tools', '.tg-op', 'mode'), 'away 2026-12-01T12:00Z\n', 'utf8');
    expect(readAwayMode(seatState)).toBe(true);
    expect(effectivePulseCadenceMin('build', 60, true)).toBe(30);
    expect(effectivePulseCadenceMin('night', 90, true)).toBe(90);
  });

  test('retroHourFilePath formats <seatState>/OP/retro/<YYYYMMDD>-<HH>.md and skips night phase', () => {
    const now = new Date('2026-12-01T08:15:00.000Z');
    expect(retroHourFilePath('/tmp/seat-state', now)).toBe('/tmp/seat-state/OP/retro/20261201-08.md');
    expect(shouldWriteHourlyRetro('build')).toBe(true);
    expect(shouldWriteHourlyRetro('pre-cut')).toBe(true);
    expect(shouldWriteHourlyRetro('night')).toBe(false);
  });

  test('renderRetroSignalBrief folds Section 0 log/signal analysis (new, 2x growth, silent failure) + Sections 1-5 into pulse body', () => {
    const text = renderRetroSignalBrief(
      {
        at: '2026-12-01T08:00:00.000Z',
        logEvents: [
          { event: 'gh-budget-refused', level: 'error', count: 12, prevCount: 4, owner: 'RES', silentFailure: true },
          { event: 'seat-wake-missed', level: 'warn', count: 6, prevCount: 0, owner: 'OP' },
          { event: 'normal-warn', level: 'warn', count: 2, prevCount: 2, owner: 'TC' },
        ],
        fedAnomalies: ['idle-hands:2'],
        busOverdueCount: 1,
        handsUpOpenCount: 3,
        judgeWaitMedianMin: 18,
        auditorViolations2h: ['watch-only:1'],
        priorActionSummary: 'assigned P0 to HAND-AGY-4',
      },
      '/tmp/seat-state/OP/retro/20261201-08.md',
    );
    expect(text).toContain('0. 연방 로그·시그널 분석');
    expect(text).toContain('gh-budget-refused: 12건 (주인 RES) [×3.0 증가 · 조용한 실패]');
    expect(text).toContain('seat-wake-missed: 6건 (주인 OP) [새 꼴]');
    expect(text).toContain('fed 이상: idle-hands:2');
    expect(text).toContain('감사 위반(2h+): watch-only:1');
    expect(text).toContain('직전 회고 실행 추적: assigned P0 to HAND-AGY-4');
  });

  test('auditOpWakeRhythm rejects legacy op-cron-fire/retro crons, >2 wakes/h, or missing retro hours and passes when unified', () => {
    const activeHours = ['20261201-06', '20261201-07', '20261201-08'];
    const dirty = auditOpWakeRhythm({
      crontabLines: [
        '13,43 * * * * /bin/zsh /h/op-cron-fire.sh 1',
        '# 43 * * * * /bin/zsh /h/op-cron-fire.sh 2',
        '11 * * * * /bin/zsh /h/op-hourly-retro-send.sh',
      ],
      opWakesInBuildHour: 7,
      retroFiles24h: ['20261201-06.md', '20261201-08.md'],
      activeHours24h: activeHours,
    });
    expect(dirty.ok).toBe(false);
    expect(dirty.retiredCronsRemaining).toEqual(['op-cron-fire-1', 'op-hourly-retro-send']);
    expect(dirty.buildWakesWithinCap).toBe(false);
    expect(dirty.missingRetroHours).toEqual(['20261201-07']);

    const clean = auditOpWakeRhythm({
      crontabLines: [
        '*/2 * * * * eln loop trigger tick',
        '# 13,43 * * * * /bin/zsh /h/op-cron-fire.sh 1',
      ],
      opWakesInBuildHour: 1,
      retroFiles24h: activeHours.map((h) => `/tmp/OP/retro/${h}.md`),
      activeHours24h: activeHours,
    });
    expect(clean).toEqual({
      ok: true,
      retiredCronsRemaining: [],
      buildWakesPerHour: 1,
      buildWakesWithinCap: true,
      missingRetroHours: [],
    });
  });
});
