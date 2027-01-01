// DESKTOP-SHELL-1 scene 7 (0.4.3 · 내부 문서 `DESKTOP-APP` §5 1주 #7) — E4 proof.
//
// The PWA /term surface (XtermView · PtyLiveView · TuiMirrorView) now draws with the real pinned
// libghostty-vt WASM through apps/pwa/src/components/terminal/ghostty/terminal.ts. Here that surface
// runs on a minimal recording DOM with the real WASM:
//   a. output written before the WASM is ready is buffered, then the grid and the xterm-shaped buffer
//      (the PWA scenario hook reads `buffer.active.getLine(row).translateToString()`) show it
//   b. keys go through libghostty's key encoder (DECCKM switches ↑ from CSI A to SS3 A), text and IME
//      composition results are sent as typed, paste honours bracketed-paste mode
//   c. mouse reports follow the mode the program enabled (SGR 1006), wheel scrolls the scrollback on
//      the primary screen and becomes cursor keys on the alternate screen; read-only sends nothing
//   d. fit() sizes the grid from the container and reports the new size once
//   e. dependency diff: no `@xterm/*` package in the PWA and no source import of it (scene 7)
// Expected values are literal VT bytes, not computed from product code.
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GhosttyRuntime } from '../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../apps/pwa/src/components/terminal/ghostty/terminal';

const PWA = join(import.meta.dir, '..', 'apps', 'pwa');
const runtime = Promise.resolve(GhosttyRuntime.fromBytes(readFileSync(join(PWA, 'public', 'libghostty', 'ghostty-vt.wasm'))));

type Listener = (event: Record<string, unknown>) => void;

class FakeElement {
  readonly listeners = new Map<string, Listener[]>();
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  className = '';
  value = '';
  selectionStart = 0;
  selectionEnd = 0;
  private compStart = 0;
  readOnly = false;
  width = 0;
  height = 0;
  clientWidth = 0;
  clientHeight = 0;
  focused = 0;
  constructor(readonly tag: string, readonly ownerDocument: FakeDocument) {}
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  append(...nodes: FakeElement[]): void { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  remove(): void { if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; }
  addEventListener(type: string, fn: Listener): void { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn); }
  removeEventListener(type: string, fn: Listener): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== fn)); }
  focus(): void { this.focused += 1; }
  getContext(): unknown {
    return this.tag === 'canvas'
      ? { font: '', fillStyle: '', textBaseline: 'top', measureText: () => ({ width: 8 }), setTransform() {}, fillRect() {}, fillText() {} }
      : null;
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: parseFloat(this.style.width ?? '0'), height: parseFloat(this.style.height ?? '0') };
  }
  fire(type: string, init: Record<string, unknown> = {}): { prevented: boolean } {
    if (type === 'compositionstart') {
      this.compStart = this.selectionStart;
    } else if (type === 'input' && init.inputType === 'insertText' && !init.isComposing) {
      this.value += String(init.data ?? '');
      this.selectionStart = this.selectionEnd = this.value.length;
    } else if (type === 'input' && init.isComposing) {
      this.value = this.value.slice(0, this.compStart) + String(init.data ?? '');
      this.selectionStart = this.selectionEnd = this.value.length;
    } else if (type === 'compositionend') {
      this.value = this.value.slice(0, this.compStart) + String(init.data ?? '');
      this.selectionStart = this.selectionEnd = this.value.length;
    }
    const state = { prevented: false };
    const event = { type, defaultPrevented: false, preventDefault: () => { state.prevented = true; event.defaultPrevented = true; }, ...init };
    for (const fn of [...(this.ownerDocument.listeners.get(type) ?? [])]) fn(event);
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    return state;
  }
}

class FakeDocument {
  readonly listeners = new Map<string, Listener[]>();
  readonly body: FakeElement;
  constructor() { this.body = new FakeElement('body', this); }
  createElement(tag: string): FakeElement { return new FakeElement(tag, this); }
  addEventListener(type: string, fn: Listener): void { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn); }
  removeEventListener(type: string, fn: Listener): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== fn)); }
}

const key = (k: string, code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) =>
  ({ key: k, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, keyCode: 0, ...mods });

async function mount(opts: { cols?: number; rows?: number; disableStdin?: boolean } = {}) {
  const doc = new FakeDocument();
  const parent = doc.createElement('div');
  const term = new GhosttyTerminal({ runtime, cols: opts.cols ?? 20, rows: opts.rows ?? 5, disableStdin: opts.disableStdin ?? false, fontSize: 10 });
  const sent: string[] = [];
  term.onData(d => sent.push(d));
  term.open(parent as unknown as HTMLElement);
  await term.whenReady();
  const host = parent.children[0]!;
  const canvas = host.children.find(c => c.tag === 'canvas')!;
  const textarea = host.children.find(c => c.tag === 'textarea')!;
  return { term, sent, parent, host, canvas, textarea };
}

