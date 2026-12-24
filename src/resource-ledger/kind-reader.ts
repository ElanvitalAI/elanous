// LEDGER-KIND-READER — the rows of a few event kinds from the append-only resource ledger, without holding the rest.
//
// S: a chat child asks for the LLM policy rows (a handful) and got them by parsing and keeping the whole ledger (540k rows: ≈ 330 MB
//    of heap per process for life, and a much higher peak on the first turn; msb1 hands went 169 → 2,506 → 835 MB, 12-23).
// A: the file is read in blocks; only lines that hold a wanted kind as a JSON string are decoded, parsed and kept. The next read
//    starts where the last one ended (same file, grown, its head and tail unchanged), otherwise the file is read again from its head.
// 판단 근거 = the same row validation as the full reader (a bad row of a wanted kind throws). A bad row of another kind is not judged here.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { parseResourceLedgerEvents, type ResourceLedgerEvent } from './resource-ledger.js';

const BLOCK_BYTES = 4 * 1024 * 1024; // 출처: LEDGER-KIND-READER bounds the bytes held at once; a longer row grows the block
const SIG_BYTES = 256; // 출처: #43194 the head and the tail that tell an appended file from a rewritten one
const NEWLINE = 0x0a;
// A kind may be written with escapes (`llm\u002doverride`), which the full reader reads. `JSON.stringify` writes them for control
// characters only, so looking at every line that has one costs little.
const ESCAPE = Buffer.from('\\u00');

interface Kept { dev: number; ino: number; size: number; mtimeMs: number; end: number; sig: string; rows: readonly ResourceLedgerEvent[] }
const kept = new Map<string, Kept>();
export function resetLedgerKindCache(): void { kept.clear(); }

function slice(fd: number, start: number, length: number, bytes = Buffer.allocUnsafe(length)): Buffer {
  let off = 0;
  while (off < length) { const n = readSync(fd, bytes, off, length - off, start + off); if (n <= 0) break; off += n; }
  return bytes.subarray(0, off);
}
const sigOf = (fd: number, end: number): string => {
  const size = Math.min(SIG_BYTES, end);
  return `${slice(fd, 0, size).toString('base64')}:${slice(fd, end - size, size).toString('base64')}`;
};

/** The whole lines of `block` that hold one of `needles`, in file order. */
function linesWith(block: Buffer, needles: readonly Buffer[]): string[] {
  const starts = new Set<number>();
  for (const needle of needles) {
    for (let at = block.indexOf(needle); at >= 0;) {
      starts.add(block.lastIndexOf(NEWLINE, at) + 1);
      const next = block.indexOf(NEWLINE, at);
      at = next < 0 ? -1 : block.indexOf(needle, next);
    }
  }
  return [...starts].sort((a, b) => a - b).map(start => {
    const end = block.indexOf(NEWLINE, start);
    return block.toString('utf8', start, end < 0 ? block.length : end);
  });
}

/** Is this line a row of a wanted kind? Rows of other kinds are not judged, whatever they quote and however broken they are. */
function isWanted(line: string, wanted: ReadonlySet<string>): boolean {
  try { return wanted.has((JSON.parse(line) as { event?: string } | null)?.event ?? ''); }
  catch { return wanted.has(/"event"\s*:\s*"([^"]*)"/.exec(line)?.[1] ?? ''); } // broken JSON that names a wanted kind is that kind's bad row
}

/** Only the last row of each key is wanted: the others are let go block by block. `key` answers null for a row nobody needs. */
export interface KeepLast { readonly name: string; readonly key: (row: ResourceLedgerEvent) => string | null }

function lastOfEach(rows: readonly ResourceLedgerEvent[], keep: KeepLast): ResourceLedgerEvent[] {
  const last = new Map<string, ResourceLedgerEvent>();
  for (const row of rows) { const key = keep.key(row); if (key !== null) { last.delete(key); last.set(key, row); } }
  return [...last.values()];
}

/** Rows whose `event` is one of `kinds`, in file order; with `keep`, the last one of each key. Throws when the file cannot be read or a wanted row is invalid. */
export function readResourceLedgerKinds<K extends ResourceLedgerEvent['event']>(kinds: readonly K[], path: string, keep?: KeepLast): readonly Extract<ResourceLedgerEvent, { event: K }>[] {
  const key = `${path}\n${[...kinds].sort().join(',')}\n${keep?.name ?? ''}`;
  const wanted = new Set<string>(kinds);
  const needles = [...kinds.map(kind => Buffer.from(JSON.stringify(kind))), ESCAPE];
  const fd = openSync(path, 'r');
  try {
    const st = fstatSync(fd);
    const prev = kept.get(key);
    // an append always grows the file: the same size with another write time is an edit in place
    const appended = prev && (st.size > prev.size || (st.size === prev.size && st.mtimeMs === prev.mtimeMs));
    const grew = prev && appended && prev.dev === st.dev && prev.ino === st.ino && sigOf(fd, prev.end) === prev.sig;
    let found: ResourceLedgerEvent[] = [];
    const take = (block: Buffer): void => {
      const lines = linesWith(block, needles).filter(line => isWanted(line, wanted));
      if (lines.length) for (const row of parseResourceLedgerEvents(lines.join('\n'))) found.push(Object.freeze(row));
      if (keep) found = lastOfEach(found, keep);
    };
    let end = grew ? prev.end : 0;
    // one buffer for the whole pass: a fresh one per block leaves the file's size in uncollected garbage
    let buffer = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, st.size - end));
    while (end < st.size) {
      const asked = Math.min(buffer.length, st.size - end);
      const block = slice(fd, end, asked, buffer);
      if (block.length < asked) throw new Error('resource ledger shrank while it was read');
      const whole = block.lastIndexOf(NEWLINE) + 1;
      if (whole > 0) { take(block.subarray(0, whole)); end += whole; continue; }
      if (end + block.length < st.size) { buffer = Buffer.allocUnsafe(Math.min(buffer.length * 2, st.size - end)); continue; } // one row longer than the block
      // the last line has no newline: a finished row of a hand-written file counts, a half-written one waits for the next read
      let finished = true;
      try { JSON.parse(block.toString('utf8')); } catch { finished = false; }
      if (finished) { take(block); end += block.length; } // outside the try: a finished row that is invalid throws like any other
      break;
    }
    const all = grew ? (found.length ? [...prev.rows, ...found] : prev.rows) : found;
    const rows = keep && all !== prev?.rows ? lastOfEach(all, keep) : all;
    kept.set(key, { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, end, sig: sigOf(fd, end), rows });
    return rows as readonly Extract<ResourceLedgerEvent, { event: K }>[];
  } finally { closeSync(fd); }
}
