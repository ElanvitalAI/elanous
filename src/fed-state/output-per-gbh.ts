// SUBAGENT-KPI-OUTPUT-PER-GBH — usable output per memory-GB·h and disk-GB·h, by isolation level and body.
// Numerator = accepted output (landed PR · GREEN receipt · adopted decision/memory row).
// Denominators = Σ(memory GB × hours) and Σ(disk GB × hours) from capsule workspace ledger rows (§5.5).
// A row with no capsule id, or no level/body, is excluded (never counted as zero cost).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const OUTPUT_PER_GBH_LEDGER = 'capsule-ws/ledger.jsonl';

export const ISOLATION_LEVELS = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
export type IsolationLevel = (typeof ISOLATION_LEVELS)[number];
export const CAPSULE_BODIES = ['subagent', 'child-harness'] as const;
export type CapsuleBody = (typeof CAPSULE_BODIES)[number];

const HOUR_MS = 3_600_000;

export interface CapsuleResourceRow {
  readonly id: string;
  readonly level: IsolationLevel;
  readonly body: CapsuleBody;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly memoryGb: number;
  readonly diskGb: number;
}

export interface OutputPerGbhBucket {
  readonly level: IsolationLevel;
  readonly body: CapsuleBody;
  readonly output: number;
  readonly memoryGbH: number;
  readonly diskGbH: number;
  readonly outputPerMemoryGbH: number;
  readonly outputPerDiskGbH: number;
}

export interface OutputPerGbhKpi {
  readonly output: number;
  readonly memoryGbH: number;
  readonly diskGbH: number;
  readonly outputPerMemoryGbH: number;
  readonly outputPerDiskGbH: number;
  readonly excluded: number;
  readonly note: string | null;
  readonly byLevelBody: readonly OutputPerGbhBucket[];
}

export interface OutputPerGbhPolicy {
  /** When false the CLI reports the metric switched off (mutation proof). */
  readonly enabled: boolean;
}

const DEFAULT_POLICY: OutputPerGbhPolicy = { enabled: true };

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function levelOf(v: unknown): IsolationLevel | null {
  return typeof v === 'string' && (ISOLATION_LEVELS as readonly string[]).includes(v) ? v as IsolationLevel : null;
}

function bodyOf(v: unknown): CapsuleBody | null {
  return typeof v === 'string' && (CAPSULE_BODIES as readonly string[]).includes(v) ? v as CapsuleBody : null;
}

/** One ledger line → a resource row, or null when the capsule identity or the level/body is missing. */
export function parseCapsuleResourceLine(line: string): { row: CapsuleResourceRow | null; excluded: boolean } {
  let v: unknown;
  try { v = JSON.parse(line); } catch { return { row: null, excluded: true }; }
  if (!v || typeof v !== 'object') return { row: null, excluded: true };
  const e = v as Record<string, unknown>;
  const id = typeof e.id === 'string' && e.id.trim() ? e.id : null;
  const level = levelOf(e.level ?? e.layer);
  const body = bodyOf(e.body ?? e.kind);
  const started = num(e.startedAt);
  const ended = num(e.endedAt);
  const memoryGb = num(e.memoryGb);
  const diskGb = num(e.diskGb);
  if (!id || !level || !body || started === null || ended === null || ended < started || memoryGb === null || diskGb === null) {
    return { row: null, excluded: true };
  }
  return { row: { id, level, body, startedAt: started, endedAt: ended, memoryGb, diskGb }, excluded: false };
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function rate(output: number, gbH: number): number {
  if (gbH <= 0) return 0;
  return round6(output / gbH);
}

export interface AcceptedOutputFact {
  readonly capsuleId: string | null;
}

/** Fold capsule rows that overlap [since, until] and attribute accepted outputs to each (level, body) bucket. */
export function computeOutputPerGbh(
  lines: readonly string[],
  outputs: readonly AcceptedOutputFact[],
  sinceMs: number,
  untilMs: number,
  policy: OutputPerGbhPolicy = DEFAULT_POLICY,
): OutputPerGbhKpi {
  if (!policy.enabled) {
    return {
      output: 0, memoryGbH: 0, diskGbH: 0, outputPerMemoryGbH: 0, outputPerDiskGbH: 0,
      excluded: 0, note: 'output per GB·h switched off', byLevelBody: [],
    };
  }
  const buckets = new Map<string, { level: IsolationLevel; body: CapsuleBody; output: number; memoryGbH: number; diskGbH: number }>();
  const capsuleBucketById = new Map<string, string>();
  let excluded = 0;
  let counted = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const parsed = parseCapsuleResourceLine(line);
    if (!parsed.row) { excluded += parsed.excluded ? 1 : 0; continue; }
    const row = parsed.row;
    const start = Math.max(row.startedAt, sinceMs);
    const end = Math.min(row.endedAt, untilMs);
    if (end <= start) continue;
    const hours = (end - start) / HOUR_MS;
    const key = `${row.level}|${row.body}`;
    const cur = buckets.get(key) ?? { level: row.level, body: row.body, output: 0, memoryGbH: 0, diskGbH: 0 };
    cur.memoryGbH += row.memoryGb * hours;
    cur.diskGbH += row.diskGb * hours;
    buckets.set(key, cur);
    capsuleBucketById.set(row.id, key);
    counted += 1;
  }
  let matchedOutputs = 0;
  for (const fact of outputs) {
    const bucketKey = fact.capsuleId ? capsuleBucketById.get(fact.capsuleId) : undefined;
    if (!bucketKey) {
      excluded += 1;
      continue;
    }
    const bucket = buckets.get(bucketKey);
    if (!bucket) {
      excluded += 1;
      continue;
    }
    bucket.output += 1;
    matchedOutputs += 1;
  }
  const byLevelBody = [...buckets.values()]
    .sort((a, b) => a.level.localeCompare(b.level) || a.body.localeCompare(b.body))
    .map((b): OutputPerGbhBucket => ({
      level: b.level,
      body: b.body,
      output: b.output,
      memoryGbH: round6(b.memoryGbH),
      diskGbH: round6(b.diskGbH),
      outputPerMemoryGbH: rate(b.output, b.memoryGbH),
      outputPerDiskGbH: rate(b.output, b.diskGbH),
    }));
  const memoryGbH = byLevelBody.reduce((s, b) => s + b.memoryGbH, 0);
  const diskGbH = byLevelBody.reduce((s, b) => s + b.diskGbH, 0);
  const note = outputs.length === 0
    ? (counted === 0 && excluded > 0 ? 'no capsule rows in window' : 'no output in window')
    : (matchedOutputs === 0 ? 'missing capsule evidence' : null);
  return {
    output: matchedOutputs,
    memoryGbH: round6(memoryGbH),
    diskGbH: round6(diskGbH),
    outputPerMemoryGbH: rate(matchedOutputs, memoryGbH),
    outputPerDiskGbH: rate(matchedOutputs, diskGbH),
    excluded,
    note,
    byLevelBody,
  };
}

