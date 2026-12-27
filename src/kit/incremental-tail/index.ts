// Observation: kind and bytesRead. Decision: inode, size and bounded head/tail fingerprints.
// Recovery: rebuild the cursor and rows from disk when the file identity or fingerprints change.
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';

/** Bytes before the read offset that must still match for an append read (an in-place rewrite changes them). */
export const TAIL_FINGERPRINT_BYTES = 64;
const NEWLINE = 0x0a;

export interface JsonlTailState<T> {
  readonly dev: number;
  readonly ino: number;
  /** File change time at the start of the read, for same-size rewrites. */
  readonly changedAtNs: bigint;
  /** Bytes of the file consumed so far (complete lines ⊕ a trailing line that already parsed). */
  readonly offset: number;
  /** The last ≤ TAIL_FINGERPRINT_BYTES bytes read, including the pending fragment. */
  readonly fingerprint: Buffer;
  /** The first ≤ TAIL_FINGERPRINT_BYTES bytes of the file (a rewrite that changes the head is a full read). */
  readonly head: Buffer;
  /** An incomplete trailing line (no newline yet, not valid JSON yet), kept as bytes so a split UTF-8 char survives. */
  readonly partial: Buffer;
  /** Parsed rows. Shared between reads — callers must not mutate this array. */
  readonly rows: readonly T[];
}

export type JsonlTailKind = 'full' | 'append' | 'same' | 'missing';

export interface JsonlTailRead<T> {
  readonly kind: JsonlTailKind;
  readonly state: JsonlTailState<T> | null;
  readonly rows: readonly T[];
  /** Rows added by this read (all rows on a full read). */
  readonly added: number;
  /** Actual payload and fingerprint bytes returned by file reads. */
  readonly bytesRead: number;
}

function readRange(fd: number, start: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const n = readSync(fd, buffer, filled, length - filled, start + filled);
    if (n <= 0) break;
    filled += n;
  }
  return filled === length ? buffer : buffer.subarray(0, filled);
}

export interface JsonlTailPolicy<T> {
  /** Return null to skip a line. Throw to reject malformed complete records. */
  decode(line: string): T | null;
  /** Optionally accept a final row before its newline arrives. */
  decodeTrailing?(line: string): T | null;
  /** Whether to report an open failure as missing. Defaults to ENOENT only. */
  ignoreOpenError?(error: unknown): boolean;
  /** An append-only ledger that others write all the time: rows appended while it is read belong to the next read.
   *  A file that was replaced, cut, or whose head or last read bytes changed meanwhile is still refused. */
  readonly acceptGrowth?: boolean;
}

function parseChunk<T>(bytes: Buffer, policy: JsonlTailPolicy<T>): { rows: T[]; consumed: number; partial: Buffer } {
  const rows: T[] = [];
  const lastNewline = bytes.lastIndexOf(NEWLINE);
  const complete = lastNewline >= 0 ? bytes.subarray(0, lastNewline + 1) : Buffer.alloc(0);
  if (complete.length > 0) {
    for (const line of complete.subarray(0, -1).toString('utf8').split('\n')) {
      const row = policy.decode(line);
      if (row !== null) rows.push(row);
    }
  }
  const rest = bytes.subarray(complete.length);
  if (rest.length === 0) return { rows, consumed: complete.length, partial: Buffer.alloc(0) };
  const tailRow = policy.decodeTrailing?.(rest.toString('utf8')) ?? null;
  if (tailRow !== null) { rows.push(tailRow); return { rows, consumed: bytes.length, partial: Buffer.alloc(0) }; }
  return { rows, consumed: complete.length, partial: Buffer.from(rest) };
}

