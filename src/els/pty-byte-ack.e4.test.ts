// ELS-PTY-BYTE-ACK (0.4.2 · 내부 문서 `DESKTOP-APP` §4.3 & §5-4) — E4 proof test.
// Verifies over the real els Unix socket:
//   1. A slow viewer that never acks still leaves the server's unacknowledged byte window bounded
//      (≤ 8 chunks / ≤ 64 KiB): output stops flowing (held) instead of buffering without bound.
//   2. One `byte-ack` frees the window: parked bytes flow again, no duplicates, no gaps.
//   3. A second byte-stream consumer on the same pane (auto-acking) keeps flowing — one slow
//      viewer does not stall another socket.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { attachEls, type AttachPtyBytes, type AttachPtySnapshot } from './attach-client.js';
import type { ElsPty } from './core.js';
import { startElsServer, elsSocketPath } from './server.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const makeStateDir = (): string => {
  const dir = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-byte-ack-'));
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

function createStatefulFakePty(): { pty: ElsPty; emit: (data: string) => void } {
  let listener: ((data: string) => void) | undefined;
  const pty: ElsPty = {
    id: `pty_${Math.random().toString(16).slice(2)}`,
    isAlive: () => true,
    write: () => {},
    resize: () => {},
    renderScreen: async () => '[screen 80x24 scrolled-back=0]\n',
    onExit: () => {},
    kill: () => {},
    onOutput: (cb) => { listener = cb; return { dispose: () => { if (listener === cb) listener = undefined; } }; },
  };
  return { pty, emit: (data: string) => listener?.(data) };
}

async function bootServerWithPane(): Promise<{ root: string; socketPath: string; pane: string; fake: ReturnType<typeof createStatefulFakePty> }> {
  const root = makeStateDir();
  const fake = createStatefulFakePty();
  const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
  if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
  cleanups.push(() => started.close());
  const created = started.core.newPane({ ws: 'SNAP', cwd: '/tmp', command: ['sh'] });
  expect(created.exitCode).toBe(0);
  const pane = (JSON.parse(created.message) as { pane: string }).pane;
  return { root, socketPath: elsSocketPath(root), pane, fake };
}

type Sink = { bytes: AttachPtyBytes[]; snapshots: AttachPtySnapshot[]; errors: string[]; attached: ReturnType<typeof attachEls> };

function attachSink(socketPath: string, pane: string, opts: { byteAck?: boolean } = {}): Sink {
  const sink: Sink = { bytes: [], snapshots: [], errors: [], attached: undefined as unknown as Sink['attached'] };
  sink.attached = attachEls(
    socketPath,
    pane,
    { cols: 80, rows: 24 },
    {
      onFrame: () => {},
      onEnd: (code, reason) => { if (code !== 0) sink.errors.push(reason); },
      onSnapshot: (snap) => sink.snapshots.push(snap),
      onBytes: (b) => sink.bytes.push(b),
    },
    { byteStream: true, ...opts },
  );
  return sink;
}

type Frame = { type?: string; seq: number; offset: number; endOffset: number; data: string; truncated?: boolean };
function rawSink(socketPath: string, pane: string) {
  const socket = createConnection(socketPath);
  const frames: Frame[] = [];
  let pending = '';
  socket.on('data', (c: Buffer) => {
    pending += c.toString('utf8');
    let i: number;
    while ((i = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, i); pending = pending.slice(i + 1);
      if (line) frames.push(JSON.parse(line));
    }
  });
  const send = (obj: unknown) => socket.write(JSON.stringify(obj) + '\n');
  const token = readFileSync(join(socketPath, '..', 'owner-token'), 'utf8').trim();
  send({ op: 'auth', token, pid: process.pid });
  send({ op: 'attach', pane, cols: 80, rows: 20, byteStream: true, byteAck: true });
  cleanups.push(() => { socket.destroy(); });
  return { frames, send, bytes: () => frames.filter(f => f.type === 'pty-bytes') };
}
const pause = () => new Promise(r => setTimeout(r, 100));

