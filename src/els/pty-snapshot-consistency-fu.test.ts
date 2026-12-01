// ELS-PTY-SNAPSHOT-CONSISTENCY-FU (0.4.4) — reproduction & verification suite for all 6 Terra must edges (#41083):
//   Edge 1: append() raw succeeds -> persistMeta fails -> rollback + subsequent append + cold reload consistency
//   Edge 2: live subscriber receives immediate discontinuity resync on onRawGap / append failure (serialized via snapshotGen)
//   Edge 3: snapshot() without afterOffset after discontinuity with baseOffset === 0 returns truncated: true
//   Edge 4: crash after cap-trim .raw replacement before final persistMeta (exact AND trailing non-trim append) recovers exact monotonic offsets
//   Edge 5: mid-render output between core.frame() start & return converges to atomic screen/byte boundary (screenAligned: true, 0 dup, 0 gap)
//   Edge 6: continuous output on every render attempt never re-emits duplicate pty-bytes, reports screenAligned: false honestly, triggers follow-up frame
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachEls, type AttachFrame, type AttachPtyBytes, type AttachPtySnapshot } from './attach-client.js';
import type { ElsPty } from './core.js';
import { createPtyByteStore } from './pty-snapshot.js';
import { elsSocketPath, startElsServer } from './server.js';
import { AUTH_OWNER_TOKEN_ENV } from './server-auth.js';

const socketSafeTmp = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];
const ownerTokenBefore = process.env[AUTH_OWNER_TOKEN_ENV];
const waitBoundMs = 5_000;
const pollStepMs = 10;

