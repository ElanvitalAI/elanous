// ELS-PTY-SNAPSHOT (0.4.2 P0 · 내부 문서 `DESKTOP-APP` §4.3 & §8) — E4 proof test.
// Verifies over the real els Unix socket (`startElsServer` + `attachEls`):
//   1. Per-pane raw PTY byte log stored 0600 under 0700 dir with strict disk cap (oldest trimmed first, exact offsets).
//   2. Snapshot + strictly ordered post-snapshot byte stream (even under concurrent output during render): 0 duplicates, 0 gaps.
//   3. Reconnect (fresh, offset-resumed, and cap-truncated resync) yields identical terminal grid with 0 duplicates, 0 gaps.
//   4. Cold reload from disk preserves exact offsets; pane close cleans up raw/meta files.
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { attachEls, type AttachPtyBytes, type AttachPtySnapshot } from './attach-client.js';
import type { ElsPty } from './core.js';
import { connectHolderElsPty, holderSocketPath, startHolder } from './holder.js';
import { createPtyByteStore, ptyBytesDir } from './pty-snapshot.js';
import { elsSocketPath, startElsServer } from './server.js';
import { AUTH_OWNER_TOKEN_ENV } from './server-auth.js';
import { ptyAvailable, wrapNodePtyForRawBytes } from '../pty-shell/registry.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];
const OWNER_TOKEN_BEFORE = process.env[AUTH_OWNER_TOKEN_ENV];

afterEach(async () => {
  try {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  } finally {
    if (OWNER_TOKEN_BEFORE === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
    else process.env[AUTH_OWNER_TOKEN_ENV] = OWNER_TOKEN_BEFORE;
  }
});

const makeStateDir = (): string => {
  const dir = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-pty-snap-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// 출처: 내부 문서 `DESKTOP-APP`
const WAIT_BOUND_MS = 5_000;
// 출처: 내부 문서 `DESKTOP-APP`
const POLL_STEP_MS = 10;

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + WAIT_BOUND_MS;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, POLL_STEP_MS));
  }
}

/** Deterministic mini terminal grid emulator (strip SGR for grid text + handle clear/newlines) for independent grid equality checks. */
function renderGridFromBytes(raw: Buffer, cols = 80, rows = 24): string {
  const text = raw.toString('utf8');
  const clearedAt = text.lastIndexOf('\x1b[2J\x1b[H');
  const visible = (clearedAt >= 0 ? text.slice(clearedAt + '\x1b[2J\x1b[H'.length) : text)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const lines = visible.split('\n').slice(-rows).map(line => line.slice(0, cols));
  return `[screen ${cols}x${rows} scrolled-back=0]\n${lines.join('\n')}`;
}

function createStatefulFakePty(opts: {
  readonly onRenderHook?: () => Promise<void> | void;
} = {}): { pty: ElsPty; emit: (data: string) => void; allBytes: () => Buffer; currentGrid: () => string } {
  const chunks: Buffer[] = [];
  let listener: ((data: string) => void) | undefined;
  let cols = 80;
  let rows = 24;
  const allBytes = () => Buffer.concat(chunks);
  const currentGrid = () => renderGridFromBytes(allBytes(), cols, rows);
  const pty: ElsPty = {
    id: `pty_${Math.random().toString(16).slice(2)}`,
    isAlive: () => true,
    write: () => {},
    resize: (c, r) => { cols = c; rows = r; },
    renderScreen: async () => {
      if (opts.onRenderHook) await opts.onRenderHook();
      return currentGrid();
    },
    onExit: () => {},
    kill: () => {},
    onOutput: (cb) => {
      listener = cb;
      return { dispose: () => { if (listener === cb) listener = undefined; } };
    },
  };
  return {
    pty,
    emit: (data: string) => {
      chunks.push(Buffer.from(data, 'utf8'));
      listener?.(data);
    },
    allBytes,
    currentGrid,
  };
}

