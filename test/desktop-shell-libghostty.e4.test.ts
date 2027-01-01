// DESKTOP-SHELL-1 slice 2 (0.4.3 · 내부 문서 `DESKTOP-APP` §5 1주 scenes 1·2·3·5) — E4 proof.
//
// The real pinned libghostty-vt WASM (apps/pwa/public/libghostty, built by
// scripts/libghostty-wasm/build.sh) is fed by a real els server over its Unix socket:
//   1. vendored artifact = the reproducible build record (sha256 · VERSION · ABI library_version)
//   2. literal bytes (colour · bold · inverse · Korean wide char · alternate screen) → literal cell grid,
//      and the Canvas frame draws exactly those cells
//   3. a viewer that detaches and re-attaches rebuilds the same grid from one `pty-snapshot`, then
//      only later bytes follow (offsets contiguous: no duplicate, no gap)
//   5. two viewers share one PTY: both grids equal, a key typed in either reaches the PTY once,
//      and the typing viewer becomes the size owner (els ELS-OP-INPUT-FLICKER semantics)
// Expected values are literals written from the VT spec and the artifact's default palette, not
// computed from product code.
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhosttyRuntime, GhosttyTerminalCore, type GhosttySnapshot } from '../apps/pwa/src/components/terminal/ghostty/core';
import { renderGhosttyFrame, type GhosttyCanvas } from '../apps/pwa/src/components/terminal/ghostty/renderer';
import { attachEls } from '../src/els/attach-client.js';
import type { ElsPty } from '../src/els/core.js';
import { elsSocketPath, startElsServer } from '../src/els/server.js';

const ASSET_DIR = join(import.meta.dir, '..', 'apps', 'pwa', 'public', 'libghostty');
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

let runtime: GhosttyRuntime | undefined;
const rt = (): GhosttyRuntime => (runtime ??= GhosttyRuntime.fromBytes(readFileSync(join(ASSET_DIR, 'ghostty-vt.wasm'))));
const term = (cols: number, rows: number): GhosttyTerminalCore => {
  const t = new GhosttyTerminalCore(rt(), cols, rows);
  cleanups.push(() => t.dispose());
  return t;
};
const texts = (s: GhosttySnapshot): string[] => s.rowData.map(r => r.text);

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

describe('DESKTOP-SHELL-1 scene 1 — vendored artifact is the reproducible build', () => {
  test('sha256, VERSION and the ABI library_version match the BUILD_RECORD', () => {
    const wasm = readFileSync(join(ASSET_DIR, 'ghostty-vt.wasm'));
    // BUILD_RECORD revision=573c4a21e02311ae87844af26b6a7a179f82858e (minim5 2026-12-01 and 2026-12-02, identical)
    expect(createHash('sha256').update(wasm).digest('hex')).toBe('7d59a33218ebf85d4b1e6264e66e3a7801b631fd4d8a59a6377ad885f4f83817');
    expect(readFileSync(join(ASSET_DIR, 'VERSION'), 'utf8').trim()).toBe('1.0.2');
    expect(rt().version).toBe('1.0.2');
    expect(readFileSync(join(ASSET_DIR, 'LICENSE.ghostty'), 'utf8')).toContain('MIT License');
  });
});

