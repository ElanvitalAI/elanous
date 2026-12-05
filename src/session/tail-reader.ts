// ELN-TUI-TYPING-LATENCY (대표 12-05 13:56 «els 안 eln OP 에서 타이핑이 너무 늦다») — incremental session store read.
//
// S: during a turn the TUI reloaded the whole session store (8.4 MB · 4.4k rows on the OP seat) on every message block
//    (~170 ms): JSON.parse of every line, fresh row objects, every downstream row cache missed. The live OP TUI read
//    35–50 MB/s and keys waited behind it (evidence seat-state/UX/evidence/ELN-OP-TYPING-LATENCY-1205.md).
// C: the store is append-only between rewrites, and every rewrite is tmp + rename (a new inode) or a truncation.
// Q: how does a reload cost only the rows that are new?
// A: keep the byte offset of the last read. Same file, grown, and the bytes just before the old offset unchanged →
//    read and parse only the appended bytes (rows already read keep their object identity). A new inode, a shorter
//    file or changed bytes at the head or just before the offset (an in-place rewrite) → one full read.
//    Writer contract (src/session/index.ts): the store is only appended (appendFileSync), rewritten through tmp +
//    rename (rewriteSessionMessages) or reset to empty (writeFileSync(file, '')) — never edited in place. The two
//    fingerprints are a cheap guard against a writer outside that contract, not a byte-for-byte proof.
//
// 세 얼굴: 관측 = the returned `kind` (full · append · same · missing) · 판단 근거 = inode/dev ⊕ size ⊕ the fingerprint
//          bytes before the offset, never mtime · 수복과 인계 = any doubt is a full read (the old behaviour).
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { SerializedMessage } from './index.js';

/** Bytes before the read offset that must still match for an append read (an in-place rewrite changes them). */
export const TAIL_FINGERPRINT_BYTES = 64;
const NEWLINE = 0x0a;

export interface SessionTailState {
  readonly dev: number;
  readonly ino: number;
  /** Bytes of the file consumed so far (complete lines ⊕ a trailing line that already parsed). */
  readonly offset: number;
  /** The last ≤ TAIL_FINGERPRINT_BYTES bytes before `offset`. */
  readonly fingerprint: Buffer;
  /** The first ≤ TAIL_FINGERPRINT_BYTES bytes of the file (a rewrite that changes the head is a full read). */
  readonly head: Buffer;
  /** An incomplete trailing line (no newline yet, not valid JSON yet), kept as bytes so a split UTF-8 char survives. */
  readonly partial: Buffer;
  /** Parsed rows. Shared between reads — callers must not mutate this array. */
  readonly rows: readonly SerializedMessage[];
}

export type SessionTailKind = 'full' | 'append' | 'same' | 'missing';

export interface SessionTailRead {
  readonly kind: SessionTailKind;
  readonly state: SessionTailState | null;
  readonly rows: readonly SerializedMessage[];
  /** Rows added by this read (all rows on a full read). */
  readonly added: number;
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

function parseRow(text: string): SerializedMessage | null {
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed as SerializedMessage : null;
  } catch {
    return null;
  }
}

/** Parse `bytes` into rows. Complete lines always count (a malformed one is skipped, as `loadSession` does); a trailing
 *  segment without a newline counts only when it parses, otherwise it stays pending for the next read. */
function parseChunk(bytes: Buffer): { rows: SerializedMessage[]; consumed: number; partial: Buffer } {
  const rows: SerializedMessage[] = [];
  const lastNewline = bytes.lastIndexOf(NEWLINE);
  const complete = lastNewline >= 0 ? bytes.subarray(0, lastNewline + 1) : Buffer.alloc(0);
  if (complete.length > 0) {
    for (const line of complete.toString('utf8').split('\n')) {
      const row = parseRow(line);
      if (row) rows.push(row);
    }
  }
  const rest = bytes.subarray(complete.length);
  if (rest.length === 0) return { rows, consumed: complete.length, partial: Buffer.alloc(0) };
  const tailRow = parseRow(rest.toString('utf8'));
  if (tailRow) { rows.push(tailRow); return { rows, consumed: bytes.length, partial: Buffer.alloc(0) }; }
  return { rows, consumed: complete.length, partial: Buffer.from(rest) };
}

function fingerprintBefore(fd: number, offset: number): Buffer {
  const length = Math.min(TAIL_FINGERPRINT_BYTES, offset);
  return length > 0 ? readRange(fd, offset - length, length) : Buffer.alloc(0);
}

function headBytes(fd: number, size: number): Buffer {
  const length = Math.min(TAIL_FINGERPRINT_BYTES, size);
  return length > 0 ? readRange(fd, 0, length) : Buffer.alloc(0);
}

/** Read the session store at `file`, reusing `previous` when the file only grew. Never throws on a missing file. */
export function readSessionTail(file: string, previous?: SessionTailState | null): SessionTailRead {
  let fd: number;
  try { fd = openSync(file, 'r'); }
  catch { return { kind: 'missing', state: null, rows: [], added: 0 }; }
  try {
    const stat = fstatSync(fd);
    const size = stat.size;
    // `size` must cover the pending partial line too: a file that shrank into it was truncated or rewritten.
    const sameFile = previous !== null && previous !== undefined
      && previous.dev === stat.dev && previous.ino === stat.ino && size >= previous.offset + previous.partial.length
      && fingerprintBefore(fd, previous.offset).equals(previous.fingerprint)
      && headBytes(fd, Math.min(size, previous.head.length)).equals(previous.head);
    if (sameFile) {
      const prior = previous!;
      if (size === prior.offset + prior.partial.length) {
        return { kind: 'same', state: prior, rows: prior.rows, added: 0 };
      }
      const appended = readRange(fd, prior.offset + prior.partial.length, size - prior.offset - prior.partial.length);
      const parsed = parseChunk(prior.partial.length > 0 ? Buffer.concat([prior.partial, appended]) : appended);
      const offset = prior.offset + parsed.consumed;
      const rows = parsed.rows.length > 0 ? [...prior.rows, ...parsed.rows] : prior.rows;
      const head = prior.head.length < TAIL_FINGERPRINT_BYTES ? headBytes(fd, size) : prior.head;
      const state: SessionTailState = { dev: stat.dev, ino: stat.ino, offset, fingerprint: fingerprintBefore(fd, offset), head, partial: parsed.partial, rows };
      return { kind: parsed.rows.length > 0 ? 'append' : 'same', state, rows, added: parsed.rows.length };
    }
    const parsed = parseChunk(readRange(fd, 0, size));
    const state: SessionTailState = { dev: stat.dev, ino: stat.ino, offset: parsed.consumed, fingerprint: fingerprintBefore(fd, parsed.consumed), head: headBytes(fd, size), partial: parsed.partial, rows: parsed.rows };
    return { kind: 'full', state, rows: parsed.rows, added: parsed.rows.length };
  } finally {
    closeSync(fd);
  }
}
