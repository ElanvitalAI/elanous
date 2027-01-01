// SUBAGENT-KPI-OUTPUT-PER-GBH — usable accepted output per memory-GB·h and disk-GB·h by isolation level and body.
// S: `eln fed kpi` showed per-host subagent density and landings/h by body, but not usable output per memory/disk GB·h by level and body.
// C: capsule outcomes (loop-agents/fleet-conductor/ledger.json) + workspace annotations (capsule-workspace.jsonl / capsule-ws/ledger.sqlite)
//    hold outcome class, body, duration, peak RSS, isolation level, and disk bytes across the same [start, end) clock window.
// Q: what is the usable accepted output per memory-GB·h and disk-GB·h by level and body?
// A: fold finished non-mission capsule rows in [start, end), count missing/incomplete rows in `excluded`, and return 0 with a note when usable output is 0.
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withEnded } from '../kit/fleet-conductor/ended-batches.js';
import { readLargeJson } from '../kit/large-json.js';

const MIB_PER_GIB = 1024; // not-policy: unit conversion
const BYTES_PER_GIB = 1024 ** 3; // not-policy: unit conversion
const MIN_PER_HOUR = 60; // not-policy: unit conversion
const MS_PER_HOUR = 3_600_000; // not-policy: unit conversion

export const CAPSULE_LEVELS = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
export type CapsuleLevel = typeof CAPSULE_LEVELS[number];

const LEVEL_SET = new Set<string>(CAPSULE_LEVELS);
const BODY_RE = /^[a-z][a-z0-9-]*$/u;
const USABLE_CLASSES = new Set(['pr', 'closed-with-evidence']);

export interface CapsuleOutcomeRow {
  readonly goal?: string;
  readonly class?: string;
  readonly body?: string;
  readonly level?: string;
  readonly wallMin?: number | null;
  readonly peakRssMb?: number | null;
  readonly diskMb?: number | null;
  readonly diskBytes?: number | null;
  readonly upperBytes?: number | null;
  readonly memoryGbHours?: number | null;
  readonly diskGbHours?: number | null;
  readonly usableOutputs?: number | null;
  readonly at?: string;
  readonly finishedAt?: string;
}

export interface CapsuleOutputBatch {
  readonly at?: string;
  readonly finishedAt?: string;
  readonly state?: string;
  readonly executionPath?: string;
  readonly goals?: readonly string[];
  readonly outcomes?: readonly CapsuleOutcomeRow[];
}

export interface CapsuleWorkspaceAnnotation {
  readonly goal: string;
  readonly level?: string;
  readonly root?: string | null;
}

export interface OutputPerGbhBucket {
  readonly rows: number;
  readonly usableOutputs: number;
  readonly memoryGbHours: number;
  readonly diskGbHours: number;
  readonly outputPerMemoryGbHour: number | null;
  readonly outputPerDiskGbHour: number | null;
}

export interface CapsuleOutputKpi {
  readonly source: 'capsule-ledger';
  readonly provenance: 'available' | 'unavailable';
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly hours: number;
  readonly total: OutputPerGbhBucket;
  readonly byLevel: Partial<Record<CapsuleLevel, OutputPerGbhBucket>>;
  readonly byBody: Record<string, OutputPerGbhBucket>;
  readonly byLevelAndBody: Record<string, OutputPerGbhBucket>;
  readonly excluded: number;
  readonly note: string | null;
}

interface BucketAcc {
  rows: number;
  usableOutputs: number;
  memoryGbHours: number;
  diskGbHours: number;
}

const finiteNonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const finitePos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const emptyAcc = (): BucketAcc => ({ rows: 0, usableOutputs: 0, memoryGbHours: 0, diskGbHours: 0 });

function finalizeBucket(acc: BucketAcc, zeroWhenNoOutput = false): OutputPerGbhBucket {
  const mem = acc.memoryGbHours > 0
    ? acc.usableOutputs / acc.memoryGbHours
    : (zeroWhenNoOutput && acc.usableOutputs === 0 ? 0 : null);
  const disk = acc.diskGbHours > 0
    ? acc.usableOutputs / acc.diskGbHours
    : (zeroWhenNoOutput && acc.usableOutputs === 0 ? 0 : null);
  return {
    rows: acc.rows,
    usableOutputs: acc.usableOutputs,
    memoryGbHours: acc.memoryGbHours,
    diskGbHours: acc.diskGbHours,
    outputPerMemoryGbHour: mem,
    outputPerDiskGbHour: disk,
  };
}

