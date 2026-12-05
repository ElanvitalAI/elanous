// COORD-PROBE-30M — the incremental JSONL tail of `eln loop dump` (대표 12-05 08:43 «연방 스냅숏처럼 가볍게»).
//
// S: every dump re-read the tail (tail_bytes · 3 MB) of each agent's cases.jsonl / speak.jsonl / journal and the shared rights exec
//    ledger and parsed it whole — 26.9 s · 437 MB on HQ for 16 agents, too heavy for a 30-min probe.
// C: the dump only needs the rows inside its window; between two dumps a ledger only grows at its end.
// A: one cursor file per agent (<dump root>/.cursor/<id>.json): per ledger path the inode · the byte offset read up to · the rows kept
//    (inside the window). The next read seeks to the offset and parses only the appended bytes, then drops rows older than the window.
//    A shrunk / replaced file (rotation · inode change) or a wider window than the cursor covers = one full tail read (the old way).
//    Pure IO helper · fail-open (an unreadable cursor = a full read). Bytes read are counted (the probe's budget line).
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface CursorEntry { readonly ino: number; readonly offset: number; readonly fromMs: number; readonly rows: readonly unknown[] }
export interface CursorFile { readonly v: 1; readonly files: Record<string, CursorEntry> }
export interface ReadStats { bytes: number; full: number; incremental: number }

export function loadCursor(path: string): CursorFile {
  try { const j = JSON.parse(readFileSync(path, 'utf8')) as CursorFile; return j && j.v === 1 && j.files && typeof j.files === 'object' ? { v: 1, files: { ...j.files } } : { v: 1, files: {} }; }
  catch { return { v: 1, files: {} }; }
}
export function saveCursor(path: string, c: CursorFile): void {
  try { mkdirSync(dirname(path), { recursive: true }); const t = `${path}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(c)); renameSync(t, path); } catch { /* next dump reads full */ }
}

const parseLines = <T>(text: string): T[] => text.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } });
const atMs = (r: unknown): number => { const a = r && typeof r === 'object' ? (r as { at?: unknown }).at : undefined; return typeof a === 'string' ? Date.parse(a) : NaN; };

/** Rows of `path` with `at` ≥ fromMs: the appended bytes since the cursor (or one tail read of ≤ tailBytes) · the cursor is updated in place. */
export function readJsonlSince<T>(path: string, cur: CursorFile, fromMs: number, tailBytes: number, stats: ReadStats, maxRows: number): T[] {
  if (!existsSync(path)) { delete cur.files[path]; return []; }
  const fd = openSync(path, 'r');
  try {
    const st = fstatSync(fd); const size = st.size; const ino = Number(st.ino);
    const prev = cur.files[path];
    const incremental = !!prev && prev.ino === ino && prev.offset <= size && prev.fromMs <= fromMs && size - prev.offset <= tailBytes;
    const start = incremental ? prev!.offset : Math.max(0, size - tailBytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    if (len > 0) readSync(fd, buf, 0, len, start);
    stats.bytes += len; if (incremental) stats.incremental += 1; else stats.full += 1;
    let text = buf.toString('utf8');
    if (!incremental && start > 0) text = text.slice(text.indexOf('\n') + 1);
    // a torn last line (writer mid-append) stays for the next read
    const lastNl = text.lastIndexOf('\n');
    const complete = lastNl < 0 ? '' : text.slice(0, lastNl + 1);
    const consumed = Buffer.byteLength(text.slice(0, lastNl + 1), 'utf8') + (incremental ? 0 : len - Buffer.byteLength(text, 'utf8'));
    const fresh = parseLines<T>(complete);
    const keep = (r: unknown): boolean => { const t = atMs(r); return !Number.isFinite(t) || t >= fromMs; };
    const rows = [...(incremental ? prev!.rows as T[] : []), ...fresh].filter(keep).slice(-maxRows);
    cur.files[path] = { ino, offset: start + consumed, fromMs, rows };
    return rows;
  } finally { closeSync(fd); }
}