afterEach(async () => {
  try {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  } finally {
    if (ownerTokenBefore === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
    else process.env[AUTH_OWNER_TOKEN_ENV] = ownerTokenBefore;
  }
});

function makeDir(prefix = 'els-pty-fu-'): string {
  const dir = mkdtempSync(join(socketSafeTmp, prefix));
  cleanups.push(() => {
    try { chmodSync(dir, 0o700); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + waitBoundMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, pollStepMs));
  }
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function createFakePty(opts: {
  readonly onRenderHook?: (attempt: number) => Promise<void> | void;
} = {}) {
  const chunks: Buffer[] = [];
  let strListener: ((data: string) => void) | undefined;
  let rawListener: ((data: Buffer) => void) | undefined;
  let gapListener: ((reason: string) => void) | undefined;
  let renderCalls = 0;

  const pty: ElsPty = {
    id: `pty_${Math.random().toString(16).slice(2)}`,
    isAlive: () => true,
    write: () => {},
    resize: () => {},
    renderScreen: async () => {
      renderCalls += 1;
      if (opts.onRenderHook) await opts.onRenderHook(renderCalls);
      const body = Buffer.concat(chunks).toString('utf8');
      return `[screen 80x24 scrolled-back=0]\n${body}`;
    },
    onExit: () => {},
    kill: () => {},
    onOutput: (cb) => {
      strListener = cb;
      return { dispose: () => { if (strListener === cb) strListener = undefined; } };
    },
    onRawOutput: (cb) => {
      rawListener = cb;
      return { dispose: () => { if (rawListener === cb) rawListener = undefined; } };
    },
    onRawGap: (cb) => {
      gapListener = cb;
      return { dispose: () => { if (gapListener === cb) gapListener = undefined; } };
    },
  };

  return {
    pty,
    emit: (text: string) => {
      const buf = Buffer.from(text, 'utf8');
      chunks.push(buf);
      rawListener?.(buf);
      strListener?.(text);
    },
    emitGap: (reason: string) => {
      gapListener?.(reason);
    },
    allBytes: () => Buffer.concat(chunks),
    renderCalls: () => renderCalls,
  };
}

describe('ELS-PTY-SNAPSHOT-CONSISTENCY-FU — 6 Terra must edges (#41083)', () => {
  test('Edge 1: raw append succeeds then persistMeta fails -> rollback keeps disk, memory, next append, and cold reload consistent', () => {
    const dir = makeDir();
    const store = createPtyByteStore({ dir, maxBytes: 128 });
    const pane = 'p-edge1';
    store.append(pane, 'HELLO-1\n');
    expect(readFileSync(store.rawPath(pane), 'utf8')).toBe('HELLO-1\n');

    // Force persistMeta (atomic rename onto meta.json) to fail by placing a directory at metaPath.
    rmSync(store.metaPath(pane), { force: true });
    mkdirSync(store.metaPath(pane));
    expect(() => store.append(pane, 'FAILED-CHUNK\n')).toThrow();

    // Disk .raw was rolled back to 'HELLO-1\n', and memory did not advance past offset 8.
    expect(readFileSync(store.rawPath(pane), 'utf8')).toBe('HELLO-1\n');
    const afterFail = store.snapshot(pane);
    expect(afterFail.toOffset).toBe(8);
    expect(afterFail.bytes.toString('utf8')).toBe('HELLO-1\n');
    expect(afterFail.truncated).toBe(true);

    // Restore meta path and append next chunk -> disk, meta, and cold reload all match cleanly.
    rmSync(store.metaPath(pane), { recursive: true, force: true });
    store.append(pane, 'AFTER-2\n');
    expect(readFileSync(store.rawPath(pane), 'utf8')).toBe('HELLO-1\nAFTER-2\n');

    const reloaded = createPtyByteStore({ dir, maxBytes: 128 });
    const cold = reloaded.snapshot(pane);
    expect(cold.baseOffset).toBe(0);
    expect(cold.toOffset).toBe(16);
    expect(cold.bytes.toString('utf8')).toBe('HELLO-1\nAFTER-2\n');
    expect(cold.truncated).toBe(true);
  });

  test('Edge 2: live subscriber receives immediate truncated resync snapshot on onRawGap without offset regression', async () => {
    const root = makeDir('els-edge2-');
    const fake = createFakePty();
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
    if ('exitCode' in started) throw new Error(started.message);
    cleanups.push(() => started.close());

    const created = started.core.newPane({ ws: 'EDGE', cwd: '/tmp', command: ['sh'] });
    const pane = (JSON.parse(created.message) as { pane: string }).pane;
    fake.emit('LINE-1\n');

    const snapshots: AttachPtySnapshot[] = [];
    const bytes: AttachPtyBytes[] = [];
    const attached = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (s) => snapshots.push(s),
      onBytes: (b) => bytes.push(b),
    }, { byteStream: true });
    cleanups.push(() => attached.detach());

    await until(() => snapshots.length === 1, 'initial snapshot');
    expect(snapshots[0]!.truncated).toBe(false);
    expect(snapshots[0]!.offset).toBe(7);

    // Trigger live raw gap -> subscriber immediately receives a resync snapshot with truncated=true.
    fake.emitGap('legacy-holder-no-raw');
    await until(() => snapshots.length >= 2, 'discontinuity resync snapshot');
    const resync = snapshots.at(-1)!;
    expect(resync.truncated).toBe(true);
    expect(resync.offset).toBeGreaterThanOrEqual(snapshots[0]!.offset);

    // Subsequent bytes stream strictly after resync.offset.
    fake.emit('LINE-2\n');
    await until(() => bytes.some((b) => b.data.toString('utf8').includes('LINE-2')), 'post-gap byte chunk');
    const post = bytes.at(-1)!;
    expect(post.offset).toBe(resync.offset);
    expect(post.endOffset).toBe(resync.offset + 7);
  });

  test('Edge 3: snapshot() without afterOffset surfaces truncated=true after discontinuity even when baseOffset === 0', () => {
    const dir = makeDir();
    const store = createPtyByteStore({ dir, maxBytes: 1024 });
    const pane = 'p-edge3';
    store.append(pane, 'EARLY\n');
    expect(store.snapshot(pane).baseOffset).toBe(0);
    expect(store.snapshot(pane).truncated).toBe(false);

    store.markDiscontinuity(pane, 'legacy-holder');
    const freshSnap = store.snapshot(pane);
    expect(freshSnap.baseOffset).toBe(0);
    expect(freshSnap.truncated).toBe(true);

    // Also holds after cold reload from disk.
    const coldStore = createPtyByteStore({ dir, maxBytes: 1024 });
    const coldSnap = coldStore.snapshot(pane);
    expect(coldSnap.baseOffset).toBe(0);
    expect(coldSnap.truncated).toBe(true);
  });

  test('Edge 4: crash after cap-trim .raw replacement before final meta commit (exact AND trailing append) preserves monotonic offsets', () => {
    const dir = makeDir();
    const pane = 'p-edge4';
    const store = createPtyByteStore({ dir, maxBytes: 16 });
    store.append(pane, '0123456789'); // offset 0..10

    // Simulate step 1 (write-ahead pending meta) + step 2 (.raw replaced with trimmed 16-byte window) + crash before step 3.
    const trimmedWindow = Buffer.from('456789ABCDEFGHIJ', 'utf8'); // exact monotonic window 4..20
    const prevRaw = readFileSync(store.rawPath(pane));
    writeFileSync(store.metaPath(pane), JSON.stringify({
      paneId: pane,
      baseOffset: 0,
      endOffset: 10,
      rawBytes: prevRaw.length,
      rawSha256: sha256(prevRaw),
      pending: {
        baseOffset: 4,
        endOffset: 20,
        rawBytes: trimmedWindow.length,
        rawSha256: sha256(trimmedWindow),
      },
      maxBytes: 16,
      updatedAt: Date.now(),
    }));
    writeFileSync(store.rawPath(pane), trimmedWindow);

    // Case 4a: exact crash between step 2 and step 3 -> exact offsets 4..20 (never re-assigned to 10..26).
    const recoveredA = createPtyByteStore({ dir, maxBytes: 16 }).snapshot(pane);
    expect(recoveredA.baseOffset).toBe(4);
    expect(recoveredA.toOffset).toBe(20);
    expect(recoveredA.bytes.toString('utf8')).toBe('456789ABCDEFGHIJ');

    // Case 4b: step 3 meta failed AND one more 4-byte raw append landed before crash -> prefix-hash off pending recovers 8..24.
    appendFileSync(store.rawPath(pane), Buffer.from('KLMN', 'utf8'));
    const recoveredB = createPtyByteStore({ dir, maxBytes: 16 }).snapshot(pane);
    expect(recoveredB.baseOffset).toBe(8);
    expect(recoveredB.toOffset).toBe(24);
    expect(recoveredB.bytes.toString('utf8')).toBe('89ABCDEFGHIJKLMN');
  });

  test('Edge 5: mid-render output during core.frame() converges to aligned screen/byte boundary (0 dup, 0 gap)', async () => {
    const root = makeDir('els-edge5-');
    let injected = false;
    const fake = createFakePty({
      onRenderHook: async () => {
        if (!injected) {
          injected = true;
          fake.emit('MID-RENDER\n');
        }
      },
    });
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
    if ('exitCode' in started) throw new Error(started.message);
    cleanups.push(() => started.close());

    const created = started.core.newPane({ ws: 'EDGE', cwd: '/tmp', command: ['sh'] });
    const pane = (JSON.parse(created.message) as { pane: string }).pane;
    fake.emit('BEFORE\n');

    const snapshots: AttachPtySnapshot[] = [];
    const bytes: AttachPtyBytes[] = [];
    const attached = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (s) => snapshots.push(s),
      onBytes: (b) => bytes.push(b),
    }, { byteStream: true });
    cleanups.push(() => attached.detach());

    await until(() => snapshots.length === 1, 'aligned snapshot');
    const snap = snapshots[0]!;
    expect(snap.screenAligned).toBe(true);
    expect(snap.bytes.toString('utf8')).toBe('BEFORE\nMID-RENDER\n');
    expect(snap.screen).toContain('BEFORE\nMID-RENDER\n');
    expect(snap.offset).toBe(Buffer.byteLength('BEFORE\nMID-RENDER\n'));

    // Emit post-snapshot output and verify strict contiguous byte stream (0 dup, 0 gap).
    fake.emit('AFTER\n');
    await until(() => bytes.length === 1, 'post-snapshot byte chunk');
    expect(bytes[0]!.offset).toBe(snap.offset);
    expect(Buffer.concat([snap.bytes, ...bytes.map((b) => b.data)]).toString('utf8')).toBe('BEFORE\nMID-RENDER\nAFTER\n');
  });

  test('Edge 6: continuous output on every render attempt emits 0 duplicate pty-bytes, marks screenAligned=false, and pushes follow-up frame', async () => {
    const root = makeDir('els-edge6-');
    let burstCount = 0;
    const fake = createFakePty({
      onRenderHook: async () => {
        // Emit new output on every single render attempt during the initial snapshot convergence loop (5 attempts).
        if (burstCount < 6) {
          burstCount += 1;
          fake.emit(`BURST-${burstCount}\n`);
        }
      },
    });
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
    if ('exitCode' in started) throw new Error(started.message);
    cleanups.push(() => started.close());

    const created = started.core.newPane({ ws: 'EDGE', cwd: '/tmp', command: ['sh'] });
    const pane = (JSON.parse(created.message) as { pane: string }).pane;
    fake.emit('START\n');

    const snapshots: AttachPtySnapshot[] = [];
    const bytes: AttachPtyBytes[] = [];
    const frames: AttachFrame[] = [];
    const attached = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: (f) => frames.push(f),
      onEnd: () => {},
      onSnapshot: (s) => snapshots.push(s),
      onBytes: (b) => bytes.push(b),
    }, { byteStream: true });
    cleanups.push(() => attached.detach());

    await until(() => snapshots.length === 1, 'continuous-output snapshot');
    const snap = snapshots[0]!;
    expect(snap.screenAligned).toBe(false);

    // Emit one final quiet chunk after burst settles and wait for byte chunk + follow-up frame.
    fake.emit('FINAL\n');
    await until(
      () => bytes.some((b) => b.data.toString('utf8').includes('FINAL\n')) && frames.some((f) => f.screen.includes('FINAL\n')),
      'post-burst byte chunk and follow-up frame',
    );

    // Verify ZERO duplicate offsets and ZERO gaps across snapshot + live byte stream!
    let cursor = snap.offset;
    for (const chunk of bytes) {
      expect(chunk.offset).toBe(cursor);
      expect(chunk.endOffset).toBe(chunk.offset + chunk.data.length);
      cursor = chunk.endOffset;
    }
    const reconstructed = Buffer.concat([snap.bytes, ...bytes.map((b) => b.data)]);
    expect(reconstructed.equals(fake.allBytes())).toBe(true);
  });
});