function addToAcc(acc: BucketAcc, usableOutputs: number, memoryGbHours: number, diskGbHours: number): void {
  acc.rows += 1;
  acc.usableOutputs += usableOutputs;
  acc.memoryGbHours += memoryGbHours;
  acc.diskGbHours += diskGbHours;
}

export function resolveDiskGbHours(
  o: CapsuleOutcomeRow,
  workspaceByGoal: ReadonlyMap<string, CapsuleWorkspaceAnnotation>,
  diskBytesByPath: ReadonlyMap<string, number>,
): number | null {
  if (finiteNonNeg(o.diskGbHours)) return o.diskGbHours;
  if (!finitePos(o.wallMin)) return null;
  if (finiteNonNeg(o.diskMb)) return (o.diskMb / MIB_PER_GIB) * (o.wallMin / MIN_PER_HOUR);
  if (finiteNonNeg(o.diskBytes)) return (o.diskBytes / BYTES_PER_GIB) * (o.wallMin / MIN_PER_HOUR);
  if (finiteNonNeg(o.upperBytes)) return (o.upperBytes / BYTES_PER_GIB) * (o.wallMin / MIN_PER_HOUR);
  const wsRoot = typeof o.goal === 'string' ? workspaceByGoal.get(o.goal)?.root : null;
  const wsBytes = wsRoot ? diskBytesByPath.get(wsRoot) : undefined;
  if (finiteNonNeg(wsBytes)) return (wsBytes / BYTES_PER_GIB) * (o.wallMin / MIN_PER_HOUR);
  return null;
}

export function resolveMemoryGbHours(o: CapsuleOutcomeRow): number | null {
  if (finiteNonNeg(o.memoryGbHours)) return o.memoryGbHours;
  if (!finitePos(o.wallMin) || !finiteNonNeg(o.peakRssMb)) return null;
  return (o.peakRssMb / MIB_PER_GIB) * (o.wallMin / MIN_PER_HOUR);
}