/** A cursor belongs to one path and decode policy. Rewrites should use rename or truncation. */
export function readJsonlTail<T>(file: string, previous: JsonlTailState<T> | null | undefined, policy: JsonlTailPolicy<T>): JsonlTailRead<T> {
  let bytesRead = 0;
  const read = (fd: number, start: number, length: number) => {
    const bytes = readRange(fd, start, length);
    bytesRead += bytes.length;
    return bytes;
  };
  const fingerprintBefore = (fd: number, offset: number) => {
    const length = Math.min(TAIL_FINGERPRINT_BYTES, offset);
    return read(fd, offset - length, length);
  };
  const headBytes = (fd: number, size: number) => read(fd, 0, Math.min(TAIL_FINGERPRINT_BYTES, size));
  let fd: number;
  try { fd = openSync(file, 'r'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !policy.ignoreOpenError?.(error)) throw error;
    return { kind: 'missing', state: null, rows: [], added: 0, bytesRead };
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    const ensureStable = (head: Buffer, last: Buffer) => {
      const end = fstatSync(fd, { bigint: true });
      const current = statSync(file, { bigint: true, throwIfNoEntry: false });
      if (!current || end.dev !== stat.dev || end.ino !== stat.ino || end.size !== stat.size || end.ctimeNs !== stat.ctimeNs
        || current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size || current.ctimeNs !== stat.ctimeNs) {
        // Not counted in bytesRead: these bytes are read again only to compare them.
        if (policy.acceptGrowth && current && end.dev === stat.dev && end.ino === stat.ino && current.dev === stat.dev && current.ino === stat.ino
          && end.size > stat.size && current.size >= end.size
          && readRange(fd, 0, head.length).equals(head) && readRange(fd, Number(stat.size) - last.length, last.length).equals(last)) return;
        throw new Error(`JSONL file changed during read: ${file}`);
      }
    };
    const size = Number(stat.size);
    // `size` must cover the pending partial line too: a file that shrank into it was truncated or rewritten.
    if (previous
      && previous.dev === Number(stat.dev) && previous.ino === Number(stat.ino) && size >= previous.offset + previous.partial.length
      && (size !== previous.offset + previous.partial.length || previous.changedAtNs === stat.ctimeNs)
      && fingerprintBefore(fd, previous.offset + previous.partial.length).equals(previous.fingerprint)
      && headBytes(fd, Math.min(size, previous.head.length)).equals(previous.head)) {
      const prior = previous;
      if (size === prior.offset + prior.partial.length) {
        ensureStable(prior.head, prior.fingerprint);
        return { kind: 'same', state: prior, rows: prior.rows, added: 0, bytesRead };
      }
      const appended = read(fd, prior.offset + prior.partial.length, size - prior.offset - prior.partial.length);
      const parsed = parseChunk(prior.partial.length > 0 ? Buffer.concat([prior.partial, appended]) : appended, policy);
      const offset = prior.offset + parsed.consumed;
      const rows = parsed.rows.length > 0 ? [...prior.rows, ...parsed.rows] : prior.rows;
      // Build the new fingerprints from bytes already read. Rereading the end here
      // would also read unchanged bytes when the appended chunk is short.
      const head = prior.head.length < TAIL_FINGERPRINT_BYTES
        ? Buffer.concat([prior.head, appended.subarray(0, TAIL_FINGERPRINT_BYTES - prior.head.length)])
        : prior.head;
      const fingerprint = appended.length >= TAIL_FINGERPRINT_BYTES
        ? Buffer.from(appended.subarray(-TAIL_FINGERPRINT_BYTES))
        : Buffer.from(Buffer.concat([prior.fingerprint, appended]).subarray(-TAIL_FINGERPRINT_BYTES));
      const state: JsonlTailState<T> = { dev: Number(stat.dev), ino: Number(stat.ino), changedAtNs: stat.ctimeNs, offset, fingerprint, head, partial: parsed.partial, rows };
      ensureStable(head, fingerprint);
      return { kind: parsed.rows.length > 0 ? 'append' : 'same', state, rows, added: parsed.rows.length, bytesRead };
    }
    const contents = read(fd, 0, size);
    const parsed = parseChunk(contents, policy);
    // Copy the small fingerprints so the cursor does not retain the whole store buffer.
    const state: JsonlTailState<T> = { dev: Number(stat.dev), ino: Number(stat.ino), changedAtNs: stat.ctimeNs, offset: parsed.consumed, fingerprint: Buffer.from(contents.subarray(-TAIL_FINGERPRINT_BYTES)), head: Buffer.from(contents.subarray(0, TAIL_FINGERPRINT_BYTES)), partial: parsed.partial, rows: parsed.rows };
    ensureStable(state.head, state.fingerprint);
    return { kind: 'full', state, rows: parsed.rows, added: parsed.rows.length, bytesRead };
  } finally {
    closeSync(fd);
  }
}

export interface TailCursor<T> {
  state: JsonlTailState<T> | null;
  changed?: number;
}

/** Cached incremental reader keyed by file path; resets on same-size in-place edits via ctimeMs. The ledgers read here only grow. */
export function readJsonlTailCached<T>(
  cache: Map<string, TailCursor<T>>,
  file: string,
  policy: JsonlTailPolicy<T>,
): JsonlTailRead<T> {
  const entry = cache.get(file);
  const st = statSync(file, { throwIfNoEntry: false });
  const priorBytes = entry?.state ? entry.state.offset + entry.state.partial.length : -1;
  const reset = !!(st && entry?.state && st.size === priorBytes && entry.changed !== st.ctimeMs);
  let tail: JsonlTailRead<T>;
  try {
    tail = readJsonlTail(file, reset ? null : entry?.state, { acceptGrowth: true, ...policy });
  } catch (err) {
    cache.delete(file);
    throw err;
  }
  if (tail.state) {
    cache.set(file, { state: tail.state, changed: st?.ctimeMs });
  } else {
    cache.delete(file);
  }
  return tail;
}
