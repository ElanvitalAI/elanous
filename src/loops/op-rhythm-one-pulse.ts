/**
 * OP-RHYTHM-ONE-PULSE (0.4.7 · P1 · SCHEDULE-TIME-MAP.md §②-1 · §④ · §⑤)
 *
 * Replaces 7/h separate OP wake crons (`op-cron-fire 1..5` + `op-hourly-retro-send`) with ONE
 * phase-driven `op-pulse` rhythm (1–2/h in build phase), folding hourly retro instructions and
 * federation log/signal analysis directly into the pulse body.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { PulsePhase } from './op-pulse.js';

export interface RetiredOpCron {
  readonly id: string;
  readonly pattern: string;
  readonly absorbedBy: string;
  readonly role: string;
}

export interface OpRhythmPolicy {
  readonly version: number;
  readonly maxWakesPerHourBuild: number;
  readonly awayCadenceMin: number;
  readonly retroFileTemplate: string;
  readonly skipRetroPhases: readonly PulsePhase[];
  readonly retiredCrons: readonly RetiredOpCron[];
  readonly topEventsLimit: number;
  readonly growthMultiplier: number;
  readonly retroSections: readonly string[];
}

export interface LogEventStat {
  readonly event: string;
  readonly level: 'warn' | 'error';
  readonly count: number;
  readonly prevCount?: number;
  readonly owner?: string;
  readonly silentFailure?: boolean;
}

export interface RetroSignalInput {
  readonly at: string;
  readonly logEvents: readonly LogEventStat[];
  readonly fedAnomalies: readonly string[];
  readonly busOverdueCount: number;
  readonly handsUpOpenCount: number;
  readonly judgeWaitMedianMin: number | null;
  readonly auditorViolations2h: readonly string[];
  readonly priorActionSummary?: string | null;
}

export interface OpWakeAuditInput {
  readonly crontabLines: readonly string[];
  readonly opWakesInBuildHour: number;
  readonly retroFiles24h: readonly string[];
  readonly activeHours24h: readonly string[];
}

export interface OpWakeAuditResult {
  readonly ok: boolean;
  readonly retiredCronsRemaining: readonly string[];
  readonly buildWakesPerHour: number;
  readonly buildWakesWithinCap: boolean;
  readonly missingRetroHours: readonly string[];
}

const repoRoot = resolve(import.meta.dir, '../..');
const defaultPolicyPath = join(repoRoot, 'graphs', 'policies', 'op-rhythm-one-pulse.yaml');
const knownPhases = new Set<string>(['build', 'pre-cut', 'release-window', 'post-release', 'demo-freeze', 'night', 'burst']);

let cachedPolicy: OpRhythmPolicy | null = null;

function requirePositive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`op-rhythm-one-pulse policy: ${label} must be a positive number`);
  }
  return value;
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`op-rhythm-one-pulse policy: ${label} must be a non-empty string`);
  }
  return value.trim();
}

/** Load and validate graphs/policies/op-rhythm-one-pulse.yaml (fail-closed). */
export function loadOpRhythmPolicy(policyPath: string = defaultPolicyPath): OpRhythmPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`op-rhythm-one-pulse policy malformed: ${policyPath}`);
  }
  const version = requirePositive(raw.version, 'version');
  if (version !== 1) throw new Error(`op-rhythm-one-pulse policy: unsupported version ${version}`);

  const rhythm = raw.rhythm as Record<string, unknown> | undefined;
  const brief = raw.retro_brief as Record<string, unknown> | undefined;
  if (!rhythm || !brief) throw new Error('op-rhythm-one-pulse policy: missing rhythm or retro_brief section');

  const maxWakesPerHourBuild = requirePositive(rhythm.max_wakes_per_hour_build, 'rhythm.max_wakes_per_hour_build');
  if (maxWakesPerHourBuild > 2) {
    throw new Error(`op-rhythm-one-pulse policy: max_wakes_per_hour_build (${maxWakesPerHourBuild}) exceeds contract limit 2`);
  }
  const awayCadenceMin = requirePositive(rhythm.away_cadence_min, 'rhythm.away_cadence_min');
  const retroFileTemplate = requireNonEmpty(rhythm.retro_file_template, 'rhythm.retro_file_template');

  const rawSkip = Array.isArray(rhythm.skip_retro_phases) ? rhythm.skip_retro_phases : [];
  const skipRetroPhases: PulsePhase[] = rawSkip.map((p, i) => {
    const s = requireNonEmpty(p, `rhythm.skip_retro_phases[${i}]`);
    if (!knownPhases.has(s)) throw new Error(`op-rhythm-one-pulse policy: unknown phase "${s}"`);
    return s as PulsePhase;
  });

  if (!Array.isArray(raw.retired_crons) || raw.retired_crons.length === 0) {
    throw new Error('op-rhythm-one-pulse policy: retired_crons must be non-empty');
  }
  const retiredCrons: RetiredOpCron[] = raw.retired_crons.map((entry, idx) => {
    const row = entry as Record<string, unknown>;
    return {
      id: requireNonEmpty(row?.id, `retired_crons[${idx}].id`),
      pattern: requireNonEmpty(row?.pattern, `retired_crons[${idx}].pattern`),
      absorbedBy: requireNonEmpty(row?.absorbed_by, `retired_crons[${idx}].absorbed_by`),
      role: requireNonEmpty(row?.role, `retired_crons[${idx}].role`),
    };
  });

  const topEventsLimit = requirePositive(brief.top_events_limit, 'retro_brief.top_events_limit');
  const growthMultiplier = requirePositive(brief.growth_multiplier, 'retro_brief.growth_multiplier');
  const rawSections = Array.isArray(brief.sections) ? brief.sections : [];
  if (rawSections.length === 0) throw new Error('op-rhythm-one-pulse policy: retro_brief.sections must be non-empty');
  const retroSections = rawSections.map((s, i) => requireNonEmpty(s, `retro_brief.sections[${i}]`));

  return {
    version,
    maxWakesPerHourBuild,
    awayCadenceMin,
    retroFileTemplate,
    skipRetroPhases,
    retiredCrons,
    topEventsLimit,
    growthMultiplier,
    retroSections,
  };
}