/** Pure: compute usable output per memory-GB·h and disk-GB·h by level and body for [startMs, endMs). */
export function capsuleOutputKpi(
  batches: readonly CapsuleOutputBatch[] | null,
  startMs: number,
  endMs: number,
  opts: {
    readonly workspaceByGoal?: ReadonlyMap<string, CapsuleWorkspaceAnnotation>;
    readonly diskBytesByPath?: ReadonlyMap<string, number>;
  } = {},
): CapsuleOutputKpi {
  const hours = Math.max((endMs - startMs) / MS_PER_HOUR, 1e-9);
  const windowStart = new Date(startMs).toISOString();
  const windowEnd = new Date(endMs).toISOString();
  if (batches === null) {
    return {
      source: 'capsule-ledger',
      provenance: 'unavailable',
      windowStart,
      windowEnd,
      hours,
      total: finalizeBucket(emptyAcc(), false),
      byLevel: {},
      byBody: Object.create(null),
      byLevelAndBody: Object.create(null),
      excluded: 0,
      note: 'capsule ledger unavailable',
    };
  }

  const workspaceByGoal = opts.workspaceByGoal ?? new Map<string, CapsuleWorkspaceAnnotation>();
  const diskBytesByPath = opts.diskBytesByPath ?? new Map<string, number>();
  const totalAcc = emptyAcc();
  const levelAcc = new Map<CapsuleLevel, BucketAcc>();
  const bodyAcc = new Map<string, BucketAcc>();
  const levelBodyAcc = new Map<string, BucketAcc>();
  let excluded = 0;

  for (const b of batches) {
    if (!b || typeof b !== 'object') continue;
    if (b.executionPath === 'mission') continue;
    if (b.executionPath !== undefined && b.executionPath !== 'capsule' && b.executionPath !== 'subagent') continue;
    if (b.state === 'placed' && !b.finishedAt && !Array.isArray(b.outcomes)) continue;

    const batchTs = Date.parse(b.finishedAt ?? b.at ?? '');
    const batchInWindow = Number.isFinite(batchTs) && batchTs >= startMs && batchTs < endMs;

    if (!Array.isArray(b.outcomes)) {
      if (batchInWindow) {
        excluded += Array.isArray(b.goals) && b.goals.length > 0 ? b.goals.length : 1;
      }
      continue;
    }

    if (batchInWindow && Array.isArray(b.goals)) {
      const present = new Set(b.outcomes.flatMap(o => (o && typeof o.goal === 'string' && o.goal ? [o.goal] : [])));
      for (const goal of b.goals) {
        if (!present.has(goal)) excluded += 1;
      }
    }

    for (const o of b.outcomes) {
      if (!o || typeof o !== 'object') {
        if (batchInWindow) excluded += 1;
        continue;
      }
      const rowTs = o.finishedAt || o.at ? Date.parse(o.finishedAt ?? o.at ?? '') : batchTs;
      if (!Number.isFinite(rowTs) || rowTs < startMs || rowTs >= endMs) continue;

      const rawLevel = o.level ?? (typeof o.goal === 'string' ? workspaceByGoal.get(o.goal)?.level : undefined);
      const level = typeof rawLevel === 'string' && LEVEL_SET.has(rawLevel) ? (rawLevel as CapsuleLevel) : null;
      const body = typeof o.body === 'string' && BODY_RE.test(o.body) ? o.body : null;
      const memGbh = resolveMemoryGbHours(o);
      const diskGbh = resolveDiskGbHours(o, workspaceByGoal, diskBytesByPath);

      if (!level || !body || memGbh === null || diskGbh === null) {
        excluded += 1;
        continue;
      }

      const usable = typeof o.usableOutputs === 'number' && Number.isInteger(o.usableOutputs) && o.usableOutputs >= 0
        ? o.usableOutputs
        : (typeof o.class === 'string' && USABLE_CLASSES.has(o.class) ? 1 : 0);

      addToAcc(totalAcc, usable, memGbh, diskGbh);
      let lv = levelAcc.get(level);
      if (!lv) { lv = emptyAcc(); levelAcc.set(level, lv); }
      addToAcc(lv, usable, memGbh, diskGbh);
      let bd = bodyAcc.get(body);
      if (!bd) { bd = emptyAcc(); bodyAcc.set(body, bd); }
      addToAcc(bd, usable, memGbh, diskGbh);
      const lbKey = `${level}:${body}`;
      let lb = levelBodyAcc.get(lbKey);
      if (!lb) { lb = emptyAcc(); levelBodyAcc.set(lbKey, lb); }
      addToAcc(lb, usable, memGbh, diskGbh);
    }
  }

  const byLevel: Partial<Record<CapsuleLevel, OutputPerGbhBucket>> = {};
  for (const level of CAPSULE_LEVELS) {
    const acc = levelAcc.get(level);
    if (acc) byLevel[level] = finalizeBucket(acc, false);
  }
  const byBody: Record<string, OutputPerGbhBucket> = Object.create(null);
  for (const [body, acc] of [...bodyAcc.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    byBody[body] = finalizeBucket(acc, false);
  }
  const byLevelAndBody: Record<string, OutputPerGbhBucket> = Object.create(null);
  for (const [key, acc] of [...levelBodyAcc.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    byLevelAndBody[key] = finalizeBucket(acc, false);
  }

  const noOutput = totalAcc.usableOutputs === 0;
  const note = noOutput
    ? (totalAcc.rows === 0
      ? 'no capsule rows in window'
      : (totalAcc.diskGbHours === 0 ? 'no usable output in window (zero disk-GB·h)' : 'no usable output in window'))
    : null;

  return {
    source: 'capsule-ledger',
    provenance: 'available',
    windowStart,
    windowEnd,
    hours,
    total: finalizeBucket(totalAcc, noOutput),
    byLevel,
    byBody,
    byLevelAndBody,
    excluded,
    note,
  };
}

export function readWorkspaceAnnotations(root: string): Map<string, CapsuleWorkspaceAnnotation> {
  const out = new Map<string, CapsuleWorkspaceAnnotation>();
  const path = join(root, 'capsule-workspace.jsonl');
  if (!existsSync(path)) return out;
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as Partial<CapsuleWorkspaceAnnotation>;
        if (typeof row.goal === 'string' && row.goal) {
          out.set(row.goal, {
            goal: row.goal,
            ...(typeof row.level === 'string' ? { level: row.level } : {}),
            ...(row.root !== undefined ? { root: row.root } : {}),
          });
        }
      } catch { /* skip malformed line */ }
    }
  } catch { /* fail-open */ }
  return out;
}

export function readWorkspaceDiskBytes(root: string): Map<string, number> {
  const out = new Map<string, number>();
  const dbPath = join(root, 'capsule-ws', 'ledger.sqlite');
  if (!existsSync(dbPath)) return out;
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    const rows = db.query('SELECT path, value FROM rows').all() as Array<{ path?: string; value?: string }>;
    for (const r of rows) {
      if (typeof r.path !== 'string' || typeof r.value !== 'string') continue;
      try {
        const parsed = JSON.parse(r.value) as { bytes?: unknown; upperBytes?: unknown };
        const bytes = finitePos(parsed.upperBytes) ? parsed.upperBytes : (finiteNonNeg(parsed.bytes) ? parsed.bytes : null);
        if (bytes !== null) out.set(r.path, bytes);
      } catch { /* skip malformed row */ }
    }
  } catch { /* fail-open */ } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
  return out;
}