export function formatOutputPerGbh(kpi: OutputPerGbhKpi): string {
  const head = `output/GB·h: memory ${kpi.outputPerMemoryGbH} disk ${kpi.outputPerDiskGbH} (output=${kpi.output} memGB·h=${kpi.memoryGbH} diskGB·h=${kpi.diskGbH} excluded=${kpi.excluded})`;
  const rows = kpi.byLevelBody.map(b =>
    `${b.level}/${b.body} memory ${b.outputPerMemoryGbH} disk ${b.outputPerDiskGbH}`);
  const tail = kpi.note ? `note: ${kpi.note}` : null;
  return [head, ...rows, ...(tail ? [tail] : [])].join(' · ');
}

function capsuleIdOf(v: Record<string, unknown>): string | null {
  if ('capsuleId' in v) return typeof v.capsuleId === 'string' && v.capsuleId.trim() ? v.capsuleId.trim() : null;
  if ('capsule_id' in v) return typeof v.capsule_id === 'string' && v.capsule_id.trim() ? v.capsule_id.trim() : null;
  if (typeof v.capsule === 'string' && v.capsule.trim()) return v.capsule.trim();
  if (v.capsule && typeof v.capsule === 'object') {
    const c = v.capsule as Record<string, unknown>;
    if (typeof c.id === 'string' && c.id.trim()) return c.id.trim();
    if (typeof c.capsuleId === 'string' && c.capsuleId.trim()) return c.capsuleId.trim();
  }
  return typeof v.ref === 'string' && v.ref.trim() ? v.ref.trim() : null;
}

function readAcceptedOutputs(root: string, sinceMs: number, untilMs: number): AcceptedOutputFact[] {
  const facts = join(root, 'fed-state', 'facts.jsonl');
  if (!existsSync(facts)) return [];
  const out: AcceptedOutputFact[] = [];
  let text = '';
  try { text = readFileSync(facts, 'utf8'); } catch { return []; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let v: Record<string, unknown>;
    try { v = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const ts = typeof v.ts === 'string' ? Date.parse(v.ts) : NaN;
    if (!Number.isFinite(ts) || ts < sinceMs || ts > untilMs) continue;
    const accepted = v.type === 'land' || v.type === 'decision' || v.type === 'memory'
      || (v.type === 'receipt' && v.state === 'green');
    if (accepted) out.push({ capsuleId: capsuleIdOf(v) });
  }
  return out;
}

/** Read the capsule workspace ledger under the instance root and fold the window. Missing file = no rows. */
export function outputPerGbhFromRoot(
  root: string,
  sinceMs: number,
  untilMs: number,
  policy: OutputPerGbhPolicy = DEFAULT_POLICY,
): OutputPerGbhKpi {
  const path = join(root, OUTPUT_PER_GBH_LEDGER);
  let lines: string[] = [];
  if (existsSync(path)) {
    try { lines = readFileSync(path, 'utf8').split('\n'); } catch { lines = []; }
  }
  return computeOutputPerGbh(lines, readAcceptedOutputs(root, sinceMs, untilMs), sinceMs, untilMs, policy);
}

export function loadOutputPerGbhPolicy(raw: unknown): OutputPerGbhPolicy {
  if (!raw || typeof raw !== 'object') return DEFAULT_POLICY;
  const enabled = (raw as { enabled?: unknown }).enabled;
  return { enabled: enabled === false ? false : true };
}