export function defaultOpRhythmPolicy(): OpRhythmPolicy {
  cachedPolicy ??= loadOpRhythmPolicy();
  return cachedPolicy;
}

/** Check whether OP is currently in away mode (absorbs op-cron-fire 5 without a standalone cron). */
export function readAwayMode(seatState: string): boolean {
  const modePath = join(seatState, 'OP', 'tools', '.tg-op', 'mode');
  if (!existsSync(modePath)) return false;
  try {
    const firstToken = readFileSync(modePath, 'utf8').trim().split(/\s+/u)[0] ?? '';
    return firstToken.toLowerCase() === 'away';
  } catch {
    return false;
  }
}

/** Format `<YYYYMMDD>-<HH>` hour key in UTC (or injected local parts) for hourly retro files. */
export function retroHourStamp(now: Date): { yyyymmdd: string; hh: string; key: string } {
  const yyyymmdd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const hh = now.toISOString().slice(11, 13);
  return { yyyymmdd, hh, key: `${yyyymmdd}-${hh}` };
}

/** Resolve `<seatState>/OP/retro/<YYYYMMDD>-<HH>.md` from the policy template. */
export function retroHourFilePath(
  seatState: string,
  now: Date,
  policy: OpRhythmPolicy = defaultOpRhythmPolicy(),
): string {
  const { yyyymmdd, hh } = retroHourStamp(now);
  return policy.retroFileTemplate
    .replaceAll('{seatState}', seatState)
    .replaceAll('{yyyymmdd}', yyyymmdd)
    .replaceAll('{hh}', hh);
}

/** True when the current phase requires an hourly retro file (night phase is skipped per contract). */
export function shouldWriteHourlyRetro(
  phase: PulsePhase,
  policy: OpRhythmPolicy = defaultOpRhythmPolicy(),
): boolean {
  return !policy.skipRetroPhases.includes(phase);
}

