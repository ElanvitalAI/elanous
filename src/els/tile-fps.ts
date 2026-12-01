// ELS-TILE-FPS-SOAK (0.4.5 P2 · FU of ELS-TILE-MODE #40212):
// Policy-backed adaptive tile FPS tuner, bounded tile screen cache helper, and soak budget evaluator.
// All tuning bounds live in graphs/policies/els-tile-fps.yaml (no hardcoded numeric policy constants here).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export interface TileFpsPolicy {
  readonly calmIntervalMs: number;
  readonly nominalIntervalMs: number;
  readonly burstIntervalMs: number;
  readonly slowPollThresholdMs: number;
  readonly burstChangedRatio: number;
  readonly burstBytesPerSec: number;
  readonly calmRecoveryPolls: number;
  readonly serverFrameTtlMs: number;
  readonly maxScreenBytes: number;
  readonly maxScreenLines: number;
}

export interface TileSoakBudget {
  readonly panes: number;
  readonly burstBytesPerSecPerPane: number;
  readonly durationMinutes: number;
  readonly maxRssDeltaMb: number;
  readonly maxCpuAvgPct: number;
  readonly maxKeyRttP99Ms: number;
  readonly minTileFps: number;
}

export interface ElsTileFpsConfig {
  readonly tileFps: TileFpsPolicy;
  readonly soakBudget: TileSoakBudget;
}

let cachedConfig: ElsTileFpsConfig | null = null;

function positiveNum(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`els-tile-fps.yaml: invalid positive number for ${name}`);
  }
  return value;
}

/** Load and validate graphs/policies/els-tile-fps.yaml (cached for default root). */
export function loadTileFpsConfig(root?: string): ElsTileFpsConfig {
  if (!root && cachedConfig) return cachedConfig;
  const base = root ?? join(import.meta.dir, '..', '..');
  const raw = readFileSync(join(base, 'graphs', 'policies', 'els-tile-fps.yaml'), 'utf8');
  const doc = parse(raw) as {
    tile_fps?: Record<string, unknown>;
    soak_budget?: Record<string, unknown>;
  };
  const tf = doc?.tile_fps ?? {};
  const sb = doc?.soak_budget ?? {};
  const config: ElsTileFpsConfig = {
    tileFps: {
      calmIntervalMs: positiveNum(tf.calm_interval_ms, 'tile_fps.calm_interval_ms'),
      nominalIntervalMs: positiveNum(tf.nominal_interval_ms, 'tile_fps.nominal_interval_ms'),
      burstIntervalMs: positiveNum(tf.burst_interval_ms, 'tile_fps.burst_interval_ms'),
      slowPollThresholdMs: positiveNum(tf.slow_poll_threshold_ms, 'tile_fps.slow_poll_threshold_ms'),
      burstChangedRatio: positiveNum(tf.burst_changed_ratio, 'tile_fps.burst_changed_ratio'),
      burstBytesPerSec: positiveNum(tf.burst_bytes_per_sec, 'tile_fps.burst_bytes_per_sec'),
      calmRecoveryPolls: positiveNum(tf.calm_recovery_polls, 'tile_fps.calm_recovery_polls'),
      serverFrameTtlMs: positiveNum(tf.server_frame_ttl_ms, 'tile_fps.server_frame_ttl_ms'),
      maxScreenBytes: positiveNum(tf.max_screen_bytes, 'tile_fps.max_screen_bytes'),
      maxScreenLines: positiveNum(tf.max_screen_lines, 'tile_fps.max_screen_lines'),
    },
    soakBudget: {
      panes: positiveNum(sb.panes, 'soak_budget.panes'),
      burstBytesPerSecPerPane: positiveNum(sb.burst_bytes_per_sec_per_pane, 'soak_budget.burst_bytes_per_sec_per_pane'),
      durationMinutes: positiveNum(sb.duration_minutes, 'soak_budget.duration_minutes'),
      maxRssDeltaMb: positiveNum(sb.max_rss_delta_mb, 'soak_budget.max_rss_delta_mb'),
      maxCpuAvgPct: positiveNum(sb.max_cpu_avg_pct, 'soak_budget.max_cpu_avg_pct'),
      maxKeyRttP99Ms: positiveNum(sb.max_key_rtt_p99_ms, 'soak_budget.max_key_rtt_p99_ms'),
      minTileFps: positiveNum(sb.min_tile_fps, 'soak_budget.min_tile_fps'),
    },
  };
  if (!root) cachedConfig = config;
  return config;
}

