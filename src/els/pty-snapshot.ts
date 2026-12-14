// ELS-PTY-SNAPSHOT (0.4.2 P0 · 내부 문서 `DESKTOP-APP` §4.3 & §8).
// Per-pane bounded raw PTY byte log on disk (0700 dir · 0600 files), crash-consistent monotonic byte offsets
// (prefix-hash append recovery + 2-phase write-ahead pending commit on cap-trim + raw rollback on meta failure),
// explicit live & cold discontinuity notification (restart/write-error/legacy-holder), snapshot + ordered
// post-snapshot byte streaming, and multi-listener PTY output fan-out.
// ELS-PTY-BYTES-AMORTIZED (12-14 · HQ load 45–56 · side serve = 68% of all disk writes, 16 MB/s): the window a client sees
// is the last maxBytes, but `.raw` on disk grows append-only up to 2×maxBytes and is compacted back to maxBytes (the same
// 2-phase write-ahead trim) once per ~maxBytes of output — before, a pane at the cap rewrote its whole 512 KB `.raw`
// (+ three full sha256) for EVERY output chunk, so one spinner TUI (~6.5 KB/s) cost ~10 MB/s of rewrites.
// The meta sha256 is a running hash (O(chunk) per append) and the per-call dir/file chmods happen once.
import { createHash, type Hash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import type { ElsPty } from './core.js';

const SAFE_PANE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// 출처: 내부 문서 `DESKTOP-APP`
const defaultMaxBytesPerPane = 512 * 1024;

export interface PtyByteChunk {
  readonly paneId: string;
  readonly offset: number;
  readonly endOffset: number;
  readonly chunk: Buffer;
}

export interface PtyByteDiscontinuity {
  readonly paneId: string;
  readonly atOffset: number;
  readonly reason: string;
}

export interface PtyByteSnapshot {
  readonly paneId: string;
  readonly baseOffset: number;
  readonly fromOffset: number;
  readonly toOffset: number;
  readonly truncated: boolean;
  readonly bytes: Buffer;
  readonly diskBytes: number;
  readonly maxBytes: number;
}

interface PendingTrimMeta {
  readonly baseOffset: number;
  readonly endOffset: number;
  readonly rawBytes: number;
  readonly rawSha256: string;
}

interface PaneByteMeta {
  readonly paneId: string;
  readonly baseOffset: number;
  readonly endOffset: number;
  readonly rawBytes?: number;
  readonly rawSha256?: string;
  readonly pending?: PendingTrimMeta;
  readonly discontinuityAt?: number;
  readonly maxBytes: number;
  readonly updatedAt: number;
}

interface PaneRecord {
  /** Offset of `buffer[0]` — the first byte of `.raw` on disk (the client window may start later: the last maxBytes). */
  baseOffset: number;
  endOffset: number;
  /** Mirror of `.raw` on disk (≤ 2×maxBytes between compactions). */
  buffer: Buffer;
  discontinuityAt?: number;
  /** True when a failed append could not roll back disk `.raw` (or `.raw` on disk is not `buffer`, e.g. a discarded
   *  corrupt file); next append rewrites `.raw` atomically to re-sync. */
  rawDirty?: boolean;
  /** Running sha256 over `buffer` — the meta checksum without rehashing the whole window per append. */
  hash?: Hash;
}

export interface PtyByteStore {
  readonly dir: string;
  readonly maxBytes: number;
  append(paneId: string, data: string | Buffer): PtyByteChunk;
  snapshot(paneId: string, afterOffset?: number): PtyByteSnapshot;
  /** Record an unrecoverable stream gap at the current endOffset and notify live subscribers immediately. */
  markDiscontinuity(paneId: string, reason?: string): void;
  subscribe(paneId: string, listener: (ev: PtyByteChunk) => void): { dispose(): void };
  subscribeDiscontinuity(paneId: string, listener: (ev: PtyByteDiscontinuity) => void): { dispose(): void };
  remove(paneId: string): void;
  wrapPty(paneId: string, pty: ElsPty): ElsPty;
  rawPath(paneId: string): string;
  metaPath(paneId: string): string;
}

export function ptyBytesDir(stateRoot: string): string {
  return join(stateRoot, 'els', 'pty-bytes');
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function assertSafePaneId(paneId: string): string {
  if (!SAFE_PANE_ID.test(paneId) || paneId.includes('..')) {
    throw new Error(`els pty-snapshot: unsafe pane id ${JSON.stringify(paneId)}`);
  }
  return paneId;
}

// Dirs already made 0700 by this process: a chmod per write is one more filesystem event per PTY chunk (fseventsd).
const ensuredDirs = new Set<string>();
function ensurePrivateDir(dir: string): void {
  if (ensuredDirs.has(dir) && existsSync(dir)) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best-effort on platforms without POSIX chmod */ }
  ensuredDirs.add(dir);
}

let tempSeq = 0;
function writeFilePrivateAtomic(path: string, data: string | Buffer): void {
  ensurePrivateDir(dirname(path));
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tempSeq}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* best-effort */ }
    renameSync(tmp, path); // rename keeps the 0600 the temp file already has
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw err;
  }
}

