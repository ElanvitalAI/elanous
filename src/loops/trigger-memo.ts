import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import { DEAD_AFTER_CADENCES } from '../kit/heartbeat/index.js';
import { failureWhyIdentity } from '../graph-runner/failure-reason.js';

/** The node output field that carries a failure reason (scripts/graph-cmd-outcome.ts · kit/ops-work step). */
const WHY_FIELD = 'why';

export interface MemoPolicy {
  enabled: boolean;
  k: number;
  skipConditionFires: boolean;
  maxSkipMs: number;
  freshnessMs: number;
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
    skipConditionFires: m.skip_condition_fires === true, freshnessMs: 0, ignoreFields: new Set(m.ignore_fields), exempt: m.exempt.map(s => new Bun.Glob(s)) };
  if (!policy.enabled) return policy;
  try { policy.freshnessMs = memoFreshnessMin(root) * 60_000; }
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
    // LAND-TICK-FAIL-REASON-VISIBLE (review core#10.0): a failure `why` counts by its repeat identity (pid · duration · ids folded) —
    // a varying pid must not break the same-failure streak; the raw why stays in the run and on the card.
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !ignored.has(key)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, v]) => [key, key === WHY_FIELD && typeof v === 'string' ? failureWhyIdentity(v) : normalize(v)]));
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

/** sha256 of the graph file's bytes · null = unreadable. A memo skip holds only while the content is the one last launched. */
export function graphDigest(path: string): string | null {
  try { return new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex'); }
  catch { return null; }
}

interface MemoLaunch {
  rowid: number;
  result_fp: string | null;
  status: string;
  started_at: string;
  ended_at: string;
  graph_path: string;
  graph_hash: string | null;
  graph_mtime: number | null;
  memo_liveness?: string | null;
  /** The launch's recorded reason (graph run reason · lost/killed verdict) — the repeated-failure card's `· why:`. */
  error: string | null;
}

export function readMemoStreak(db: Database, graphId: string, k: number, capMs?: number, liveness?: string) {
  try {
    const finished = `SELECT rowid, result_fp, status, started_at, ended_at, graph_path, graph_hash, graph_mtime, error${liveness === undefined ? '' : ', memo_liveness'}
      FROM graph_trigger_launches WHERE graph_id = ? AND ended_at IS NOT NULL`;
    const order = 'ORDER BY started_at DESC, rowid DESC LIMIT ?';
    const recent = db.query<MemoLaunch, [string, number]>(`${finished} ${order}`)
      .all(graphId, capMs === undefined ? k : k + 1);
    const last = recent[0];
    if (!last?.result_fp) return null;
    const matches = (run: MemoLaunch) => run.result_fp === last.result_fp && run.status === last.status
      && (liveness === undefined || run.memo_liveness === liveness);
    const firstChange = recent.findIndex(run => !matches(run));
    let streak = firstChange < 0 ? recent.length : firstChange;
    if (streak < k) return null;
    const starts = recent.map(run => Date.parse(run.started_at));
    const gaps = starts.slice(1).map((start, i) => starts[i]! - start).sort((a, b) => a - b);
    const mid = Math.floor(gaps.length / 2);
    const interval = (gaps[mid]! + gaps[Math.floor((gaps.length - 1) / 2)]!) / 2;
    if (capMs !== undefined && !(interval > 0)) return null;

    // Each doubling beyond this count produces the same delay. Read only the remaining prefix.
    const saturation = capMs === undefined ? k : k - 1 + Math.ceil(Math.log2(capMs) - Math.log2(interval));
    if (firstChange < 0 && recent.length === k + 1 && saturation > streak) {
      const tail = recent.at(-1)!;
      const older = db.query<MemoLaunch, [string, string, number, number]>(
        `${finished} AND (started_at, rowid) < (?, ?) ${order}`)
        .iterate(graphId, tail.started_at, tail.rowid, saturation - streak);
      for (const run of older) {
        if (!matches(run)) break;
        streak++;
      }
    }
    return { last, streak, interval };
  } catch (error) { warnMemo(error); return null; }
}