describe('DESKTOP-SHELL-1 scene 2 — literal bytes render a literal grid', () => {
  test('colour, bold, inverse, wide Korean, alternate screen enter/exit, resize, reset', () => {
    const t = term(12, 4);
    t.write('\x1b[31mR\x1b[0m\x1b[1mB\x1b[0m한x\r\n\x1b[7mI\x1b[0m\x1b[42mG\x1b[0m');
    const s = t.snapshot();
    expect([s.cols, s.rows]).toEqual([12, 4]);
    expect(texts(s)).toEqual(['RB한x', 'IG', '', '']);
    expect([s.cursorX, s.cursorY, s.alternateScreen]).toEqual([2, 1, false]);
    const row0 = s.rowData[0]!.cells;
    expect(row0[0]).toMatchObject({ text: 'R', wide: 0, bold: false, foreground: { r: 204, g: 102, b: 102 } });
    expect(row0[1]).toMatchObject({ text: 'B', wide: 0, bold: true, foreground: { r: 255, g: 255, b: 255 } });
    expect(row0[2]).toMatchObject({ text: '한', wide: 1 });
    expect(row0[3]).toMatchObject({ text: '', wide: 2 });
    expect(row0[4]).toMatchObject({ text: 'x', wide: 0 });
    const row1 = s.rowData[1]!.cells;
    expect(row1[0]).toMatchObject({ text: 'I', inverse: true, foreground: { r: 0, g: 0, b: 0 }, background: { r: 255, g: 255, b: 255 } });
    expect(row1[1]).toMatchObject({ text: 'G', background: { r: 181, g: 189, b: 104 } });

    t.write('\x1b[?1049hALT');
    const alt = t.snapshot();
    expect(alt.alternateScreen).toBe(true);
    expect(texts(alt)).toEqual(['', '  ALT', '', '']);
    t.write('\x1b[?1049l');
    const back = t.snapshot();
    expect(back.alternateScreen).toBe(false);
    expect(texts(back)).toEqual(['RB한x', 'IG', '', '']);

    t.resize(6, 2);
    expect([t.snapshot().cols, t.snapshot().rows]).toEqual([6, 2]);
    t.resetAndWrite('again');
    expect(texts(t.snapshot())).toEqual(['again', '']);
  });

  test('a split escape sequence across writes renders like one write', () => {
    const a = term(10, 2);
    a.write('\x1b[3'); a.write('1mZ');
    const b = term(10, 2);
    b.write('\x1b[31mZ');
    expect(a.snapshot().rowData[0]!.cells[0]).toEqual(b.snapshot().rowData[0]!.cells[0]!);
  });

  test('the Canvas frame draws exactly the snapshot cells (one column per narrow, two per wide)', () => {
    const t = term(6, 2);
    t.write('\x1b[1;42mA\x1b[0m한');
    const calls: string[] = [];
    const ctx: GhosttyCanvas = {
      fillStyle: '', font: '', textBaseline: 'alphabetic',
      fillRect: (x, y, w, h) => { calls.push(`rect ${String(ctx.fillStyle)} ${x},${y},${w},${h}`); },
      fillText: (text, x, y) => { calls.push(`text ${ctx.font} ${String(ctx.fillStyle)} ${text} ${x},${y}`); },
    };
    renderGhosttyFrame(ctx, t.snapshot(), { cellWidth: 10, cellHeight: 20, fontFamily: 'mono', fontSize: 16, baseline: 16 });
    expect(calls).toEqual([
      'rect rgb(0,0,0) 0,0,60,40',
      'rect rgb(181,189,104) 0,0,10,20',
      'text bold 16px mono rgb(255,255,255) A 0,16',
      'text 16px mono rgb(255,255,255) 한 10,16',
      'rect rgb(255,255,255) 30,18,10,2',
    ]);
  });
});

function fakePty() {
  let listener: ((data: string) => void) | undefined;
  const writes: string[] = [];
  const resizes: Array<[number, number]> = [];
  const pty: ElsPty = {
    id: `pty_${Math.random().toString(16).slice(2)}`,
    isAlive: () => true,
    write: (data: string) => { writes.push(data); },
    resize: (cols: number, rows: number) => { resizes.push([cols, rows]); },
    renderScreen: async () => '[screen 80x24 scrolled-back=0]\n',
    onExit: () => {},
    kill: () => {},
    onOutput: (cb) => { listener = cb; return { dispose: () => { if (listener === cb) listener = undefined; } }; },
  };
  return { pty, writes, resizes, emit: (data: string) => listener?.(data) };
}

async function bootPane() {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'desk-lgh-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakePty();
  const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
  if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
  cleanups.push(() => started.close());
  const created = started.core.newPane({ ws: 'DESK', cwd: '/tmp', command: ['sh'] });
  expect(created.exitCode).toBe(0);
  const pane = (JSON.parse(created.message) as { pane: string }).pane;
  return { socketPath: elsSocketPath(root), pane, fake };
}