describe('DESKTOP-SHELL-1 scene 7 — /term surface on libghostty-vt', () => {
  test('a. buffered output, grid and the xterm-shaped buffer', async () => {
    const doc = new FakeDocument();
    const term = new GhosttyTerminal({ runtime, cols: 10, rows: 3 });
    term.write('hi\r\n');
    term.write('\x1b[1m한글\x1b[0m');
    term.open(doc.createElement('div') as unknown as HTMLElement);
    await term.whenReady();
    const snap = term.snapshot()!;
    expect(snap.rowData.map(r => r.text)).toEqual(['hi', '한글', '']);
    expect(snap.rowData[1]!.cells[0]).toMatchObject({ text: '한', wide: 1, bold: true });
    expect(term.buffer.active.type).toBe('normal');
    expect(term.buffer.active.getLine(term.buffer.active.viewportY + 1)?.translateToString()).toBe('한글');
    term.write('\x1b[?1049h');
    expect(term.buffer.active.type).toBe('alternate');
    term.dispose();
  });

  test('b. keys via the libghostty encoder, text and IME as typed, bracketed paste', async () => {
    const { term, sent, textarea } = await mount();
    textarea.fire('keydown', key('ArrowUp', 'ArrowUp'));
    term.write('\x1b[?1h'); // DECCKM on: cursor keys become SS3
    textarea.fire('keydown', key('ArrowUp', 'ArrowUp'));
    textarea.fire('keydown', key('c', 'KeyC', { ctrlKey: true }));
    textarea.fire('keydown', key('x', 'KeyX', { altKey: true }));
    textarea.fire('keydown', key('Backspace', 'Backspace'));
    textarea.fire('keydown', key('Enter', 'Enter'));
    const plain = textarea.fire('keydown', key('a', 'KeyA'));
    expect(plain.prevented).toBe(false); // left to the input event
    textarea.fire('input', { inputType: 'insertText', data: 'a', isComposing: false });
    textarea.fire('compositionstart');
    textarea.fire('keydown', { ...key('Process', 'KeyG'), isComposing: true, keyCode: 229 });
    textarea.fire('input', { inputType: 'insertCompositionText', data: 'ㅎ', isComposing: true });
    textarea.fire('compositionend', { data: '한' });
    expect(sent).toEqual(['\x1b[A', '\x1bOA', '\x03', '\x1bx', '\x7f', '\r', 'a', '한']);
    sent.length = 0;
    const paste = (text: string) => textarea.fire('paste', { clipboardData: { getData: () => text } });
    paste('a\nb');
    term.write('\x1b[?2004h');
    paste('a\r\nb');
    expect(sent).toEqual(['a\rb', '\x1b[200~a\rb\x1b[201~']);
    term.dispose();
  });

  test('c. mouse reports, wheel scrollback / alternate scroll, read-only sends nothing', async () => {
    const { term, sent, host, canvas } = await mount({ cols: 20, rows: 5 });
    // canvas is 20 cols × 8px wide, 5 rows × 12px tall (measureText 8 · fontSize 10 → 12px rows)
    expect([canvas.style.width, canvas.style.height]).toEqual(['160px', '60px']);
    expect(term.modes.mouseTrackingMode).toBe('none');
    term.write('\x1b[?1000h\x1b[?1006h');
    expect(term.modes.mouseTrackingMode).toBe('vt200');
    host.fire('mousedown', { button: 0, clientX: 17, clientY: 13, shiftKey: false, altKey: false, ctrlKey: false });
    host.fire('mouseup', { button: 0, clientX: 17, clientY: 13, shiftKey: false, altKey: false, ctrlKey: false });
    host.fire('wheel', { deltaY: -12, clientX: 0, clientY: 0, ctrlKey: false, metaKey: false });
    expect(sent).toEqual(['\x1b[<0;3;2M', '\x1b[<0;3;2m', '\x1b[<64;1;1M']);
    sent.length = 0;
    term.write('\x1b[?1000l\x1b[?1006l');
    for (let i = 0; i < 12; i += 1) term.write(`line${i}\r\n`);
    const live = term.buffer.active.viewportY;
    host.fire('wheel', { deltaY: -24, clientX: 0, clientY: 0, ctrlKey: false, metaKey: false });
    expect(term.buffer.active.viewportY).toBe(live - 2);
    expect(sent).toEqual([]);
    term.write('\x1b[?1049h');
    host.fire('wheel', { deltaY: 12, clientX: 0, clientY: 0, ctrlKey: false, metaKey: false });
    expect(sent).toEqual(['\x1b[B']);
    term.dispose();

    const ro = await mount({ disableStdin: true });
    ro.term.write('\x1b[?1000h');
    ro.textarea.fire('keydown', key('ArrowUp', 'ArrowUp'));
    ro.textarea.fire('input', { inputType: 'insertText', data: 'a', isComposing: false });
    ro.host.fire('mousedown', { button: 0, clientX: 1, clientY: 1 });
    expect(ro.sent).toEqual([]);
    expect(ro.textarea.readOnly).toBe(true);
    ro.term.dispose();
  });

  test('d. fit() takes the container box and reports the new size once', async () => {
    const { term, parent } = await mount({ cols: 20, rows: 5 });
    const sizes: Array<{ cols: number; rows: number }> = [];
    term.onResize(s => sizes.push(s));
    parent.clientWidth = 400; // 400 / 8 = 50 cols
    parent.clientHeight = 120; // 120 / 12 = 10 rows
    term.fit();
    term.fit();
    expect(sizes).toEqual([{ cols: 50, rows: 10 }]);
    expect(term.snapshot()!.cols).toBe(50);
    expect(term.snapshot()!.rows).toBe(10);
    term.dispose();
  });

  test('e. dependency diff — no @xterm/* in the PWA', () => {
    const pkg = JSON.parse(readFileSync(join(PWA, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(n => n.startsWith('@xterm/'))).toEqual([]);
    expect(readFileSync(join(PWA, 'bun.lock'), 'utf8').includes('@xterm/')).toBe(false);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?|css)$/.test(name) && /from ['"]@xterm\/|import\(['"]@xterm\/|require\(['"]@xterm\//.test(readFileSync(path, 'utf8'))) offenders.push(path.slice(PWA.length + 1));
      }
    };
    walk(join(PWA, 'src'));
    expect(offenders).toEqual([]);
  });
});