async function bootServerWithPane(opts: {
  // 출처: 내부 문서 `DESKTOP-APP`
  readonly ptyBytesMaxBytes?: number;
  readonly onRenderHook?: () => Promise<void> | void;
} = {}) {
  const root = makeStateDir();
  const fake = createStatefulFakePty({ ...(opts.onRenderHook ? { onRenderHook: opts.onRenderHook } : {}) });
  const started = await startElsServer({
    stateRoot: root,
    stall: false,
    ...(opts.ptyBytesMaxBytes !== undefined ? { ptyBytesMaxBytes: opts.ptyBytesMaxBytes } : {}),
    spawn: () => fake.pty,
  });
  if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
  cleanups.push(() => started.close());
  const created = started.core.newPane({ ws: 'SNAP', cwd: '/tmp', command: ['sh'] });
  expect(created.exitCode).toBe(0);
  const pane = (JSON.parse(created.message) as { pane: string }).pane;
  return { root, core: started.core, pane, fake };
}

describe('ELS-PTY-SNAPSHOT E4', () => {
  test('raw bytes persist 0600 under 0700 dir, enforce disk cap with exact offsets, and reject unsafe pane ids', async () => {
    // 출처: 내부 문서 `DESKTOP-APP`
    const cap = 512;
    const { root, pane, fake } = await bootServerWithPane({ ptyBytesMaxBytes: cap });
    const dir = ptyBytesDir(root);
    const rawFile = join(dir, `${pane}.raw`);
    const metaFile = join(dir, `${pane}.meta.json`);

    const firstPayload = '\x1b[32mBOOT\x1b[0m 엘라누스 스냅숏\r\nline-0\r\n';
    fake.emit(firstPayload);

    expect(existsSync(rawFile)).toBe(true);
    expect(existsSync(metaFile)).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(rawFile).mode & 0o777).toBe(0o600);
    expect(statSync(metaFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(rawFile)).toEqual(Buffer.from(firstPayload, 'utf8'));

    // Burst far beyond the 512-byte cap across multiple chunks.
    for (let i = 1; i <= 40; i += 1) {
      fake.emit(`row-${String(i).padStart(3, '0')}:${'x'.repeat(40)}\n`);
    }
    const total = fake.allBytes();
    expect(total.length).toBeGreaterThan(cap * 3);
    // ELS-PTY-BYTES-AMORTIZED: `.raw` is append-only between compactions — it holds the stream's tail, at least the
    // cap and at most 2×cap (the client window below is still exactly the last `cap` bytes).
    const rawSize = statSync(rawFile).size;
    expect(rawSize).toBeGreaterThanOrEqual(cap);
    expect(rawSize).toBeLessThanOrEqual(cap * 2);
    expect(statSync(rawFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(rawFile).equals(total.subarray(total.length - rawSize))).toBe(true);

    const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as { baseOffset: number; endOffset: number; maxBytes: number };
    expect(meta.endOffset).toBe(total.length);
    expect(meta.baseOffset).toBe(total.length - rawSize);
    expect(meta.maxBytes).toBe(cap);

    // Cold reload from disk preserves exact offsets and bytes; unsafe pane ids are rejected.
    const reloaded = createPtyByteStore({ dir, maxBytes: cap });
    const snap = reloaded.snapshot(pane);
    expect([snap.baseOffset, snap.fromOffset, snap.toOffset, snap.truncated, snap.diskBytes]).toEqual([total.length - cap, total.length - cap, total.length, true, cap]);
    expect(snap.bytes.equals(total.subarray(total.length - cap))).toBe(true);
    expect(() => reloaded.snapshot('../escape')).toThrow('unsafe pane id');
    expect(() => reloaded.append('bad/id', 'x')).toThrow('unsafe pane id');
  });

  test('snapshot + post-snapshot stream preserves exact byte order and offset even with concurrent output during render (0 dup, 0 gap)', async () => {
    let injectedDuringRender = false;
    let emitDuringRender: ((s: string) => void) | undefined;
    const { root, pane, fake } = await bootServerWithPane({
      onRenderHook: async () => {
        if (!injectedDuringRender && emitDuringRender) {
          injectedDuringRender = true;
          emitDuringRender('DURING-RENDER-1\n');
          // 출처: 내부 문서 `DESKTOP-APP`
          await new Promise(resolve => setTimeout(resolve, 15));
          emitDuringRender('DURING-RENDER-2\n');
        }
      },
    });
    emitDuringRender = fake.emit;

    fake.emit('BEFORE-1\n');
    fake.emit('BEFORE-2\n');

    const snapshots: AttachPtySnapshot[] = [];
    const chunks: AttachPtyBytes[] = [];
    const view = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (s) => snapshots.push(s),
      onBytes: (c) => chunks.push(c),
    }, { byteStream: true });
    cleanups.push(() => view.detach());

    await until(() => snapshots.length === 1, 'initial snapshot');
    for (let i = 1; i <= 5; i += 1) {
      fake.emit(`AFTER-${i} 한글\n`);
    }
    const expectedTotal = fake.allBytes();
    await until(() => {
      const lastEnd = chunks.at(-1)?.endOffset ?? snapshots[0]!.offset;
      return lastEnd === expectedTotal.length;
    }, 'all post-snapshot bytes');

    const snap = snapshots[0]!;
    expect(snap.baseOffset).toBe(0);
    expect(snap.fromOffset).toBe(0);
    expect(snap.truncated).toBe(false);
    let cursor = snap.offset;
    let prevSeq = 0;
    for (const c of chunks) {
      expect(c.seq).toBe(prevSeq + 1);
      expect(c.offset).toBe(cursor);
      expect(c.endOffset).toBe(c.offset + c.data.length);
      cursor = c.endOffset;
      prevSeq = c.seq;
    }
    const reassembled = Buffer.concat([snap.bytes, ...chunks.map(c => c.data)]);
    expect(reassembled.equals(expectedTotal)).toBe(true);
    expect(renderGridFromBytes(reassembled)).toBe(fake.currentGrid());
  });

  test('reconnect (fresh + afterOffset resume + cap-truncated resync) produces identical grid with 0 duplicates and 0 gaps', async () => {
    // 출처: 내부 문서 `DESKTOP-APP`
    const cap = 1024;
    const { root, core, pane, fake } = await bootServerWithPane({ ptyBytesMaxBytes: cap });

    fake.emit('\x1b[36mHEADER\x1b[0m\nline-A 한글\n');

    // Viewer 1 attaches and receives initial snapshot + one live chunk.
    const v1Snaps: AttachPtySnapshot[] = [];
    const v1Chunks: AttachPtyBytes[] = [];
    const v1 = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: s => v1Snaps.push(s),
      onBytes: c => v1Chunks.push(c),
    }, { byteStream: true });
    await until(() => v1Snaps.length === 1, 'v1 snapshot');
    fake.emit('LIVE-1\n');
    await until(() => (v1Chunks.at(-1)?.endOffset ?? v1Snaps[0]!.offset) === fake.allBytes().length, 'v1 live-1');

    const v1PreBytes = Buffer.concat([v1Snaps[0]!.bytes, ...v1Chunks.map(c => c.data)]);
    const v1LastOffset = v1Chunks.at(-1)?.endOffset ?? v1Snaps[0]!.offset;
    expect(v1PreBytes.equals(fake.allBytes())).toBe(true);
    v1.detach();

    // Output emitted while Viewer 1 is disconnected.
    fake.emit('MISSED-1\n');
    fake.emit('\x1b[33mMISSED-2 한글\x1b[0m\n');
    fake.emit('MISSED-3\n');

    // Viewer 2 connects fresh (no afterOffset) AND Viewer 1 reconnects with afterOffset = v1LastOffset.
    const v2Snaps: AttachPtySnapshot[] = [];
    const v2Chunks: AttachPtyBytes[] = [];
    const v2 = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: s => v2Snaps.push(s),
      onBytes: c => v2Chunks.push(c),
    }, { byteStream: true });
    cleanups.push(() => v2.detach());

    const v1ReSnaps: AttachPtySnapshot[] = [];
    const v1ReChunks: AttachPtyBytes[] = [];
    const v1Re = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: s => v1ReSnaps.push(s),
      onBytes: c => v1ReChunks.push(c),
    }, { byteStream: true, afterOffset: v1LastOffset });
    cleanups.push(() => v1Re.detach());

    await until(() => v2Snaps.length === 1 && v1ReSnaps.length === 1, 'v2 and v1 reconnect snapshots');
    expect(v1ReSnaps[0]!.truncated).toBe(false);
    expect(v1ReSnaps[0]!.fromOffset).toBe(v1LastOffset);
    expect(v2Snaps[0]!.screen).toBe(v1ReSnaps[0]!.screen);

    // Emit more live output after both are connected.
    fake.emit('POST-RECONNECT-1\n');
    fake.emit('POST-RECONNECT-2\n');
    const finalBytes = fake.allBytes();
    await until(() => (v2Chunks.at(-1)?.endOffset ?? v2Snaps[0]!.offset) === finalBytes.length, 'v2 final');
    await until(() => (v1ReChunks.at(-1)?.endOffset ?? v1ReSnaps[0]!.offset) === finalBytes.length, 'v1Re final');

    const v2Reassembled = Buffer.concat([v2Snaps[0]!.bytes, ...v2Chunks.map(c => c.data)]);
    const v1Reassembled = Buffer.concat([v1PreBytes, v1ReSnaps[0]!.bytes, ...v1ReChunks.map(c => c.data)]);
    expect(v2Reassembled.equals(finalBytes)).toBe(true);
    expect(v1Reassembled.equals(finalBytes)).toBe(true);
    expect(renderGridFromBytes(v1Reassembled)).toBe(renderGridFromBytes(v2Reassembled));
    expect(renderGridFromBytes(v1Reassembled)).toBe(fake.currentGrid());

    // Push past the 1024-byte cap and verify stale afterOffset=0 triggers clean truncated resync + live continuation.
    for (let i = 0; i < 30; i += 1) fake.emit(`overflow-${String(i).padStart(2, '0')}-${'z'.repeat(40)}\n`);
    const v3Snaps: AttachPtySnapshot[] = [];
    const v3Chunks: AttachPtyBytes[] = [];
    const v3 = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: s => v3Snaps.push(s),
      onBytes: c => v3Chunks.push(c),
    }, { byteStream: true, afterOffset: 0 });
    cleanups.push(() => v3.detach());

    await until(() => v3Snaps.length === 1, 'v3 truncated snapshot');
    expect(v3Snaps[0]!.truncated).toBe(true);
    expect(v3Snaps[0]!.bytes.length).toBe(cap);
    expect(v3Snaps[0]!.fromOffset).toBe(v3Snaps[0]!.baseOffset);
    expect(v3Snaps[0]!.screen).toBe(fake.currentGrid());

    fake.emit('TAIL-AFTER-TRUNCATE\n');
    await until(() => (v3Chunks.at(-1)?.endOffset ?? v3Snaps[0]!.offset) === fake.allBytes().length, 'v3 tail');
    expect(v3Chunks[0]!.offset).toBe(v3Snaps[0]!.offset);
    expect(Buffer.concat(v3Chunks.map(c => c.data)).toString('utf8')).toBe('TAIL-AFTER-TRUNCATE\n');

    // Closing the pane removes the 0600 byte log and meta files.
    v2.detach();
    v1Re.detach();
    v3.detach();
    expect(core.close(pane).exitCode).toBe(0);
    expect(existsSync(join(ptyBytesDir(root), `${pane}.raw`))).toBe(false);
    expect(existsSync(join(ptyBytesDir(root), `${pane}.meta.json`))).toBe(false);
  });

  test('wrapNodePtyForRawBytes preserves non-UTF8 fffe41 raw bytes while keeping streaming string compatibility', () => {
    const rawChunks: Buffer[] = [];
    const strChunks: string[] = [];
    let emitUnderlying: ((data: Buffer | Uint8Array | string) => void) | undefined;
    const adapted = wrapNodePtyForRawBytes({
      pid: 4242,
      write: () => {},
      kill: () => {},
      onData: (cb) => { emitUnderlying = cb; return { dispose: () => { emitUnderlying = undefined; } }; },
      onExit: () => ({ dispose: () => {} }),
    });
    adapted.onRawData!((buf) => rawChunks.push(buf));
    adapted.onData((s) => strChunks.push(s));

    const nonUtf8 = Buffer.from([0xff, 0xfe, 0x41]);
    const hangul = Buffer.from('한', 'utf8');
    emitUnderlying!(nonUtf8);
    emitUnderlying!(hangul.subarray(0, 1));
    emitUnderlying!(hangul.subarray(1));

    const allRaw = Buffer.concat(rawChunks);
    expect(allRaw.equals(Buffer.concat([nonUtf8, hangul]))).toBe(true);
    expect(allRaw.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);
    expect(strChunks.join('')).toBe('\uFFFD\uFFFDA한');
  });

  test('real PTY through holder preserves raw fffe41 bytes before UTF-8 decode, keeps string consumers working, and resumes across reconnect offset', async () => {
    if (!ptyAvailable()) return;
    const root = makeStateDir();
    const rawNeedle1 = Buffer.from([0xff, 0xfe, 0x41]);
    const rawNeedle2 = Buffer.from([0xff, 0xfe, 0x42]);
    const mangledUtf8 = Buffer.from([0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd, 0x41]);
    const childScript = [
      'process.stdout.write(Buffer.from([0xff, 0xfe, 0x41]));',
      'process.stdin.resume();',
      'process.stdin.once("data", () => {',
      '  process.stdout.write(Buffer.from([0xff, 0xfe, 0x42]));',
      '  setTimeout(() => process.exit(0), 200);',
      '});',
    ].join(' ');

    const holders: Array<Promise<{ close(): Promise<void> }>> = [];
    const started = await startElsServer({
      stateRoot: root,
      stall: false,
      spawn: (command, cwd, title, env) => {
        const mintedPane = env.ELANOUS_ELS_PANE!;
        holders.push(startHolder({
          stateRoot: root,
          paneId: mintedPane,
          cwd,
          title,
          command,
          cols: 80,
          rows: 24,
          exitGraceMs: 200,
        }));
        return connectHolderElsPty(root, mintedPane, undefined);
      },
    });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    cleanups.push(async () => {
      await started.close();
      for (const hp of holders) {
        try { await (await hp).close(); } catch { /* best-effort */ }
      }
    });

    const created = started.core.newPane({ ws: 'RAW', cwd: '/tmp', command: [process.execPath, '-e', childScript] });
    expect(created.exitCode).toBe(0);
    const pane = (JSON.parse(created.message) as { pane: string }).pane;

    const stringSeen: string[] = [];
    const strSub = started.core.onOutput?.(pane, (chunk) => stringSeen.push(chunk));
    cleanups.push(() => strSub?.dispose());

    const rawFile = join(ptyBytesDir(root), `${pane}.raw`);
    await until(() => existsSync(rawFile) && readFileSync(rawFile).includes(rawNeedle1), 'raw fffe41 persisted to disk');
    const diskFirst = readFileSync(rawFile);
    expect(diskFirst.includes(rawNeedle1)).toBe(true);
    expect(diskFirst.includes(mangledUtf8)).toBe(false);

    // First viewer receives exact raw fffe41 bytes via snapshot.
    const v1Snaps: AttachPtySnapshot[] = [];
    const v1Chunks: AttachPtyBytes[] = [];
    const v1 = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (s) => v1Snaps.push(s),
      onBytes: (c) => v1Chunks.push(c),
    }, { byteStream: true });
    await until(() => v1Snaps.length === 1, 'v1 real-pty snapshot');
    const v1Bytes = Buffer.concat([v1Snaps[0]!.bytes, ...v1Chunks.map(c => c.data)]);
    expect(v1Bytes.includes(rawNeedle1)).toBe(true);
    expect(v1Bytes.includes(mangledUtf8)).toBe(false);
    const resumeOffset = v1Chunks.at(-1)?.endOffset ?? v1Snaps[0]!.offset;
    v1.detach();

    // Trigger second raw emission while disconnected and verify offset-resumed reconnect + string consumer compatibility.
    expect(started.core.input(pane, 'go\n').exitCode).toBe(0);
    await until(() => readFileSync(rawFile).includes(rawNeedle2), 'raw fffe42 persisted to disk');

    const v2Snaps: AttachPtySnapshot[] = [];
    const v2 = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (s) => v2Snaps.push(s),
      onBytes: () => {},
    }, { byteStream: true, afterOffset: resumeOffset });
    cleanups.push(() => v2.detach());

    await until(() => v2Snaps.length === 1, 'v2 offset-resumed real-pty snapshot');
    expect(v2Snaps[0]!.truncated).toBe(false);
    expect(v2Snaps[0]!.fromOffset).toBe(resumeOffset);
    expect(v2Snaps[0]!.bytes.includes(rawNeedle2)).toBe(true);
    expect(v2Snaps[0]!.bytes.includes(mangledUtf8)).toBe(false);
    // Existing string consumer path still receives decoded output cleanly.
    expect(stringSeen.join('')).toContain('B');
  });

  test('delayed frame return after screen capture never drops post-screen bytes from stream', async () => {
    const root = makeStateDir();
    let capturedBeforeEmit = false;
    let delayedResolve: (() => void) | undefined;
    const chunks: Buffer[] = [];
    let strListener: ((data: string) => void) | undefined;
    const emit = (s: string) => {
      chunks.push(Buffer.from(s, 'utf8'));
      strListener?.(s);
    };
    const pty: ElsPty = {
      id: 'pty_delayed_frame',
      isAlive: () => true,
      write: () => {},
      resize: () => {},
      renderScreen: async () => {
        // Capture grid FIRST, then yield while new output arrives BEFORE returning the captured grid.
        const grid = renderGridFromBytes(Buffer.concat(chunks), 80, 24);
        if (!capturedBeforeEmit) {
          capturedBeforeEmit = true;
          await new Promise<void>((resolve) => {
            delayedResolve = resolve;
            // 출처: 내부 문서 `DESKTOP-APP`
            setTimeout(() => {
              emit('ARRIVED-AFTER-CAPTURE\n');
              resolve();
            }, 15);
          });
        }
        return grid;
      },
      onExit: () => {},
      kill: () => {},
      onOutput: (cb) => { strListener = cb; return { dispose: () => { if (strListener === cb) strListener = undefined; } }; },
    };
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => pty });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    cleanups.push(() => started.close());
    const created = started.core.newPane({ ws: 'DELAY', cwd: '/tmp', command: ['sh'] });
    const pane = (JSON.parse(created.message) as { pane: string }).pane;
    emit('BEFORE-CAPTURE\n');

    const snaps: AttachPtySnapshot[] = [];
    const live: AttachPtyBytes[] = [];
    const view = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (s) => snaps.push(s),
      onBytes: (c) => live.push(c),
    }, { byteStream: true });
    cleanups.push(() => view.detach());

    const expectedTotal = () => Buffer.concat(chunks);
    await until(() => snaps.length === 1 && (live.at(-1)?.endOffset ?? snaps[0]!.offset) === expectedTotal().length, 'delayed frame aligned');
    void delayedResolve;
    const reassembled = Buffer.concat([snaps[0]!.bytes, ...live.map(c => c.data)]);
    expect(reassembled.equals(expectedTotal())).toBe(true);
    expect(snaps[0]!.screen).toContain('ARRIVED-AFTER-CAPTURE');
  });

  test('crash-consistent cold reload, write-failure atomicity, and discontinuity resync', () => {
    const dir = join(makeStateDir(), 'bytes');
    const store = createPtyByteStore({ dir, maxBytes: 64 });
    store.append('p_crash', Buffer.from('AAAA'));
    store.append('p_crash', Buffer.from('BBBB'));

    // Case 1: simulated crash after .raw append and before meta update -> exact monotonic recovery.
    appendFileSync(store.rawPath('p_crash'), Buffer.from('CCCC'));
    const recoveredAppend = createPtyByteStore({ dir, maxBytes: 64 });
    const snap1 = recoveredAppend.snapshot('p_crash', 8);
    expect(snap1.truncated).toBe(false);
    expect([snap1.fromOffset, snap1.toOffset]).toEqual([8, 12]);
    expect(snap1.bytes.toString('utf8')).toBe('CCCC');

    // Case 2a: simulated crash after step 2 of 2-phase cap-trim (pending write-ahead meta + replaced .raw) -> exact offset recovery.
    const trimDir = join(makeStateDir(), 'trim');
    const trimStore = createPtyByteStore({ dir: trimDir, maxBytes: 16 });
    trimStore.append('p_trim', Buffer.from('0123456789ABCDEF'));
    const nextWin = Buffer.from('89ABCDEFNEWBYTES');
    const priorMeta = JSON.parse(readFileSync(trimStore.metaPath('p_trim'), 'utf8')) as Record<string, unknown>;
    writeFileSync(trimStore.metaPath('p_trim'), `${JSON.stringify({
      ...priorMeta,
      pending: {
        baseOffset: 8,
        endOffset: 24,
        rawBytes: nextWin.length,
        rawSha256: createHash('sha256').update(nextWin).digest('hex'),
      },
    })}\n`);
    writeFileSync(trimStore.rawPath('p_trim'), nextWin);
    const recoveredPending = createPtyByteStore({ dir: trimDir, maxBytes: 16 });
    const snapPending = recoveredPending.snapshot('p_trim', 16);
    expect(snapPending.truncated).toBe(false);
    expect([snapPending.baseOffset, snapPending.fromOffset, snapPending.toOffset]).toEqual([8, 16, 24]);
    expect(snapPending.bytes.toString('utf8')).toBe('NEWBYTES');

    // Case 2b: unreconcilable external raw corruption fails closed (never fabricates offsets for unverifiable bytes).
    const badDir = join(makeStateDir(), 'corrupt');
    const badStore = createPtyByteStore({ dir: badDir, maxBytes: 16 });
    badStore.append('p_bad', Buffer.from('0123456789ABCDEF'));
    writeFileSync(badStore.rawPath('p_bad'), Buffer.from('CORRUPTED_BYTES!'));
    const recoveredBad = createPtyByteStore({ dir: badDir, maxBytes: 16 });
    const snapBad = recoveredBad.snapshot('p_bad', 16);
    expect(snapBad.truncated).toBe(true);
    expect([snapBad.baseOffset, snapBad.toOffset, snapBad.bytes.length]).toEqual([16, 16, 0]);
    expect(recoveredBad.snapshot('p_bad').truncated).toBe(true);

    // Case 3: disk write failure does not mutate in-memory state, marks discontinuity, and notifies live subscribers.
    const errDir = join(makeStateDir(), 'err');
    const errStore = createPtyByteStore({ dir: errDir, maxBytes: 64 });
    errStore.append('p_err', Buffer.from('FIRST'));
    const discontEvents: string[] = [];
    const discontSub = errStore.subscribeDiscontinuity('p_err', (ev) => discontEvents.push(`${ev.atOffset}:${ev.reason}`));
    const rp = errStore.rawPath('p_err');
    chmodSync(rp, 0o400);
    let threw = false;
    try {
      errStore.append('p_err', Buffer.from('LOST'));
    } catch {
      threw = true;
    } finally {
      chmodSync(rp, 0o600);
    }
    expect(threw).toBe(true);
    expect(discontEvents).toEqual(['5:append-failed']);
    expect(errStore.snapshot('p_err').toOffset).toBe(5);
    expect(errStore.snapshot('p_err').truncated).toBe(true);
    expect(errStore.snapshot('p_err').bytes.toString('utf8')).toBe('FIRST');

    // Next write succeeds, but resuming from pre-failure offset 5 explicitly requires resync (truncated=true),
    // and fresh snapshot() without afterOffset also reports truncated=true.
    errStore.append('p_err', Buffer.from('AFTER'));
    expect(errStore.snapshot('p_err').truncated).toBe(true);
    expect(errStore.snapshot('p_err', 5).truncated).toBe(true);
    expect(errStore.snapshot('p_err', 10).truncated).toBe(false);

    // Case 4: explicit holder-reattach discontinuity forces pre-restart afterOffset to resync while post-restart resumes cleanly.
    errStore.markDiscontinuity('p_err', 'holder-reattach');
    expect(discontEvents).toEqual(['5:append-failed', '10:holder-reattach']);
    discontSub.dispose();
    errStore.append('p_err', Buffer.from('POST'));
    expect(errStore.snapshot('p_err', 10).truncated).toBe(true);
    const postSnap = errStore.snapshot('p_err', 14);
    expect(postSnap.truncated).toBe(false);
    expect(postSnap.bytes.length).toBe(0);
  });

  test('legacy holder without rawOutputSupported never re-encodes UTF-8 into raw log and fires onRawGap discontinuity', async () => {
    const root = makeStateDir();
    const paneId = 'pane_legacy01';
    const sockPath = holderSocketPath(root, paneId);
    mkdirSync(dirname(sockPath), { recursive: true, mode: 0o700 });
    const legacyServer = createServer((conn) => {
      conn.on('data', (buf) => {
        for (const line of buf.toString('utf8').split('\n').filter(Boolean)) {
          const msg = JSON.parse(line) as { op?: string };
          if (msg.op === 'ping') {
            // Legacy pong omits rawOutputSupported.
            conn.write(`${JSON.stringify({ type: 'pong', paneId, ptyId: 'pty_legacy01', pid: process.pid })}\n`);
            conn.write(`${JSON.stringify({ type: 'output', paneId, chunk: '\uFFFD\uFFFDA' })}\n`);
          }
        }
      });
    });
    await new Promise<void>((resolve) => legacyServer.listen(sockPath, resolve));
    cleanups.push(() => new Promise<void>((resolve) => legacyServer.close(() => resolve())));

    const store = createPtyByteStore({ dir: ptyBytesDir(root), maxBytes: 1024 });
    store.append(paneId, Buffer.from('PRE'));
    const pty = connectHolderElsPty(root, paneId, undefined);
    const wrapped = store.wrapPty(paneId, pty);
    cleanups.push(() => wrapped.detach?.());

    const rawSeen: Buffer[] = [];
    const strSeen: string[] = [];
    const gapSeen: string[] = [];
    wrapped.onRawOutput?.((b) => rawSeen.push(b));
    wrapped.onOutput?.((s) => strSeen.push(s));
    wrapped.onRawGap?.((r) => gapSeen.push(r));

    await until(() => strSeen.length === 1 && gapSeen.length === 1, 'legacy holder output and raw gap');
    expect(rawSeen.length).toBe(0);
    expect(gapSeen).toEqual(['legacy-holder-no-raw']);
    // Store did not silently append lossy efbfbdefbfbd41 bytes, and flagged discontinuity at pre-gap offset 3.
    expect(store.snapshot(paneId).bytes.toString('utf8')).toBe('PRE');
    expect(store.snapshot(paneId, 3).truncated).toBe(true);
  });
});