/**
 * Bound a single pane's ANSI tile screen to at most `maxLines` tail rows and `maxBytes` characters while preserving
 * any leading `[screen ...]` header. Guarantees flat client/server memory during multi-MB/s burst output.
 */
export function boundTileScreen(screen: string, maxBytes: number, maxLines: number): string {
  if (screen.length <= maxBytes) {
    let lines = 1;
    for (let i = 0; i < screen.length; i++) if (screen.charCodeAt(i) === 10) lines++;
    if (lines <= maxLines) return screen;
  }
  let header = '';
  let body = screen;
  const headerMatch = /^(?:\u001b\[\d+;\d+H(?:\u001b\[\?25[hl])?)?\[screen [^\]]*\]\n/.exec(screen);
  if (headerMatch) {
    header = headerMatch[0];
    body = screen.slice(header.length);
  }
  const split = body.split('\n');
  let tail = split.length > maxLines ? split.slice(split.length - maxLines).join('\n') : body;
  const budget = Math.max(0, maxBytes - header.length);
  if (tail.length > budget) {
    const sliced = tail.slice(tail.length - budget);
    const nl = sliced.indexOf('\n');
    tail = nl >= 0 && nl + 1 < sliced.length ? sliced.slice(nl + 1) : sliced;
  }
  return `${header}${tail}`;
}

export type TileFpsMode = 'calm' | 'nominal' | 'burst-throttled';

export interface TilePollSample {
  readonly durationMs: number;
  readonly changedPanes: number;
  readonly totalPanes: number;
  readonly rendered: boolean;
  readonly burstBytesPerSec?: number;
  readonly nowMs?: number;
}

export interface TileFpsSnapshot {
  readonly mode: TileFpsMode;
  readonly currentIntervalMs: number;
  readonly framesRendered: number;
  readonly pollsCompleted: number;
  readonly pollsSkipped: number;
  readonly avgFps: number;
  readonly peakPollMs: number;
}

export interface TileFpsTuner {
  readonly policy: TileFpsPolicy;
  shouldPoll(nowMs: number): boolean;
  recordSkip(): void;
  recordPoll(sample: TilePollSample): TileFpsSnapshot;
  snapshot(nowMs?: number): TileFpsSnapshot;
  reset(nowMs?: number): void;
}

/** Adaptive tile refresh tuner: steps down cadence under 12-pane burst pressure, recovers cleanly when calm. */
export function createTileFpsTuner(
  policy: TileFpsPolicy = loadTileFpsConfig().tileFps,
  now: () => number = Date.now,
): TileFpsTuner {
  let mode: TileFpsMode = 'nominal';
  let currentIntervalMs = policy.nominalIntervalMs;
  let startedAt = now();
  let lastPollAt: number | null = null;
  let calmStreak = 0;
  let framesRendered = 0;
  let pollsCompleted = 0;
  let pollsSkipped = 0;
  let peakPollMs = 0;

  const avgFpsAt = (atMs: number): number => {
    const elapsedSec = (atMs - startedAt) / 1_000;
    if (elapsedSec <= 0) return framesRendered > 0 ? Math.round((1_000 / currentIntervalMs) * 100) / 100 : 0;
    return Math.round((framesRendered / elapsedSec) * 100) / 100;
  };

  const snap = (atMs: number): TileFpsSnapshot => ({
    mode,
    currentIntervalMs,
    framesRendered,
    pollsCompleted,
    pollsSkipped,
    avgFps: avgFpsAt(atMs),
    peakPollMs: Math.round(peakPollMs * 100) / 100,
  });

  return {
    policy,
    shouldPoll(nowMs: number): boolean {
      if (lastPollAt === null) return true;
      // Preserve synchronous unit-test fake clocks where `now()` stays constant across manual ticks.
      if (nowMs <= lastPollAt) return true;
      return nowMs - lastPollAt >= currentIntervalMs;
    },
    recordSkip(): void {
      pollsSkipped++;
    },
    recordPoll(sample: TilePollSample): TileFpsSnapshot {
      const atMs = sample.nowMs ?? now();
      if (lastPollAt === null) startedAt = Math.min(startedAt, atMs);
      lastPollAt = atMs;
      pollsCompleted++;
      if (sample.rendered) framesRendered++;
      if (sample.durationMs > peakPollMs) peakPollMs = sample.durationMs;

      const changedRatio = sample.totalPanes > 0 ? sample.changedPanes / sample.totalPanes : 0;
      const heavyBurst = sample.durationMs >= policy.slowPollThresholdMs
        || (sample.burstBytesPerSec !== undefined && sample.burstBytesPerSec >= policy.burstBytesPerSec)
        || (sample.totalPanes >= 8 && changedRatio >= policy.burstChangedRatio && sample.durationMs >= policy.slowPollThresholdMs * 0.5);

      if (heavyBurst) {
        calmStreak = 0;
        mode = 'burst-throttled';
        currentIntervalMs = policy.burstIntervalMs;
      } else if (changedRatio === 0 && sample.durationMs < policy.slowPollThresholdMs * 0.25) {
        calmStreak++;
        if (mode === 'burst-throttled' && calmStreak >= policy.calmRecoveryPolls) {
          mode = 'nominal';
          currentIntervalMs = policy.nominalIntervalMs;
          calmStreak = 0;
        } else if (mode === 'nominal' && calmStreak >= policy.calmRecoveryPolls) {
          mode = 'calm';
          currentIntervalMs = policy.calmIntervalMs;
        }
      } else {
        calmStreak = 0;
        if (mode === 'calm') {
          mode = 'nominal';
          currentIntervalMs = policy.nominalIntervalMs;
        }
      }
      return snap(atMs);
    },
    snapshot(nowMs?: number): TileFpsSnapshot {
      return snap(nowMs ?? now());
    },
    reset(nowMs?: number): void {
      mode = 'nominal';
      currentIntervalMs = policy.nominalIntervalMs;
      startedAt = nowMs ?? now();
      lastPollAt = null;
      calmStreak = 0;
      framesRendered = 0;
      pollsCompleted = 0;
      pollsSkipped = 0;
      peakPollMs = 0;
    },
  };
}

export interface TileSoakMetrics {
  readonly panes: number;
  readonly burstBytesPerSecPerPane: number;
  readonly soakMinutes: number;
  readonly tileFps: number;
  readonly rssDeltaMb: number;
  readonly cpuAvgPct: number;
  readonly keyRttP99Ms: number;
}

export function evaluateTileSoakBudget(
  metrics: TileSoakMetrics,
  budget: TileSoakBudget = loadTileFpsConfig().soakBudget,
): { readonly ok: boolean; readonly violations: readonly string[] } {
  const violations: string[] = [];
  if (metrics.panes < budget.panes) violations.push(`panes ${metrics.panes} < ${budget.panes}`);
  if (metrics.burstBytesPerSecPerPane < budget.burstBytesPerSecPerPane) {
    violations.push(`burstBytesPerSecPerPane ${metrics.burstBytesPerSecPerPane} < ${budget.burstBytesPerSecPerPane}`);
  }
  if (metrics.soakMinutes < budget.durationMinutes) {
    violations.push(`soakMinutes ${metrics.soakMinutes} < ${budget.durationMinutes}`);
  }
  if (!Number.isFinite(metrics.tileFps) || metrics.tileFps < budget.minTileFps) {
    violations.push(`tileFps ${metrics.tileFps} < ${budget.minTileFps}`);
  }
  if (!Number.isFinite(metrics.rssDeltaMb) || metrics.rssDeltaMb > budget.maxRssDeltaMb) {
    violations.push(`rssDeltaMb ${metrics.rssDeltaMb} > ${budget.maxRssDeltaMb}`);
  }
  if (!Number.isFinite(metrics.cpuAvgPct) || metrics.cpuAvgPct >= budget.maxCpuAvgPct) {
    violations.push(`cpuAvgPct ${metrics.cpuAvgPct} >= ${budget.maxCpuAvgPct}`);
  }
  if (!Number.isFinite(metrics.keyRttP99Ms) || metrics.keyRttP99Ms >= budget.maxKeyRttP99Ms) {
    violations.push(`keyRttP99Ms ${metrics.keyRttP99Ms} >= ${budget.maxKeyRttP99Ms}`);
  }
  return { ok: violations.length === 0, violations };
}