function appendFilePrivate(path: string, data: Buffer): void {
  ensurePrivateDir(dirname(path));
  const created = !existsSync(path);
  appendFileSync(path, data, { mode: 0o600 });
  if (created) try { chmodSync(path, 0o600); } catch { /* best-effort */ }
}

function isValidPendingTrim(p: unknown): p is PendingTrimMeta {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  const v = p as Partial<PendingTrimMeta>;
  return typeof v.baseOffset === 'number' && Number.isSafeInteger(v.baseOffset) && v.baseOffset >= 0
    && typeof v.endOffset === 'number' && Number.isSafeInteger(v.endOffset) && v.endOffset >= v.baseOffset
    && typeof v.rawBytes === 'number' && Number.isSafeInteger(v.rawBytes) && v.rawBytes >= 0
    && typeof v.rawSha256 === 'string' && v.rawSha256.length === 64;
}

export function createPtyByteStore(opts: {
  readonly dir: string;
  // 출처: 내부 문서 `DESKTOP-APP`
  readonly maxBytes?: number;
}): PtyByteStore {
  const dir = opts.dir;
  // 출처: 내부 문서 `DESKTOP-APP`
  const maxBytes = opts.maxBytes !== undefined && Number.isFinite(opts.maxBytes) && opts.maxBytes >= 1
    ? Math.floor(opts.maxBytes)
    : defaultMaxBytesPerPane;
  // ELS-PTY-BYTES-AMORTIZED: `.raw` may hold up to this many bytes before one compaction back to maxBytes.
  const rawDiskCap = maxBytes * 2;

  const records = new Map<string, PaneRecord>();
  const listeners = new Map<string, Set<(ev: PtyByteChunk) => void>>();
  const discontListeners = new Map<string, Set<(ev: PtyByteDiscontinuity) => void>>();

  const rawPath = (paneId: string): string => join(dir, `${assertSafePaneId(paneId)}.raw`);
  const metaPath = (paneId: string): string => join(dir, `${assertSafePaneId(paneId)}.meta.json`);

  const emitDiscontinuity = (paneId: string, atOffset: number, reason: string): void => {
    const subs = discontListeners.get(paneId);
    if (!subs) return;
    const ev: PtyByteDiscontinuity = { paneId, atOffset, reason };
    for (const fn of [...subs]) {
      try { fn(ev); } catch { /* subscriber errors never break discontinuity handling */ }
    }
  };

  const persistMeta = (
    paneId: string,
    rec: Pick<PaneRecord, 'baseOffset' | 'endOffset' | 'buffer' | 'discontinuityAt'>,
    pending?: PendingTrimMeta,
    /** Precomputed sha256 of `rec.buffer` · `null` = `.raw` on disk is NOT `rec.buffer` (rawDirty): write no committed
     *  checksum, so a cold reload can never vouch for the unverified bytes on disk by a prefix match (an empty buffer's
     *  sha256('') matches every prefix) — it falls to the length rule and fails closed. */
    rawSha256?: string | null,
  ): void => {
    const meta: PaneByteMeta = {
      paneId,
      baseOffset: rec.baseOffset,
      endOffset: rec.endOffset,
      ...(rawSha256 === null ? {} : { rawBytes: rec.buffer.length, rawSha256: rawSha256 ?? sha256Hex(rec.buffer) }),
      ...(pending ? { pending } : {}),
      ...(rec.discontinuityAt !== undefined ? { discontinuityAt: rec.discontinuityAt } : {}),
      maxBytes,
      updatedAt: Date.now(),
    };
    writeFilePrivateAtomic(metaPath(paneId), `${JSON.stringify(meta)}\n`);
  };

  const loadRecord = (paneId: string): PaneRecord => {
    const safeId = assertSafePaneId(paneId);
    const cached = records.get(safeId);
    if (cached) return cached;
    const rp = rawPath(safeId);
    const mp = metaPath(safeId);
    let rawOnDisk: Buffer = Buffer.alloc(0);
    if (existsSync(rp)) rawOnDisk = readFileSync(rp);

    let buffer: Buffer = rawOnDisk.length > rawDiskCap
      ? Buffer.from(rawOnDisk.subarray(rawOnDisk.length - rawDiskCap))
      : Buffer.from(rawOnDisk);
    let baseOffset = rawOnDisk.length - buffer.length;
    let endOffset = rawOnDisk.length;
    let discontinuityAt: number | undefined;

    if (existsSync(mp)) {
      try {
        const meta = JSON.parse(readFileSync(mp, 'utf8')) as Partial<PaneByteMeta>;
        if (
          meta.paneId === safeId
          && typeof meta.baseOffset === 'number'
          && typeof meta.endOffset === 'number'
          && Number.isSafeInteger(meta.baseOffset)
          && Number.isSafeInteger(meta.endOffset)
          && meta.baseOffset >= 0
          && meta.endOffset >= meta.baseOffset
        ) {
          const metaDiscont = typeof meta.discontinuityAt === 'number' && Number.isSafeInteger(meta.discontinuityAt) && meta.discontinuityAt >= 0
            ? meta.discontinuityAt
            : undefined;
          const diskHash = sha256Hex(rawOnDisk);
          const hasChecksum = typeof meta.rawBytes === 'number'
            && Number.isSafeInteger(meta.rawBytes)
            && meta.rawBytes >= 0
            && typeof meta.rawSha256 === 'string'
            && meta.rawSha256.length === 64;

          if (isValidPendingTrim(meta.pending) && rawOnDisk.length === meta.pending.rawBytes && diskHash === meta.pending.rawSha256) {
            // Crash occurred after cap-trim .raw replacement and before final meta commit: pending write-ahead record
            // gives the exact monotonic baseOffset and endOffset for the replaced window with zero re-assignment.
            endOffset = meta.pending.endOffset;
            buffer = rawOnDisk.length > rawDiskCap
              ? Buffer.from(rawOnDisk.subarray(rawOnDisk.length - rawDiskCap))
              : Buffer.from(rawOnDisk);
            baseOffset = Math.max(meta.pending.baseOffset, endOffset - buffer.length);
            discontinuityAt = metaDiscont;
          } else if (
            isValidPendingTrim(meta.pending)
            && rawOnDisk.length > meta.pending.rawBytes
            && sha256Hex(Buffer.from(rawOnDisk.subarray(0, meta.pending.rawBytes))) === meta.pending.rawSha256
          ) {
            // Crash occurred after cap-trim .raw replacement (step 3 meta failed) AND a subsequent raw append landed
            // before meta was finalized: prefix hash against pending proves exact trailing delta.
            const delta = rawOnDisk.length - meta.pending.rawBytes;
            endOffset = meta.pending.endOffset + delta;
            buffer = rawOnDisk.length > rawDiskCap
              ? Buffer.from(rawOnDisk.subarray(rawOnDisk.length - rawDiskCap))
              : Buffer.from(rawOnDisk);
            baseOffset = Math.max(meta.pending.baseOffset, endOffset - buffer.length);
            discontinuityAt = metaDiscont;
          } else if (hasChecksum) {
            const committedLen = meta.rawBytes!;
            if (rawOnDisk.length === committedLen && diskHash === meta.rawSha256) {
              // Exact committed state on disk (including crash before step 2 of a pending cap-trim).
              endOffset = meta.endOffset;
              buffer = rawOnDisk.length > rawDiskCap
                ? Buffer.from(rawOnDisk.subarray(rawOnDisk.length - rawDiskCap))
                : Buffer.from(rawOnDisk);
              baseOffset = Math.max(meta.baseOffset, endOffset - buffer.length);
              discontinuityAt = metaDiscont;
            } else if (
              rawOnDisk.length > committedLen
              && sha256Hex(Buffer.from(rawOnDisk.subarray(0, committedLen))) === meta.rawSha256
            ) {
              // Crash happened after raw append and before meta update: prefix hash proves trailing delta is exact.
              const delta = rawOnDisk.length - committedLen;
              endOffset = meta.endOffset + delta;
              buffer = rawOnDisk.length > rawDiskCap
                ? Buffer.from(rawOnDisk.subarray(rawOnDisk.length - rawDiskCap))
                : Buffer.from(rawOnDisk);
              baseOffset = endOffset - buffer.length;
              discontinuityAt = metaDiscont;
            } else {
              // Unreconcilable mismatch (external tamper/corruption): do NOT fabricate offsets for unverifiable bytes.
              // Discard unverifiable bytes, preserve monotonic endOffset, and mark explicit discontinuity.
              buffer = Buffer.alloc(0);
              baseOffset = meta.endOffset;
              endOffset = meta.endOffset;
              discontinuityAt = meta.endOffset;
            }
          } else {
            // Legacy meta without checksum: reconcile only on exact length match; otherwise fail-closed discontinuity.
            const expectedLen = meta.endOffset - meta.baseOffset;
            if (rawOnDisk.length === expectedLen) {
              endOffset = meta.endOffset;
              buffer = rawOnDisk.length > rawDiskCap
                ? Buffer.from(rawOnDisk.subarray(rawOnDisk.length - rawDiskCap))
                : Buffer.from(rawOnDisk);
              baseOffset = endOffset - buffer.length;
              discontinuityAt = metaDiscont;
            } else {
              buffer = Buffer.alloc(0);
              baseOffset = meta.endOffset;
              endOffset = meta.endOffset;
              discontinuityAt = meta.endOffset;
            }
          }
        }
      } catch {
        // Corrupt meta: discard unverifiable window and flag explicit discontinuity.
        buffer = Buffer.alloc(0);
        baseOffset = 0;
        endOffset = 0;
        discontinuityAt = 0;
      }
    }

    const rec: PaneRecord = {
      baseOffset, endOffset, buffer,
      hash: createHash('sha256').update(buffer),
      ...(discontinuityAt !== undefined ? { discontinuityAt } : {}),
      // `.raw` holds bytes the record does not (an over-cap tail was cut · a corrupt file was discarded): the next append
      // must rewrite `.raw` instead of appending after bytes the meta checksum cannot cover.
      ...(rawOnDisk.length !== buffer.length ? { rawDirty: true } : {}),
    };
    records.set(safeId, rec);
    return rec;
  };

  /** sha256 of `rec.buffer` from the running hash (falls back to a full hash). */
  const bufferSha = (rec: PaneRecord): string => (rec.hash ? rec.hash.copy().digest('hex') : sha256Hex(rec.buffer));
  /** The committed checksum a meta write may carry: none while `.raw` on disk is not `rec.buffer` (see persistMeta). */
  const committedSha = (rec: PaneRecord): string | null => (rec.rawDirty === true ? null : bufferSha(rec));

  const markDiscontinuity = (paneId: string, reason = 'discontinuity'): void => {
    const safeId = assertSafePaneId(paneId);
    const rec = loadRecord(safeId);
    rec.discontinuityAt = Math.max(rec.discontinuityAt ?? 0, rec.endOffset);
    debug.log('els.pty-bytes', 'discontinuity', { paneId: safeId, atOffset: rec.discontinuityAt, reason }, { level: 'warn' });
    try {
      persistMeta(safeId, rec, undefined, committedSha(rec));
    } catch (err) {
      debug.log('els.pty-bytes', 'discontinuity-meta-failed', { paneId: safeId, error: String((err as Error)?.message ?? err) }, { level: 'warn' });
    }
    emitDiscontinuity(safeId, rec.discontinuityAt, reason);
  };

  const append = (paneId: string, data: string | Buffer): PtyByteChunk => {
    const safeId = assertSafePaneId(paneId);
    const chunk = Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data, 'utf8');
    const rec = loadRecord(safeId);
    const offset = rec.endOffset;
    const nextEndOffset = offset + chunk.length;
    const rp = rawPath(safeId);

    if (chunk.length === 0) {
      if (!existsSync(rp)) {
        writeFilePrivateAtomic(rp, Buffer.alloc(0));
        persistMeta(safeId, rec);
      }
      return { paneId: safeId, offset, endOffset: nextEndOffset, chunk };
    }

    // Compute the next state locally first; mutate in-memory state ONLY after disk writes succeed.
    // ELS-PTY-BYTES-AMORTIZED: below 2×maxBytes the chunk is appended; past it `.raw` is compacted ONCE to the last
    // maxBytes (2-phase below) — so a pane at the cap pays one maxBytes rewrite per ~maxBytes of output, not per chunk.
    const prevRawLen = rec.buffer.length;
    const combinedLen = prevRawLen + chunk.length;
    const isTrim = combinedLen > rawDiskCap;
    const nextBuffer = !isTrim
      ? Buffer.concat([rec.buffer, chunk], combinedLen)
      : chunk.length >= maxBytes
        ? Buffer.from(chunk.subarray(chunk.length - maxBytes))
        : Buffer.concat([rec.buffer.subarray(combinedLen - maxBytes), chunk], maxBytes);
    const nextBaseOffset = !isTrim ? rec.baseOffset : nextEndOffset - nextBuffer.length;

    const needsAtomicRewrite = isTrim || rec.rawDirty === true;
    let rawAppended = false;
    let rawReplaced = false;
    let nextHash: Hash | undefined;
    try {
      if (!needsAtomicRewrite) {
        appendFilePrivate(rp, chunk);
        rawAppended = true;
        nextHash = rec.hash ? rec.hash.copy().update(chunk) : createHash('sha256').update(nextBuffer);
        persistMeta(safeId, {
          baseOffset: nextBaseOffset,
          endOffset: nextEndOffset,
          buffer: nextBuffer,
          ...(rec.discontinuityAt !== undefined ? { discontinuityAt: rec.discontinuityAt } : {}),
        }, undefined, nextHash.copy().digest('hex'));
      } else {
        // 2-phase write-ahead commit for cap-trim or dirty-raw recovery:
        // 1. Write `pending` target offsets + sha256 into meta.json atomically.
        // 2. Atomically replace .raw with nextBuffer.
        // 3. Finalize meta.json promoting pending to committed.
        nextHash = createHash('sha256').update(nextBuffer);
        const nextSha = nextHash.copy().digest('hex');
        const pending: PendingTrimMeta = {
          baseOffset: nextBaseOffset,
          endOffset: nextEndOffset,
          rawBytes: nextBuffer.length,
          rawSha256: nextSha,
        };
        persistMeta(safeId, rec, pending, committedSha(rec));
        writeFilePrivateAtomic(rp, nextBuffer);
        rawReplaced = true;
        persistMeta(safeId, {
          baseOffset: nextBaseOffset,
          endOffset: nextEndOffset,
          buffer: nextBuffer,
          ...(rec.discontinuityAt !== undefined ? { discontinuityAt: rec.discontinuityAt } : {}),
        }, undefined, nextSha);
      }
    } catch (err) {
      if (rawReplaced) {
        // Step 2 (.raw replacement) already committed on disk and matches the write-ahead `pending` meta.
        // Sync in-memory record to the committed .raw window so continued appends and crash recovery agree.
        rec.buffer = nextBuffer;
        rec.baseOffset = nextBaseOffset;
        rec.endOffset = nextEndOffset;
        rec.rawDirty = false;
        rec.hash = nextHash;
      } else if (rawAppended) {
        // Roll back uncommitted raw append so disk .raw and in-memory rec stay consistent.
        // If rollback itself fails, mark rawDirty so the next append rewrites .raw atomically.
        try {
          truncateSync(rp, prevRawLen);
          rec.rawDirty = false;
        } catch {
          rec.rawDirty = true;
        }
      }
      rec.discontinuityAt = Math.max(rec.discontinuityAt ?? 0, rec.endOffset);
      debug.log('els.pty-bytes', 'append-failed', { paneId: safeId, offset, bytes: chunk.length, error: String((err as Error)?.message ?? err) }, { level: 'warn' });
      emitDiscontinuity(safeId, rec.discontinuityAt, 'append-failed');
      throw err;
    }

    rec.buffer = nextBuffer;
    rec.baseOffset = nextBaseOffset;
    rec.endOffset = nextEndOffset;
    rec.rawDirty = false;
    rec.hash = nextHash;

    const ev: PtyByteChunk = { paneId: safeId, offset, endOffset: nextEndOffset, chunk };
    const subs = listeners.get(safeId);
    if (subs) {
      for (const fn of [...subs]) {
        try { fn(ev); } catch { /* subscriber errors never break byte logging */ }
      }
    }
    return ev;
  };

  const snapshot = (paneId: string, afterOffset?: number): PtyByteSnapshot => {
    const safeId = assertSafePaneId(paneId);
    const rec = loadRecord(safeId);
    const { endOffset, discontinuityAt } = rec;
    // The retained window is the last maxBytes — `.raw` may hold up to 2×maxBytes between compactions.
    const buffer = rec.buffer.length > maxBytes ? rec.buffer.subarray(rec.buffer.length - maxBytes) : rec.buffer;
    const baseOffset = endOffset - buffer.length;
    if (afterOffset === undefined) {
      return {
        paneId: safeId,
        baseOffset,
        fromOffset: baseOffset,
        toOffset: endOffset,
        // Surface prior discontinuity even to freshly attaching clients (history is not guaranteed complete).
        truncated: baseOffset > 0 || discontinuityAt !== undefined,
        bytes: Buffer.from(buffer),
        diskBytes: buffer.length,
        maxBytes,
      };
    }
    const want = Number.isSafeInteger(afterOffset) && afterOffset >= 0 ? afterOffset : 0;
    // Explicit discontinuity (restart / write failure / legacy non-raw holder): force clean resync.
    if (discontinuityAt !== undefined && want <= discontinuityAt) {
      return {
        paneId: safeId,
        baseOffset,
        fromOffset: baseOffset,
        toOffset: endOffset,
        truncated: true,
        bytes: Buffer.from(buffer),
        diskBytes: buffer.length,
        maxBytes,
      };
    }
    if (want >= endOffset) {
      return {
        paneId: safeId,
        baseOffset,
        fromOffset: endOffset,
        toOffset: endOffset,
        truncated: false,
        bytes: Buffer.alloc(0),
        diskBytes: buffer.length,
        maxBytes,
      };
    }
    if (want >= baseOffset) {
      const startIdx = want - baseOffset;
      return {
        paneId: safeId,
        baseOffset,
        fromOffset: want,
        toOffset: endOffset,
        truncated: false,
        bytes: Buffer.from(buffer.subarray(startIdx)),
        diskBytes: buffer.length,
        maxBytes,
      };
    }
    // Caller offset fell behind the disk cap: return the full retained window with truncated=true for clean resync.
    return {
      paneId: safeId,
      baseOffset,
      fromOffset: baseOffset,
      toOffset: endOffset,
      truncated: true,
      bytes: Buffer.from(buffer),
      diskBytes: buffer.length,
      maxBytes,
    };
  };

  const subscribe = (paneId: string, listener: (ev: PtyByteChunk) => void): { dispose(): void } => {
    const safeId = assertSafePaneId(paneId);
    const set = listeners.get(safeId) ?? new Set<(ev: PtyByteChunk) => void>();
    set.add(listener);
    listeners.set(safeId, set);
    return {
      dispose: () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(safeId);
      },
    };
  };

  const subscribeDiscontinuity = (paneId: string, listener: (ev: PtyByteDiscontinuity) => void): { dispose(): void } => {
    const safeId = assertSafePaneId(paneId);
    const set = discontListeners.get(safeId) ?? new Set<(ev: PtyByteDiscontinuity) => void>();
    set.add(listener);
    discontListeners.set(safeId, set);
    return {
      dispose: () => {
        set.delete(listener);
        if (set.size === 0) discontListeners.delete(safeId);
      },
    };
  };

  const remove = (paneId: string): void => {
    const safeId = assertSafePaneId(paneId);
    records.delete(safeId);
    listeners.delete(safeId);
    discontListeners.delete(safeId);
    rmSync(rawPath(safeId), { force: true });
    rmSync(metaPath(safeId), { force: true });
  };

  const wrapPty = (paneId: string, pty: ElsPty): ElsPty => {
    const hasRaw = typeof pty.onRawOutput === 'function';
    const hasStr = typeof pty.onOutput === 'function';
    const hasGap = typeof pty.onRawGap === 'function';
    if (!hasRaw && !hasStr && !hasGap) return pty;
    const safeId = assertSafePaneId(paneId);
    const downstreams = new Set<(data: string) => void>();
    const rawDownstreams = new Set<(data: Buffer) => void>();
    const gapDownstreams = new Set<(reason: string) => void>();
    const rawUpstream = hasRaw
      ? pty.onRawOutput!((raw: Buffer) => {
        try { append(safeId, raw); } catch { /* append already rolled back, logged & emitted discontinuity */ }
        for (const cb of [...rawDownstreams]) {
          try { cb(raw); } catch { /* isolate listener failure */ }
        }
      })
      : undefined;
    const gapUpstream = hasGap
      ? pty.onRawGap!((reason: string) => {
        markDiscontinuity(safeId, reason);
        for (const cb of [...gapDownstreams]) {
          try { cb(reason); } catch { /* isolate listener failure */ }
        }
      })
      : undefined;
    const strUpstream = hasStr
      ? pty.onOutput!((data: string) => {
        if (!hasRaw) {
          try { append(safeId, data); } catch { /* append already rolled back, logged & emitted discontinuity */ }
        }
        for (const cb of [...downstreams]) {
          try { cb(data); } catch { /* isolate listener failure */ }
        }
      })
      : undefined;
    const baseKill = pty.kill.bind(pty);
    const baseDetach = pty.detach?.bind(pty);
    const fanoutOnOutput = (cb: (data: string) => void) => {
      downstreams.add(cb);
      return { dispose: () => { downstreams.delete(cb); } };
    };
    const fanoutOnRawOutput = (cb: (data: Buffer) => void) => {
      rawDownstreams.add(cb);
      return { dispose: () => { rawDownstreams.delete(cb); } };
    };
    const fanoutOnRawGap = (cb: (reason: string) => void) => {
      gapDownstreams.add(cb);
      return { dispose: () => { gapDownstreams.delete(cb); } };
    };
    const cleanup = () => {
      try { rawUpstream?.dispose(); } catch { /* best-effort */ }
      try { gapUpstream?.dispose(); } catch { /* best-effort */ }
      try { strUpstream?.dispose(); } catch { /* best-effort */ }
      downstreams.clear();
      rawDownstreams.clear();
      gapDownstreams.clear();
    };
    return new Proxy(pty, {
      get(target, prop, receiver) {
        if (prop === 'onOutput' && hasStr) return fanoutOnOutput;
        if (prop === 'onRawOutput' && hasRaw) return fanoutOnRawOutput;
        if (prop === 'onRawGap' && hasGap) return fanoutOnRawGap;
        if (prop === 'kill') return () => { cleanup(); baseKill(); };
        if (prop === 'detach' && baseDetach) return () => { cleanup(); baseDetach(); };
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

  return { dir, maxBytes, append, snapshot, markDiscontinuity, subscribe, subscribeDiscontinuity, remove, wrapPty, rawPath, metaPath };
}
