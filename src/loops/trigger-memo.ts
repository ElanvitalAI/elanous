import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import { DEAD_AFTER_CADENCES } from '../kit/heartbeat/index.js';

interface MemoPolicy {
  enabled: boolean;
  k: number;
  skipConditionFires: boolean;
  maxSkipMs: number;
  ignoreFields: Set<string>;
  exempt: Bun.Glob[];
}

export function parseMemoPolicy(raw: unknown, root: string): MemoPolicy | null {
  if (raw === undefined) return null; // Pack predates memo.
  const m = raw as Record<string, unknown> | null;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string' && s.trim().length > 0);
  if (!m || typeof m.enabled !== 'boolean' || typeof m.k !== 'number' || !Number.isSafeInteger(m.k) || m.k < 2
    || typeof m.max_skip_min !== 'number' || !Number.isFinite(m.max_skip_min) || m.max_skip_min <= 0
    || (m.skip_condition_fires !== undefined && typeof m.skip_condition_fires !== 'boolean')
    || !strings(m.ignore_fields) || !strings(m.exempt)) throw new Error('trigger-registry policy: invalid memo block');
  const policy = { enabled: m.enabled, k: m.k, maxSkipMs: m.max_skip_min * 60_000,
    skipConditionFires: m.skip_condition_fires === true, ignoreFields: new Set(m.ignore_fields), exempt: m.exempt.map(s => new Bun.Glob(s)) };
  if (!policy.enabled) return policy;
  try { policy.maxSkipMs = Math.min(policy.maxSkipMs, memoFreshnessMin(root) * 60_000 - 1); }
  catch (error) { warnMemo(error); return null; }
  return policy;
}

function memoFreshnessMin(root: string): number {
  // graphs/policies/silence-watch-sources.yaml and graphs/triggers/watchers-check-agent.yaml own these thresholds.
  const silence = parse(readFileSync(resolve(root, 'graphs/policies/silence-watch-sources.yaml'), 'utf8')).sources;
  const watchers = parse(readFileSync(resolve(root, 'graphs/triggers/watchers-check-agent.yaml'), 'utf8')).body;
  const heartbeatMin: unknown = watchers.heartbeat_every_min;
  const silenceThresholds: unknown[] = [silence.mail.sla_min, silence.mail.sla_min_op, silence.seats.stalled_supervisor_sla_min,
    silence.release_phase.silence_min, silence.main_red.silence_min];
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (!silenceThresholds.every(valid) || !valid(heartbeatMin))
    throw new Error('trigger-registry policy: invalid watcher freshness threshold');
  return Math.min(...silenceThresholds, heartbeatMin * DEAD_AFTER_CADENCES);
}

const VOLATILE = /\b(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi;

export function resultFingerprint(state: Pick<GraphRunState, 'path' | 'nodes'>, ignored: ReadonlySet<string>): string {
  const normalize = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(VOLATILE, '<volatile>');
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !ignored.has(key)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, v]) => [key, normalize(v)]));
    return value;
  };
  const outputs = state.nodes.filter(node => node.executed).map(({ output }) => {
    let value = output;
    if (typeof output === 'string') {
      try { value = JSON.parse(output); } catch { /* plain node output */ }
    }
    return normalize(value);
  });
  return new Bun.CryptoHasher('sha256').update(JSON.stringify([state.path, outputs])).digest('hex');
}

let warned = false;
export function warnMemo(error: unknown): void {
  if (warned) return;
  warned = true;
  debug.log('loops.trigger-registry', 'memo-unavailable', { error: String(error).slice(0, 200) }, { level: 'warn' });
}

interface MemoLaunch {
  result_fp: string | null;
  status: string;
  started_at: string;
  ended_at: string;
  graph_path: string;
}

export function readMemoStreak(db: Database, graphId: string, k: number) {
  let last: MemoLaunch | undefined;
  let streak = 0;
  const starts: number[] = [];
  try {
    const launches = db.prepare<MemoLaunch, [string]>(`SELECT result_fp, status, started_at, ended_at, graph_path
      FROM graph_trigger_launches WHERE graph_id = ? AND ended_at IS NOT NULL
      ORDER BY started_at DESC, rowid DESC`);
    try {
      let changed = false;
      for (const run of launches.iterate(graphId)) {
        last ??= run;
        if (!last.result_fp) return null;
        if (starts.length < k + 1) starts.push(Date.parse(run.started_at));
        changed ||= run.result_fp !== last.result_fp || run.status !== last.status;
        if (!changed) streak++;
        else if (starts.length >= k + 1) break;
      }
    } finally { launches.finalize(); }
  } catch (error) { warnMemo(error); return null; }
  if (!last?.result_fp || streak < k) return null;
  const gaps = starts.slice(1).map((start, i) => starts[i]! - start).sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const interval = (gaps[mid]! + gaps[Math.floor((gaps.length - 1) / 2)]!) / 2;
  return { last, streak, interval };
}