export function readCapsuleOutputKpi(root: string, startMs: number, endMs: number): CapsuleOutputKpi {
  let batches: CapsuleOutputBatch[] | null = null;
  try {
    const ledger = readLargeJson(join(root, 'loop-agents/fleet-conductor/ledger.json'));
    if (ledger?.batches && typeof ledger.batches === 'object' && !Array.isArray(ledger.batches)) {
      batches = Object.values(withEnded(join(root, 'loop-agents/fleet-conductor'), ledger.batches as Record<string, CapsuleOutputBatch>, { since: startMs }));
    }
  } catch { /* Missing or unreadable ledger keeps provenance unavailable. */ }
  const workspaceByGoal = batches === null ? undefined : readWorkspaceAnnotations(root);
  const needsDiskDb = workspaceByGoal && [...workspaceByGoal.values()].some(v => typeof v.root === 'string' && v.root.length > 0);
  const diskBytesByPath = needsDiskDb ? readWorkspaceDiskBytes(root) : undefined;
  return capsuleOutputKpi(batches, startMs, endMs, { workspaceByGoal, diskBytesByPath });
}

export interface MeasuredGbHours {
  readonly memoryGbH: number;
  readonly diskGbH: number;
  readonly byLevel: Record<string, { readonly memoryGbH: number; readonly diskGbH: number }>;
  readonly byBody: Record<string, { readonly memoryGbH: number; readonly diskGbH: number }>;
}

/** Extra GB-hours breakdown derived solely from main's OutputPerGbhKpi (no second numerator). */
export function measuredGbHoursFromKpi(kpi: {
  readonly memoryGbH: number;
  readonly diskGbH: number;
  readonly byLevelBody: readonly { readonly level: string; readonly body: string; readonly memoryGbH: number; readonly diskGbH: number }[];
}): MeasuredGbHours {
  const byLevel: Record<string, { memoryGbH: number; diskGbH: number }> = {};
  const byBody: Record<string, { memoryGbH: number; diskGbH: number }> = {};
  for (const row of kpi.byLevelBody) {
    const lv = (byLevel[row.level] ??= { memoryGbH: 0, diskGbH: 0 });
    lv.memoryGbH += row.memoryGbH;
    lv.diskGbH += row.diskGbH;
    const bd = (byBody[row.body] ??= { memoryGbH: 0, diskGbH: 0 });
    bd.memoryGbH += row.memoryGbH;
    bd.diskGbH += row.diskGbH;
  }
  return { memoryGbH: kpi.memoryGbH, diskGbH: kpi.diskGbH, byLevel, byBody };
}

export function formatCapsuleOutputKpi(kpi: CapsuleOutputKpi): string {
  if (kpi.provenance === 'unavailable') return 'Usable output per GB·h: UNMEASURED (capsule ledger unavailable)';
  const num = (v: number | null) => v === null ? 'n/a' : String(Number(v.toFixed(3)));
  const gbh = (v: number) => String(Number(v.toFixed(3)));
  const bucketText = (b: OutputPerGbhBucket) =>
    `mem=${num(b.outputPerMemoryGbHour)} (${b.usableOutputs}/${gbh(b.memoryGbHours)}) disk=${num(b.outputPerDiskGbHour)} (${b.usableOutputs}/${gbh(b.diskGbHours)})`;
  const levels = CAPSULE_LEVELS
    .flatMap(level => {
      const b = kpi.byLevel[level];
      return b ? [`${level} ${bucketText(b)}`] : [];
    })
    .join(', ');
  const bodies = Object.entries(kpi.byBody)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([body, b]) => `${body} ${bucketText(b)}`)
    .join(', ');
  return [
    `Usable output per GB·h: mem=${num(kpi.total.outputPerMemoryGbHour)} (${kpi.total.usableOutputs}/${gbh(kpi.total.memoryGbHours)}) · disk=${num(kpi.total.outputPerDiskGbHour)} (${kpi.total.usableOutputs}/${gbh(kpi.total.diskGbHours)})`,
    `by-level [${levels}]`,
    `by-body [${bodies}]`,
    `excluded=${kpi.excluded}`,
    ...(kpi.note ? [`note=${kpi.note}`] : []),
  ].join(' · ');
}
