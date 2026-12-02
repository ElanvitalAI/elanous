// DESKTOP-SHELL-1 input (0.4.3 · 내부 문서 `DESKTOP-APP` §5 1주 — terminal-generated replies,
// keyboard and IME through the desktop/PWA terminal surface) — E4 proof with the real pinned WASM.
//   a. write_pty: the terminal answers the program's queries itself (DSR cursor report, DA1, DECRPM) via
//      libghostty's WRITE_PTY callback, one reply per data event; history (output buffered before the
//      viewer was ready, a replayed snapshot) and read-only viewers answer nothing
//   b. over a real els server: a viewer whose data goes to `attached.input` answers a DSR query the
//      program sends, and keys (incl. DECCKM), IME composition and bracketed paste reach the PTY as bytes
// Expected values are literal VT bytes, not computed from product code.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhosttyRuntime } from '../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../apps/pwa/src/components/terminal/ghostty/terminal';
import { attachEls } from '../src/els/attach-client.js';
import type { ElsPty } from '../src/els/core.js';
import { elsSocketPath, startElsServer } from '../src/els/server.js';

const runtime = Promise.resolve(GhosttyRuntime.fromBytes(readFileSync(join(import.meta.dir, '..', 'apps', 'pwa', 'public', 'libghostty', 'ghostty-vt.wasm'))));
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

type Listener = (event: Record<string, unknown>) => void;
class FakeElement {
  readonly listeners = new Map<string, Listener[]>();
  readonly children: FakeElement[] = [];
  readonly style: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  className = '';
  value = '';
  readOnly = false;
  width = 0;
  height = 0;
  clientWidth = 0;
  clientHeight = 0;
  constructor(readonly tag: string, readonly ownerDocument: { createElement(tag: string): FakeElement }) {}
  setAttribute(): void {}
  append(...nodes: FakeElement[]): void { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  remove(): void { this.parentElement = null; }
  addEventListener(type: string, fn: Listener): void { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn); }
  removeEventListener(): void {}
  focus(): void {}
  getContext(): unknown { return this.tag === 'canvas' ? { font: '', fillStyle: '', textBaseline: 'top', measureText: () => ({ width: 8 }), setTransform() {}, fillRect() {}, fillText() {} } : null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: parseFloat(this.style.width ?? '0'), height: parseFloat(this.style.height ?? '0') }; }
  fire(type: string, init: Record<string, unknown> = {}): void {
    const event = { type, defaultPrevented: false, preventDefault: () => { event.defaultPrevented = true; }, ...init };
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}
const doc = { createElement: (tag: string): FakeElement => new FakeElement(tag, doc) };
const key = (k: string, code: string) => ({ key: k, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, keyCode: 0 });

async function surface(opts: { cols?: number; rows?: number; disableStdin?: boolean; before?: string } = {}) {
  const term = new GhosttyTerminal({ runtime, cols: opts.cols ?? 20, rows: opts.rows ?? 4, disableStdin: opts.disableStdin ?? false });
  cleanups.push(() => term.dispose());
  const sent: string[] = [];
  term.onData(d => sent.push(d));
  if (opts.before) term.write(opts.before);
  const parent = doc.createElement('div');
  term.open(parent as unknown as HTMLElement);
  await term.whenReady();
  const textarea = parent.children[0]!.children.find(c => c.tag === 'textarea')!;
  return { term, sent, textarea };
}

async function until(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

describe('DESKTOP-SHELL-1 input a — write_pty replies', () => {
  test('DSR, DA1 and DECRPM are answered once each; history and read-only answer nothing', async () => {
    const { term, sent } = await surface({ before: 'old\x1b[6n' });
    expect(sent).toEqual([]); // the buffered query was asked before this viewer existed
    term.write('ab\x1b[6n');
    term.write('\x1b[c\x1b[?2004$p');
    expect(sent).toEqual(['\x1b[1;6R', '\x1b[?62;22c', '\x1b[?2004;2$y']);
    sent.length = 0;
    term.reset('replayed\x1b[6n');
    expect(sent).toEqual([]);
    term.write('\x1b[6n');
    expect(sent).toEqual(['\x1b[1;9R']);

    const ro = await surface({ disableStdin: true });
    ro.term.write('\x1b[6n\x1b[c');
    expect(ro.sent).toEqual([]);
  });
});

function fakePty() {
  let listener: ((data: string) => void) | undefined;
  const writes: string[] = [];
  let paste = false;
  const pty: ElsPty & { bracketedPasteEnabled(): boolean } = {
    // els keeps a viewer's ESC[200~ … ESC[201~ only while the pane program has DECSET 2004 on.
    bracketedPasteEnabled: () => paste,
    id: `pty_${Math.random().toString(16).slice(2)}`,
    isAlive: () => true,
    write: (data: string) => { writes.push(data); },
    resize: () => {},
    renderScreen: async () => '[screen 80x24 scrolled-back=0]\n',
    onExit: () => {},
    kill: () => {},
    onOutput: (cb) => { listener = cb; return { dispose: () => { if (listener === cb) listener = undefined; } }; },
  };
  return { pty, writes, emit: (data: string) => { if (data.includes('\x1b[?2004h')) paste = true; listener?.(data); } };
}

describe('DESKTOP-SHELL-1 input b — over a real els server', () => {
  test('the viewer answers a DSR query and keys, IME and paste reach the PTY as bytes', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'desk-in-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const fake = fakePty();
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    cleanups.push(() => started.close());
    const created = started.core.newPane({ ws: 'DESK', cwd: '/tmp', command: ['sh'] });
    const pane = (JSON.parse(created.message) as { pane: string }).pane;

    const { term, textarea } = await surface({ cols: 20, rows: 4 });
    let snapshots = 0;
    const attached = attachEls(elsSocketPath(root), pane, { cols: 20, rows: 4 }, {
      onFrame: () => {},
      onEnd: () => {},
      onSnapshot: (snap) => { snapshots += 1; term.reset(new TextDecoder().decode(new Uint8Array(snap.bytes))); },
      onBytes: (chunk) => { term.write(new Uint8Array(chunk.data)); },
    }, { byteStream: true, byteAck: true });
    cleanups.push(() => attached.detach());
    term.onData(d => attached.input(d));
    await until(() => snapshots === 1, 'snapshot');

    fake.emit('$ \x1b[6n');
    await until(() => fake.writes.join('') === '\x1b[1;3R', 'DSR reply reaches the PTY');
    textarea.fire('keydown', key('ArrowUp', 'ArrowUp'));
    await until(() => fake.writes.join('').endsWith('\x1b[A'), 'arrow (normal cursor keys)');
    fake.emit('\x1b[?1h\x1b[?2004h');
    await until(() => term.modes.bracketedPasteMode, 'program enabled bracketed paste');
    textarea.fire('keydown', key('ArrowUp', 'ArrowUp'));
    textarea.fire('compositionstart');
    textarea.fire('input', { inputType: 'insertCompositionText', data: 'ㅎ', isComposing: true });
    textarea.fire('compositionend', { data: '한글' });
    textarea.fire('paste', { clipboardData: { getData: () => 'echo 1\necho 2' } });
    textarea.fire('keydown', key('Enter', 'Enter'));
    await until(() => fake.writes.join('').endsWith('\r'), 'enter');
    expect(fake.writes.join('')).toBe('\x1b[1;3R\x1b[A\x1bOA한글\x1b[200~echo 1\recho 2\x1b[201~\r');
  });
});
