// RESOURCE-LEDGER-COMPACT — roll allocations closed long ago out of the live resource ledger (graphs/policies/resource-ledger-compact.yaml).
// S: 12-06 the ledger was 132 MB · 378k rows, 82 % alloc.reserve/grant/release triples. Every grant and every world write reads the
//    whole file inside the one ledger lock (recordAllocEventsWith · recordWorldEventsWith) — 3.7 s a read, writers queued for minutes.
// A: planCompaction (pure) marks every row of an allocation whose close (alloc.release · alloc.reclaim) is older than the retention;
//    compactResourceLedger reads a newline-ended prefix WITHOUT the lock, writes the kept rows to a temp file and the moved rows to an
//    archive segment, then — inside the lock, briefly — copies the tail appended meanwhile and renames the temp over the live file.
//    Appends are the only writes (every writer appends under the lock), so the prefix cannot change underneath.
// 세 얼굴: 관측 = {stateRoot}/resource-ledger/compact.json · 판단 근거 = the policy file · 수복과 인계 = the archive segment holds every
//          moved row byte for byte · any failure leaves the live file as it was (the temp file is removed).
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resourceLedgerPath, withResourceLedgerLock } from './resource-ledger.js';

export interface CompactPolicy { readonly retainClosedAllocHours: number; readonly minBytes: number; readonly archiveKeepDays: number }
export const compactPolicyPath = (repo = resolve(import.meta.dir, '../..')): string => join(repo, 'graphs', 'policies', 'resource-ledger-compact.yaml');
export function parseCompactPolicy(text: string): CompactPolicy {
  const d = parse(text) as Record<string, unknown> | null;
  const n = (k: string): number => { const v = d?.[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`resource-ledger-compact policy: ${k} must be a number ≥ 0`); return v; };
  return { retainClosedAllocHours: n('retain_closed_alloc_hours'), minBytes: n('min_bytes'), archiveKeepDays: n('archive_keep_days') };
}

const ALLOC_ROWS = new Set(['alloc.reserve', 'alloc.grant', 'alloc.queue', 'alloc.release', 'alloc.reclaim']);
const CLOSES = new Set(['alloc.release', 'alloc.reclaim']);

/** Pure: which lines leave (true = moved). An allocation leaves whole — every row of an id whose close is older than `cutMs`. */
export function planCompaction(lines: readonly string[], cutMs: number): { moved: boolean[]; ids: number } {
  const rows = lines.map((l) => { try { return JSON.parse(l) as { event?: string; id?: string; at?: string }; } catch { return null; } });
  const closedAt = new Map<string, number>();
  for (const r of rows) if (r?.event && CLOSES.has(r.event) && typeof r.id === 'string' && typeof r.at === 'string') {
    const t = Date.parse(r.at); if (Number.isFinite(t)) closedAt.set(r.id, Math.max(closedAt.get(r.id) ?? 0, t));
  }
  const gone = new Set([...closedAt].filter(([, t]) => t < cutMs).map(([id]) => id));
  return { moved: rows.map(r => !!r?.event && ALLOC_ROWS.has(r.event) && typeof r.id === 'string' && gone.has(r.id)), ids: gone.size };
}

export interface CompactReport {
  readonly at: string; readonly outcome: 'compacted' | 'skipped' | 'nothing' | 'error';
  readonly why?: string; readonly beforeBytes?: number; readonly afterBytes?: number; readonly movedRows?: number; readonly allocations?: number;
  readonly tailBytes?: number; readonly segment?: string; readonly prunedSegments?: number;
}

function readFrom(path: string, offset: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size; const buf = Buffer.alloc(Math.max(0, size - offset)); let got = 0;
    while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, offset + got); if (n <= 0) break; got += n; }
    return buf.subarray(0, got);
  } finally { closeSync(fd); }
}

/** Split a buffer into newline-ended line slices (bytes kept as they are · the unfinished tail is not a line). */
function lineSlices(buf: Buffer): { lines: Buffer[]; end: number } {
  const lines: Buffer[] = []; let start = 0;
  for (let i = buf.indexOf(0x0a); i !== -1; i = buf.indexOf(0x0a, start)) { lines.push(buf.subarray(start, i + 1)); start = i + 1; }
  return { lines, end: start };
}