/** A libghostty viewer on an els pane: snapshot → reset+replay, bytes → write, ACK every chunk. */
function viewer(socketPath: string, pane: string, cols: number, rows: number) {
  const core = term(cols, rows);
  const state = { snapshots: 0, chunks: [] as Array<{ offset: number; endOffset: number }>, lastOffset: -1 };
  const attached = attachEls(socketPath, pane, { cols, rows }, {
    onFrame: () => {},
    onEnd: () => {},
    onSnapshot: (snap) => { state.snapshots += 1; core.resetAndWrite(new Uint8Array(snap.bytes)); state.lastOffset = snap.offset; },
    onBytes: (chunk) => { state.chunks.push({ offset: chunk.offset, endOffset: chunk.endOffset }); core.write(new Uint8Array(chunk.data)); state.lastOffset = chunk.endOffset; },
  }, { byteStream: true, byteAck: true });
  cleanups.push(() => attached.detach());
  return { core, state, attached };
}

describe('DESKTOP-SHELL-1 scene 3 — snapshot on re-attach rebuilds the same grid', () => {
  test('detach, more output, re-attach: one snapshot gives the same grid, later bytes follow without gaps', async () => {
    const { socketPath, pane, fake } = await bootPane();
    const first = viewer(socketPath, pane, 20, 4);
    await until(() => first.state.snapshots === 1, 'first snapshot');
    fake.emit('\x1b[32mok\x1b[0m one\r\n');
    await until(() => texts(first.core.snapshot())[0] === 'ok one', 'first viewer sees output');
    first.attached.detach();
    fake.emit('two 한글\r\n');
    const second = viewer(socketPath, pane, 20, 4);
    await until(() => second.state.snapshots === 1, 'second snapshot');
    expect(texts(second.core.snapshot()).slice(0, 2)).toEqual(['ok one', 'two 한글']);
    expect(second.core.snapshot().rowData[0]!.cells[0]!.foreground).toEqual({ r: 181, g: 189, b: 104 });
    const snapshotEnd = second.state.lastOffset;
    fake.emit('three');
    await until(() => texts(second.core.snapshot())[2] === 'three', 'later bytes after snapshot');
    expect(second.state.snapshots).toBe(1);
    expect(second.state.chunks[0]!.offset).toBe(snapshotEnd);
    for (let i = 1; i < second.state.chunks.length; i++) expect(second.state.chunks[i]!.offset).toBe(second.state.chunks[i - 1]!.endOffset);
  });
});

describe('DESKTOP-SHELL-1 scene 5 — two viewers share one PTY', () => {
  test('desktop and PWA viewers render the same grid, input from either reaches the PTY once, typing viewer owns the size', async () => {
    const { socketPath, pane, fake } = await bootPane();
    const desktop = viewer(socketPath, pane, 30, 6);
    const pwa = viewer(socketPath, pane, 20, 5);
    await until(() => desktop.state.snapshots === 1 && pwa.state.snapshots === 1, 'both attached');
    fake.emit('$ \x1b[1mready\x1b[0m\r\n');
    await until(() => texts(desktop.core.snapshot())[0] === '$ ready' && texts(pwa.core.snapshot())[0] === '$ ready', 'both see output');
    expect(desktop.core.snapshot().rowData[0]!.cells[2]).toEqual(pwa.core.snapshot().rowData[0]!.cells[2]!);

    pwa.attached.input('ls');
    await until(() => fake.writes.join('') === 'ls', 'pwa key reaches the pty');
    await until(() => fake.resizes.some(([c, r]) => c === 20 && r === 5), 'typing viewer becomes size owner');
    desktop.attached.input('\r');
    await until(() => fake.writes.join('') === 'ls\r', 'desktop key reaches the pty once');
    await until(() => fake.resizes.at(-1)?.[0] === 30 && fake.resizes.at(-1)?.[1] === 6, 'size follows the typing viewer');
    fake.emit('ls\r\nfile.txt\r\n');
    await until(() => texts(desktop.core.snapshot()).includes('file.txt') && texts(pwa.core.snapshot()).includes('file.txt'), 'echo on both');
  });
});