describe('ELS-PTY-BYTE-ACK E4', () => {
  test('bounded window, cumulative ACK, bogus ACK and independent fast consumer', async () => {
    const { socketPath, pane, fake } = await bootServerWithPane();
    const fast = attachSink(socketPath, pane, { byteAck: true });
    cleanups.push(() => fast.attached.detach());
    const slow = rawSink(socketPath, pane);
    await until(() => fast.snapshots.length > 0 && slow.frames.some(f => f.type === 'pty-snapshot'), 'both attached');
    for (let i = 0; i < 30; i++) fake.emit(String.fromCharCode(65 + i % 26).repeat(1024));
    await until(() => slow.bytes().length === 8, 'window full');
    const first = slow.bytes();
    expect(first.reduce((n, f) => n + Buffer.from(f.data, 'base64').length, 0)).toBeLessThanOrEqual(65536);
    slow.send({ op: 'byte-ack', seq: 999999 });
    await pause();
    expect(slow.bytes().length).toBe(8);
    slow.send({ op: 'byte-ack', seq: first[3]!.seq });
    await until(() => slow.bytes().length > 8, 'cumulative ack drains');
    const all = slow.bytes();
    for (let i = 1; i < all.length; i++) expect(all[i]!.offset).toBe(all[i-1]!.endOffset);
    await until(() => fast.bytes.reduce((n, b) => n + b.data.length, 0) === 30 * 1024, 'fast viewer receives all');
    expect(Buffer.concat(fast.bytes.map(b => b.data)).toString()).toBe(Array.from({length: 30}, (_, i) => String.fromCharCode(65 + i % 26).repeat(1024)).join(''));
  });
  test('large output is split within 64 KiB and resumes after acknowledgement', async () => {
    const { socketPath, pane, fake } = await bootServerWithPane();
    const slow = rawSink(socketPath, pane);
    await until(() => slow.frames.some(f => f.type === 'pty-snapshot'), 'attached');
    fake.emit('z'.repeat(150000));
    await until(() => slow.bytes().length === 1, 'first slice');
    expect(Buffer.from(slow.bytes()[0]!.data, 'base64').length).toBe(65536);
    slow.send({ op: 'byte-ack', seq: slow.bytes()[0]!.seq });
    await until(() => slow.bytes().length === 2, 'second slice');
    slow.send({ op: 'byte-ack', seq: slow.bytes()[1]!.seq });
    await until(() => slow.bytes().length === 3, 'last slice');
    expect(Buffer.concat(slow.bytes().map(f => Buffer.from(f.data, 'base64'))).toString()).toBe('z'.repeat(150000));
  });
  test('evicted backlog sends explicit truncated resync and stale ACK cannot free the new window', async () => {
    const { socketPath, pane, fake } = await bootServerWithPane();
    const slow = rawSink(socketPath, pane);
    await until(() => slow.frames.some(f => f.type === 'pty-snapshot'), 'attached');
    fake.emit('a'.repeat(65536));
    await until(() => slow.bytes().length === 1, 'window full');
    const stale = slow.bytes()[0]!.seq;
    fake.emit('b'.repeat(600000));
    slow.send({ op: 'byte-ack', seq: stale });
    await until(() => slow.frames.filter(f => f.type === 'pty-snapshot').length === 2, 'resync');
    expect(slow.frames.filter(f => f.type === 'pty-snapshot')[1]!.truncated).toBe(true);
    fake.emit('c'.repeat(65536));
    await until(() => slow.bytes().length === 2, 'new window');
    fake.emit('d'.repeat(1024));
    slow.send({ op: 'byte-ack', seq: stale });
    await pause();
    expect(slow.bytes().length).toBe(2);
    slow.send({ op: 'byte-ack', seq: slow.bytes()[1]!.seq });
    await until(() => slow.bytes().length === 3, 'new ACK drains');
  });
});