/** Effective cadence for op-pulse: away mode tightens build cadence to away_cadence_min (30m -> 2/h cap). */
export function effectivePulseCadenceMin(
  phase: PulsePhase,
  baseCadenceMin: number,
  awayMode: boolean,
  policy: OpRhythmPolicy = defaultOpRhythmPolicy(),
): number {
  if (awayMode && phase === 'build') {
    return Math.min(baseCadenceMin, policy.awayCadenceMin);
  }
  return baseCadenceMin;
}

/**
 * Render Section 0 (federation log & signal analysis) + Sections 1–5 retro brief directly inside
 * the op-pulse turn body so OP runs one unified pulse turn instead of separate retro/check crons.
 */
export function renderRetroSignalBrief(
  input: RetroSignalInput,
  retroPath: string,
  policy: OpRhythmPolicy = defaultOpRhythmPolicy(),
): string {
  const topEvents = [...input.logEvents]
    .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event))
    .slice(0, policy.topEventsLimit);

  const eventLines = topEvents.length
    ? topEvents.map((e) => {
        const flags: string[] = [];
        if (e.prevCount === 0 || e.prevCount === undefined) flags.push('새 꼴');
        else if (e.count >= e.prevCount * policy.growthMultiplier) flags.push(`×${(e.count / e.prevCount).toFixed(1)} 증가`);
        if (e.silentFailure) flags.push('조용한 실패');
        const tag = flags.length ? ` [${flags.join(' · ')}]` : '';
        return `  - [${e.level}] ${e.event}: ${e.count}건${e.owner ? ` (주인 ${e.owner})` : ''}${tag}`;
      })
    : ['  - 최근 1h warn/error 상위 사건 없음'];

  const signalLines = [
    `  - fed 이상: ${input.fedAnomalies.length ? input.fedAnomalies.join(' · ') : '0'}`,
    `  - 버스 기한 초과: ${input.busOverdueCount} · 열린 ✋: ${input.handsUpOpenCount} · 판정 대기 중앙값: ${input.judgeWaitMedianMin ?? '?'}m`,
    `  - 감독 감사 위반(2h+): ${input.auditorViolations2h.length ? input.auditorViolations2h.join(' · ') : '0'}`,
  ];

  return [
    `## 매시 회고 ⊕ 연방 로그·시그널 분석 (${input.at} · 출력 ${retroPath})`,
    '### 0. 연방 로그·시그널 분석 (박동 본문 흡수)',
    ...eventLines,
    ...signalLines,
    '### 회고·실행 계약 (10분 안 · 실행 1개 필수)',
    ...policy.retroSections.map((s) => `- ${s}`),
    ...(input.priorActionSummary ? [`- 직전 회고 실행 추적: ${input.priorActionSummary}`] : []),
  ].join('\n');
}

/** Verify OP-RHYTHM-ONE-PULSE done-when invariants across crontab, wake count, and 24h retro files. */
export function auditOpWakeRhythm(
  input: OpWakeAuditInput,
  policy: OpRhythmPolicy = defaultOpRhythmPolicy(),
): OpWakeAuditResult {
  const activeCronLines = input.crontabLines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const retiredCronsRemaining: string[] = [];
  for (const cron of policy.retiredCrons) {
    if (activeCronLines.some((line) => line.includes(cron.pattern))) {
      retiredCronsRemaining.push(cron.id);
    }
  }

  const buildWakesWithinCap = input.opWakesInBuildHour <= policy.maxWakesPerHourBuild;
  const retroSet = new Set(input.retroFiles24h.map((f) => f.trim()));
  const missingRetroHours = input.activeHours24h.filter((hourKey) => {
    const targetName = `${hourKey}.md`;
    return ![...retroSet].some((file) => file.endsWith(targetName));
  });

  return {
    ok: retiredCronsRemaining.length === 0 && buildWakesWithinCap && missingRetroHours.length === 0,
    retiredCronsRemaining,
    buildWakesPerHour: input.opWakesInBuildHour,
    buildWakesWithinCap,
    missingRetroHours,
  };
}
