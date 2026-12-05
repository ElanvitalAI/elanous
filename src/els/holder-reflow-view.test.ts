// ELS-SCROLLBACK-REFLOW (review #42835 must-fix) — the per-view reflow anchor through the holder: a real holder child PTY
// answers snapshots for two views (plain text, no ANSI) and keeps each view's top line through a resize; the server-side
// holder client caches each view's history address. Expectations are literals (OP rule 11).
import { afterEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectHolderElsPty, holderSocketPath, startHolder, type HolderMessage, type HolderMeta } from './holder.js';
import { createLineDecoder } from './wire.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  const pending = [...cleanups];
  cleanups.length = 0;
  for (const cleanup of pending.reverse()) await cleanup();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(path: string): Promise<Socket> {
  const stop = Date.now() + 15_000;
  for (;;) {
    const socket = await new Promise<Socket | undefined>((resolve) => {
      const s = createConnection(path);
      s.once('connect', () => resolve(s));
      s.once('error', () => { s.destroy(); resolve(undefined); });
    });
    if (socket) return socket;
    if (Date.now() > stop) throw new Error(`holder never answered at ${path}`);
    await sleep(20);
  }
}

type Snapshot = Extract<HolderMessage, { type: 'snapshot' }>;

/** One request, one snapshot reply (the holder answers in order). */
function snapshots(socket: Socket): (request: object) => Promise<Snapshot> {
  const waiting: ((message: Snapshot) => void)[] = [];
  const lines = createLineDecoder((line) => {
    let message: HolderMessage;
    try { message = JSON.parse(line) as HolderMessage; } catch { return; }
    if (message.type === 'snapshot') waiting.shift()?.(message);
  });
  socket.on('data', (chunk: Buffer) => lines.push(chunk));
  return (request) => new Promise((resolve) => { waiting.push(resolve); socket.write(`${JSON.stringify({ op: 'snapshot', ...request })}\n`); });
}

const top = (snapshot: Snapshot): string => snapshot.screen.split('\n')[1] ?? '';

test('through a real holder, two views asking plain snapshots each keep their own top line across a resize', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-reflow-view-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  // Even lines are long (98 cells: 3 rows at 40, 1 row at 120); odd lines are short.
  const text = Array.from({ length: 40 }, (_, i) => i % 2 === 0 ? `L${String(i).padStart(2, '0')} ${'z'.repeat(94)}` : `s${String(i).padStart(2, '0')}`).join('\n') + '\n';
  const holder = await startHolder({ stateRoot: root, paneId: 'lit-reflow-1', cwd: root, title: 'lit-reflow-1',
    command: ['/bin/sh', '-c', 'printf "%s" "$1"; exec cat', 'sh', text], cols: 40, rows: 6, exitGraceMs: 150 });
  cleanups.push(() => holder.close());
  const socket = await connect(holderSocketPath(root, 'lit-reflow-1'));
  cleanups.push(() => { socket.destroy(); });
  const ask = snapshots(socket);
  let live = await ask({});
  for (let n = 0; n < 500 && !live.screen.includes('s39'); n++) { await sleep(20); live = await ask({}); }
  expect(live.screen).toContain('s39');

  // At 40 cols: 80 rows of text + the cursor row; 6 on screen → 75 rows of history (every view starts at the same base).
  const a = await ask({ view: 'view-a' });
  expect(a.view).toBe('view-a');
  expect(a.history).toBe(75);
  expect(a.historyBase).toBe(75);
  const anchorA = 4;                                 // the first row of «L02»
  const anchorB = 52;                                // the first row of «L26»
  expect(top(await ask({ view: 'view-a', anchor: anchorA }))).toBe(`L02 ${'z'.repeat(36)}`);
  expect(top(await ask({ view: 'view-b', anchor: anchorB }))).toBe(`L26 ${'z'.repeat(36)}`);

  socket.write(`${JSON.stringify({ op: 'resize', cols: 120, rows: 6 })}\n`);
  for (let n = 0; n < 500 && (await ask({})).cols !== 120; n++) await sleep(20);
  const wideA = await ask({ view: 'view-a', anchor: anchorA });
  const wideB = await ask({ view: 'view-b', anchor: anchorB });
  expect(wideA.screen.split('\n').slice(1, 3)).toEqual([`L02 ${'z'.repeat(94)}`, 's03']);
  expect(wideB.screen.split('\n').slice(1, 3)).toEqual([`L26 ${'z'.repeat(94)}`, 's27']);
  // Each view's own address space: at 120 cols the text is 40 rows + the cursor row → base 35; view-a moved 2, view-b 26.
  expect(wideA.historyBase).toBe(35);
  expect(wideA.history).toBe(37);
  expect(wideB.history).toBe(61);
}, 30_000);

class FakeSocket extends EventEmitter {
  destroyed = false;
  readonly sent: string[] = [];
  write(line: string) { this.sent.push(line); return true; }
  destroy() { this.destroyed = true; this.emit('close'); return this; }
  receive(message: object) { this.emit('data', Buffer.from(`${JSON.stringify(message)}\n`)); }
}
const meta: HolderMeta = { paneId: 'pane', ptyId: 'generation', pid: 42, cwd: '/', command: ['fake'], title: 'fake', socketPath: '/fake', startedAt: 0, cols: 80, rows: 24 };

test('the holder client sends the view with every snapshot ask (ANSI or not) and keeps each view\'s history address', async () => {
  const socket = new FakeSocket();
  const pty = connectHolderElsPty('/fake', 'pane', meta, () => undefined, (() => socket as unknown as Socket) as never);
  socket.emit('connect');
  socket.receive({ type: 'pong', paneId: 'pane', ptyId: 'generation', pid: 42 });
  const reply = (view: string, history: number, historyBase: number) => socket.receive({ type: 'snapshot', paneId: 'pane', ptyId: 'generation', pid: 42,
    alive: true, cols: 40, rows: 6, exitCode: null, bracketedPaste: false, lastOutputAt: null, screen: 'ok', history, view, historyBase });

  const plain = pty.renderScreen({ anchor: 4, view: 'view-a' });
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ op: 'snapshot', anchor: 4, view: 'view-a' });
  reply('view-a', 37, 35);
  expect(await plain).toBe('ok');
  const ansi = pty.renderScreen({ ansi: true, anchor: 52, view: 'view-b' });
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ op: 'snapshot', ansi: true, anchor: 52, view: 'view-b' });
  reply('view-b', 61, 35);
  await ansi;

  expect(pty.historyLines?.('view-a')).toBe(37);
  expect(pty.historyLines?.('view-b')).toBe(61);
  expect(pty.historyLines?.('view-new')).toBe(35);  // a view the holder has not seen starts at the shared base
  expect(pty.historyLines?.()).toBe(61);            // no view: the last snapshot's address (an older server)
  pty.detach?.();
});
