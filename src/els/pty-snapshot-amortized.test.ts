// ELS-PTY-BYTES-AMORTIZED (12-14 · HQ load 45–56/18 cpu · side serve = 68 % of all user disk writes at 16 MB/s):
// a pane whose pty-bytes ring had reached maxBytes rewrote its whole `.raw` (+ 3 full sha256 + 2 atomic meta writes)
// for EVERY output chunk — one spinner TUI (~6.5 KB/s in ~300 B frames) cost ~10 MB/s of rewrites.
//   C1/E1  10k spinner-sized chunks → `.raw` atomic rewrites ≤ output/maxBytes + 1 · bytes written ≤ 3 × output
//   E2     crash with a stale meta after amortized growth · crash inside a compaction → exact offsets on cold reload
//   E3     a corrupt `.raw` discarded on load is rewritten (not appended after) by the next append
//   E3b    while `.raw` is unverified no meta write carries a committed checksum (review r1 must-fix: sha256('') of an
//          empty buffer matched every prefix and revived the corrupt bytes after a step-1 crash / a reattach discontinuity)
//   U1     a fake PTY through store.wrapPty emits frames past the cap → snapshot = stream tail · reload agrees · `.raw` ≤ 2×cap
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElsPty } from './core.js';
import { createPtyByteStore } from './pty-snapshot.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn(); });

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'els-pty-amortized-'));
  cleanups.push(() => {
    try { chmodSync(dir, 0o700); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return join(dir, 'pty-bytes');
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** A spinner frame like a TUI status line redraw: cursor home · braille spinner · elapsed · clear-to-eol (~300 B). */
function frame(i: number): Buffer {
  const spin = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[i % 10]!;
  const body = `\x1b[48;1H\x1b[2K${spin} Working on [retro] HAND-02 schedule (${Math.floor(i / 10)}s • esc to interrupt) ${'·'.repeat(40)}\x1b[0m`;
  return Buffer.from(body.padEnd(300, ' '), 'utf8');
}

describe('ELS-PTY-BYTES-AMORTIZED', () => {
  test('C1/E1: 10k spinner chunks past the cap — .raw is compacted once per ~maxBytes, not rewritten per chunk', () => {
    const dir = makeDir();
    const cap = 64 * 1024;
    const store = createPtyByteStore({ dir, maxBytes: cap });
    const pane = 'p_spinner';
    const chunks: Buffer[] = [];
    let output = 0;
    let rewrites = 0;
    let rawBytesWritten = 0;
    let ino = -1;
    let prevSize = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const c = frame(i);
      chunks.push(c);
      output += c.length;
      store.append(pane, c);
      const st = statSync(store.rawPath(pane));
      if (ino !== -1 && st.ino !== ino) {
        // an atomic rewrite (temp file + rename) gives `.raw` a new inode: the whole file was written again
        rewrites += 1;
        rawBytesWritten += st.size;
      } else {
        rawBytesWritten += st.size - prevSize; // an append wrote only the chunk
      }
      ino = st.ino;
      prevSize = st.size;
      expect(st.size).toBeLessThanOrEqual(cap * 2);
    }
    const stream = Buffer.concat(chunks);
    // before: one full rewrite per chunk past the cap (≈ 10k − 64 KB/300 B ≈ 9.8k rewrites · ≈ 640 MB written)
    expect(rewrites).toBeLessThanOrEqual(Math.floor(output / cap) + 1);
    expect(rewrites).toBeGreaterThan(0);
    expect(rawBytesWritten).toBeLessThanOrEqual(output * 3);

    // the client window is unchanged: exactly the last `cap` bytes with monotonic offsets
    const snap = store.snapshot(pane);
    expect([snap.baseOffset, snap.toOffset, snap.diskBytes, snap.maxBytes]).toEqual([stream.length - cap, stream.length, cap, cap]);
    expect(snap.bytes.equals(stream.subarray(stream.length - cap))).toBe(true);
    const mid = stream.length - 1000;
    const resume = store.snapshot(pane, mid);
    expect([resume.fromOffset, resume.truncated]).toEqual([mid, false]);
    expect(resume.bytes.equals(stream.subarray(mid))).toBe(true);
    // an offset behind the window still asks for a clean resync
    expect(store.snapshot(pane, stream.length - cap - 1).truncated).toBe(true);

    // a cold reload agrees on bytes and offsets
    const reloaded = createPtyByteStore({ dir, maxBytes: cap }).snapshot(pane);
    expect([reloaded.baseOffset, reloaded.toOffset]).toEqual([stream.length - cap, stream.length]);
    expect(reloaded.bytes.equals(snap.bytes)).toBe(true);
  }, 60_000); // 10k appends each with a meta write and a stat

  test('E2: crash after an amortized append with a stale meta, and crash inside a compaction, recover exact offsets', () => {
    // (a) `.raw` grew past the cap by appends; the process died after one more raw append and before its meta write
    const dir = makeDir();
    const store = createPtyByteStore({ dir, maxBytes: 16 });
    store.append('p_a', Buffer.from('0123456789ABCDEF')); // 16
    store.append('p_a', Buffer.from('ghijkl'));           // 22 on disk (≤ 2×16 · no compaction)
    expect(statSync(store.rawPath('p_a')).size).toBe(22);
    appendFileSync(store.rawPath('p_a'), Buffer.from('XYZ')); // the lost meta update
    const a = createPtyByteStore({ dir, maxBytes: 16 }).snapshot('p_a');
    expect([a.baseOffset, a.toOffset, a.truncated]).toEqual([9, 25, true]);
    expect(a.bytes.toString('utf8')).toBe('9ABCDEFghijklXYZ');
    expect(createPtyByteStore({ dir, maxBytes: 16 }).snapshot('p_a', 22).bytes.toString('utf8')).toBe('XYZ');

    // (b) a compaction wrote its write-ahead pending meta and replaced `.raw`, then died before the final meta
    const dir2 = makeDir();
    const s2 = createPtyByteStore({ dir: dir2, maxBytes: 16 });
    s2.append('p_b', Buffer.from('0123456789ABCDEFghijklmnopqrstuv')); // 32 = 2×cap (no compaction yet)
    const nextWin = Buffer.from('mnopqrstuvNEWBYT'); // the last 16 after appending 'NEWBYT' (38 total)
    const prior = JSON.parse(readFileSync(s2.metaPath('p_b'), 'utf8')) as Record<string, unknown>;
    expect(prior.rawBytes).toBe(32);
    writeFileSync(s2.metaPath('p_b'), `${JSON.stringify({ ...prior, pending: { baseOffset: 22, endOffset: 38, rawBytes: 16, rawSha256: sha(nextWin) } })}\n`);
    writeFileSync(s2.rawPath('p_b'), nextWin);
    const b = createPtyByteStore({ dir: dir2, maxBytes: 16 });
    const sb = b.snapshot('p_b', 32);
    expect([sb.baseOffset, sb.fromOffset, sb.toOffset, sb.truncated]).toEqual([22, 32, 38, false]);
    expect(sb.bytes.toString('utf8')).toBe('NEWBYT');
    // and the recovered store keeps appending on the same offsets
    expect(b.append('p_b', Buffer.from('!')).offset).toBe(38);
    expect(createPtyByteStore({ dir: dir2, maxBytes: 16 }).snapshot('p_b', 38).bytes.toString('utf8')).toBe('!');
  });

  test('E3: a corrupt .raw discarded on load is rewritten by the next append — the next reload stays consistent', () => {
    const dir = makeDir();
    const store = createPtyByteStore({ dir, maxBytes: 16 });
    store.append('p_c', Buffer.from('0123456789ABCDEF'));
    writeFileSync(store.rawPath('p_c'), Buffer.from('CORRUPTED_BYTES!'));
    const recovered = createPtyByteStore({ dir, maxBytes: 16 });
    expect(recovered.snapshot('p_c').bytes.length).toBe(0); // fail-closed: never fabricates offsets
    recovered.append('p_c', Buffer.from('fresh'));
    expect(readFileSync(recovered.rawPath('p_c')).toString('utf8')).toBe('fresh'); // not «CORRUPTED_BYTES!fresh»
    // before: `.raw` became «CORRUPTED_BYTES!fresh» under a meta for «fresh» → the reload discarded «fresh» as well
    const again = createPtyByteStore({ dir, maxBytes: 16 }).snapshot('p_c');
    expect([again.baseOffset, again.toOffset]).toEqual([16, 21]);
    expect(again.bytes.toString('utf8')).toBe('fresh');
  });

  test('E3b: while .raw is unverified (rawDirty), no meta write vouches for it — crash before the .raw rewrite and a holder-reattach discontinuity both stay fail-closed', () => {
    // (a) the rewrite's write-ahead meta (step 1) lands, the `.raw` replacement (step 2) does not, the corrupt bytes remain
    const dir = makeDir();
    const store = createPtyByteStore({ dir, maxBytes: 16 });
    store.append('p_d', Buffer.from('0123456789ABCDEF'));
    const rp = store.rawPath('p_d');
    writeFileSync(rp, Buffer.from('CORRUPTED_BYTES!'));
    const dirty = createPtyByteStore({ dir, maxBytes: 16 });
    expect(dirty.snapshot('p_d').bytes.length).toBe(0);
    rmSync(rp); mkdirSync(rp); writeFileSync(join(rp, 'x'), 'x'); // a non-empty dir at `.raw` → the step-2 rename fails
    expect(() => dirty.append('p_d', Buffer.from('fresh'))).toThrow();
    rmSync(rp, { recursive: true, force: true }); writeFileSync(rp, Buffer.from('CORRUPTED_BYTES!')); // the crash state
    const afterCrash = createPtyByteStore({ dir, maxBytes: 16 }).snapshot('p_d');
    // before the fix the step-1 meta carried rawBytes 0 · sha256('') and the prefix rule revived the corrupt bytes as 16..32
    expect([afterCrash.toOffset, afterCrash.bytes.length, afterCrash.truncated]).toEqual([16, 0, true]);

    // (b) the server marks a holder-reattach discontinuity right after loading a pane whose `.raw` was discarded
    const dir2 = makeDir();
    const s2 = createPtyByteStore({ dir: dir2, maxBytes: 16 });
    s2.append('p_e', Buffer.from('0123456789ABCDEF'));
    writeFileSync(s2.rawPath('p_e'), Buffer.from('CORRUPTED_BYTES!'));
    createPtyByteStore({ dir: dir2, maxBytes: 16 }).markDiscontinuity('p_e', 'holder-reattach');
    const reattached = createPtyByteStore({ dir: dir2, maxBytes: 16 }).snapshot('p_e');
    expect([reattached.toOffset, reattached.bytes.length, reattached.truncated]).toEqual([16, 0, true]);
  });

  test('U1: a fake PTY through wrapPty emits frames past the cap — snapshot = stream tail · reload agrees · .raw ≤ 2×cap', () => {
    const dir = makeDir();
    const cap = 4096;
    const store = createPtyByteStore({ dir, maxBytes: cap });
    let rawCb: ((b: Buffer) => void) | undefined;
    const fake: ElsPty = {
      id: 'p_fake',
      isAlive: () => true,
      write: () => {},
      renderScreen: async () => '',
      onExit: () => {},
      onRawOutput: (cb) => { rawCb = cb; return { dispose: () => { rawCb = undefined; } }; },
      kill: () => {},
    };
    const wrapped = store.wrapPty('p_fake', fake);
    const seen: Buffer[] = [];
    wrapped.onRawOutput!((b) => seen.push(b));
    const sent: Buffer[] = [];
    for (let i = 0; i < 500; i += 1) { const f = frame(i); sent.push(f); rawCb!(f); }
    const stream = Buffer.concat(sent);
    expect(Buffer.concat(seen).equals(stream)).toBe(true); // downstream consumers still get every byte
    expect(statSync(store.rawPath('p_fake')).size).toBeLessThanOrEqual(cap * 2);
    const snap = store.snapshot('p_fake');
    expect(snap.bytes.equals(stream.subarray(stream.length - cap))).toBe(true);
    const cold = createPtyByteStore({ dir, maxBytes: cap }).snapshot('p_fake');
    expect([cold.baseOffset, cold.toOffset]).toEqual([stream.length - cap, stream.length]);
    expect(cold.bytes.equals(snap.bytes)).toBe(true);
    wrapped.kill();
  });
});