/** `seam.beforeLock` = sims only: a writer (or another compactor) acting between the unlocked read and the lock. */
export function compactResourceLedger(path: string, policy: CompactPolicy, now = new Date(), seam: { beforeLock?: () => void } = {}): CompactReport {
  const at = now.toISOString();
  if (!existsSync(path)) return { at, outcome: 'skipped', why: 'no ledger' };
  const st = statSync(path); const beforeBytes = st.size;
  if (beforeBytes < policy.minBytes) return { at, outcome: 'skipped', why: `${beforeBytes} B < min_bytes ${policy.minBytes}`, beforeBytes };
  const all = readFileSync(path);
  const { lines, end } = lineSlices(all);                   // a half-written last line stays for the tail
  const plan = planCompaction(lines.map(l => l.toString('utf8')), now.getTime() - policy.retainClosedAllocHours * 3_600_000);
  const movedRows = plan.moved.filter(Boolean).length;
  if (!movedRows) return { at, outcome: 'nothing', beforeBytes, movedRows: 0, allocations: 0 };
  const archiveDir = join(dirname(path), 'archive'); mkdirSync(archiveDir, { recursive: true });
  const segment = join(archiveDir, `events-${at.replace(/[-:]/g, '').slice(0, 15)}-${process.pid}.jsonl`);
  const tmp = `${path}.compact-${process.pid}.tmp`;
  let tailBytes = 0;
  try {
    // the archive first (a unique segment): the moved rows exist there before the live file stops holding them
    writeFileSync(segment, Buffer.concat(lines.filter((_, i) => plan.moved[i])), { flag: 'wx' });
    writeFileSync(tmp, Buffer.concat(lines.filter((_, i) => !plan.moved[i])));          // bytes as read (no re-encoding)
    seam.beforeLock?.();
    let done: string | null = 'ledger lock refused';
    withResourceLedgerLock(path, () => {
      // the file must be the one we read, only grown: another compaction (or anything that replaced it) since our read = no rename
      const cur = statSync(path);
      if (cur.ino !== st.ino || cur.dev !== st.dev || cur.size < end) { done = 'the ledger was replaced since the read — the next run compacts'; return; }
      const tail = readFrom(path, end); tailBytes = tail.length;   // rows appended since the read (appends only — the prefix is as read)
      if (tail.length) appendFileSync(tmp, tail);
      renameSync(tmp, path); done = null;
    });
    if (done) throw new Error(done);
  } catch (e) {
    rmSync(tmp, { force: true }); rmSync(segment, { force: true });   // the live file is untouched → its rows were never moved
    return { at, outcome: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 200), beforeBytes };
  }
  let prunedSegments = 0;
  try {
    for (const f of readdirSync(archiveDir)) {
      const p = join(archiveDir, f);
      if (f.startsWith('events-') && now.getTime() - statSync(p).mtimeMs > policy.archiveKeepDays * 86_400_000) { rmSync(p, { force: true }); prunedSegments++; }
    }
  } catch { /* pruning is housekeeping */ }
  return { at, outcome: 'compacted', beforeBytes, afterBytes: statSync(path).size, movedRows, allocations: plan.ids, tailBytes, segment, prunedSegments };
}

/** The node's stdout line and report files: a run that compacted / found nothing / was skipped is `ok` and touches the goal file
 *  (compact.json) · an error is `error`, never touches the goal (compact-error.json instead) · a goal that cannot be written is an error. */
export function finishCompaction(dir: string, report: CompactReport): { outcome: 'ok' | 'error'; result: CompactReport['outcome']; report: CompactReport } {
  if (report.outcome === 'error') {
    try { writeFileSync(join(dir, 'compact-error.json'), JSON.stringify(report)); } catch { /* the stdout line still tells */ }
    return { outcome: 'error', result: report.outcome, report };
  }
  try { writeFileSync(join(dir, 'compact.json'), JSON.stringify(report)); }
  catch (e) { return { outcome: 'error', result: 'error', report: { ...report, why: `report not written: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` } }; }
  return { outcome: 'ok', result: report.outcome, report };
}

/** Graph node (graphs/triggers/resource-ledger-compact.yaml): one pass on this instance's ledger. */
if (import.meta.main) {
  const path = resourceLedgerPath();
  let report: CompactReport;
  try { report = compactResourceLedger(path, parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'))); }
  catch (e) { report = { at: new Date().toISOString(), outcome: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 200) }; }
  const f = finishCompaction(dirname(path), report);
  console.log(JSON.stringify({ ...f.report, outcome: f.outcome, result: f.result }));
}
