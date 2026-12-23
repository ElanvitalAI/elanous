// RTCU-SUPERVISOR-METRICS — read-only KPI aggregation for computer-use supervisor interventions and false positives.
// Observe: reads computer-use/supervisor.jsonl and guardian immune memory.jsonl without mutating state.
// Judge: counts attached runs, closed runs, stops by kind, layer-up suggestions, and false-positive marks.
// Recover: corrupt ledger lines or invalid --since windows fail closed; missing ledgers report zeros.
import { readSupervisorLedger, type SupervisorStopKind } from '../graph-runner/capability-providers/computer-use-supervisor.js';
import { readMemory } from '../kit/immune/memory-ledger.js';
import { parseSince } from '../cli/logs-cli.js';

export interface RtcuSupervisorStatsOptions { readonly stateRoot: string; readonly since?: string; readonly nowMs?: number }

export interface RtcuSupervisorStats {
  readonly kind: 'rtcu.supervisor-stats@1';
  readonly stateRoot: string;
  readonly since: string | null;
  readonly runs: number;
  readonly closedRuns: number;
  readonly interventions: number;
  readonly falsePositives: number;
  readonly trueInterventions: number;
  readonly interventionRate: number;
  readonly falsePositiveRate: number;
  readonly layerUpSuggestions: number;
  readonly undatedRows: number;
  readonly stopsByKind: Record<string, number>;
  readonly outcomes: Record<string, number>;
}

const KNOWN_STOP_KINDS: readonly SupervisorStopKind[] = [
  'repeat-frame', 'time-limit', 'out-of-target', 'unconfirmed-irreversible', 'unclassifiable', 'immune-preblock',
];
const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export function parseStatsSince(since: string, nowMs: number): number {
  const trimmed = since.trim();
  const rel = /^(\d+)(s|m|h|d)$/.exec(trimmed);
  if (rel) return nowMs - Number(rel[1]) * UNIT_MS[rel[2] as keyof typeof UNIT_MS];
  const parsed = parseSince(trimmed);
  if (parsed === null || !Number.isFinite(parsed)) throw new Error(`Invalid --since window: ${since}`);
  return parsed;
}

const parseAtMs = (at: unknown): number | null => {
  if (typeof at !== 'string' || !at.trim()) return null;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
};

export function computeRtcuSupervisorStats(opts: RtcuSupervisorStatsOptions): RtcuSupervisorStats {
  const nowMs = opts.nowMs ?? Date.now();
  const since = opts.since?.trim() || null;
  const sinceMs = since !== null ? parseStatsSince(since, nowMs) : null;
  const stopsByKind: Record<string, number> = Object.fromEntries(KNOWN_STOP_KINDS.map(k => [k, 0]));
  const outcomes: Record<string, number> = {};
  const fpCards = new Set<string>();
  let runs = 0, closedRuns = 0, interventions = 0, layerUpSuggestions = 0, undatedRows = 0, unkeyedFp = 0;

  for (const row of readSupervisorLedger(opts.stateRoot)) {
    if (sinceMs !== null) {
      const atMs = parseAtMs(row.at);
      if (atMs === null) { undatedRows++; continue; }
      if (atMs < sinceMs) continue;
    }
    if (row.type === 'computer-use.attach') runs++;
    else if (row.type === 'computer-use.clocks') {
      closedRuns++;
      const outcome = typeof row.outcome === 'string' && row.outcome ? row.outcome : 'unknown';
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    } else if (row.type === 'computer-use.stop') {
      interventions++;
      const card = row.card && typeof row.card === 'object' ? row.card as Record<string, unknown> : undefined;
      const stopKind = typeof card?.stopKind === 'string' && card.stopKind ? card.stopKind : 'unknown';
      stopsByKind[stopKind] = (stopsByKind[stopKind] ?? 0) + 1;
      if (card?.suggestion === 'layer-up') layerUpSuggestions++;
    } else if (row.type === 'computer-use.false-positive') {
      const cardId = typeof row.cardId === 'string' && row.cardId ? row.cardId : null;
      if (cardId) fpCards.add(cardId); else unkeyedFp++;
    }
  }

  for (const row of readMemory(opts.stateRoot)) {
    if (sinceMs !== null) {
      const atMs = parseAtMs(row.at);
      if (atMs === null || atMs < sinceMs) continue;
    }
    const body = row.body;
    if ((body?.signature as { antigen?: unknown } | undefined)?.antigen !== 'computer-use-stop') continue;
    if (row.kind === 'b-memory' && (body.status === 'false-positive' || body.falsePositive === true)) {
      const cardId = typeof body.cardId === 'string' && body.cardId ? body.cardId : null;
      if (cardId) fpCards.add(cardId); else unkeyedFp++;
    } else if (row.kind === 't-memory' && typeof body.falsePositives === 'number'
      && Number.isSafeInteger(body.falsePositives) && body.falsePositives > 0) {
      unkeyedFp += body.falsePositives;
    }
  }

  const falsePositives = fpCards.size + unkeyedFp;
  return {
    kind: 'rtcu.supervisor-stats@1', stateRoot: opts.stateRoot, since,
    runs, closedRuns, interventions, falsePositives,
    trueInterventions: Math.max(0, interventions - falsePositives),
    interventionRate: runs > 0 ? interventions / runs : 0,
    falsePositiveRate: interventions > 0 ? falsePositives / interventions : 0,
    layerUpSuggestions, undatedRows, stopsByKind, outcomes,
  };
}

export function formatRtcuSupervisorStats(stats: RtcuSupervisorStats): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const stops = Object.entries(stats.stopsByKind).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`);
  return [
    `RTCU Supervisor Stats (${stats.since ?? 'all time'})`,
    `Runs: ${stats.runs} attached, ${stats.closedRuns} closed`,
    `Interventions: ${stats.interventions} (${pct(stats.interventionRate)}), false positives: ${stats.falsePositives} (${pct(stats.falsePositiveRate)}), true interventions: ${stats.trueInterventions}`,
    `Layer-up suggestions: ${stats.layerUpSuggestions}`,
    `Stops by kind: ${stops.length > 0 ? stops.join(', ') : 'none'}`,
    ...(stats.undatedRows > 0 ? [`Excluded undated rows: ${stats.undatedRows}`] : []),
  ].join('\n');
}
