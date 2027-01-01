// TERM-IME-HANGUL (0.4.3 · 대표 12-02 «한글 입력 문제는 없나요?») — Korean IME edges on the libghostty /term
// surface (apps/pwa/src/components/terminal/ghostty/terminal.ts), with the real pinned WASM.
//   a. the composing syllable (ㅎ → 하 → 한) is visible over the cursor cell, two columns wide, and hides on commit
//   b. Enter / arrows / Esc that end a composition send the syllable once and then the key, in every
//      browser order: Chrome (keydown 229 → compositionend → keydown 13), Safari (compositionend → keydown
//      229 with isComposing=false → default line break), Firefox (keydown 13 with isComposing=true first)
//   c. Backspace inside a composition deletes jamo only (nothing reaches the PTY); continuous syllables,
//      Shift double consonants, spaces and mixed Latin keep their order; a multi-line Korean paste is CRs
//   d. wide characters: line-end wrap, cursor column, and the cursor bar spans both columns of a wide cell
// Event orders follow the browser traces measured in Chromium (CDP Input.imeSetComposition) and the
// documented Safari/Firefox orders. Expected values are literal bytes, not computed from product code.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GhosttyRuntime } from '../apps/pwa/src/components/terminal/ghostty/core';
import { cellWidthOf, imeKeyDisposition } from '../apps/pwa/src/components/terminal/ghostty/input';
import { renderGhosttyFrame } from '../apps/pwa/src/components/terminal/ghostty/renderer';
import { GhosttyTerminal } from '../apps/pwa/src/components/terminal/ghostty/terminal';

const runtime = Promise.resolve(GhosttyRuntime.fromBytes(readFileSync(join(import.meta.dir, '..', 'apps', 'pwa', 'public', 'libghostty', 'ghostty-vt.wasm'))));

type Listener = (event: Record<string, unknown>) => void;
class FakeElement {
  readonly listeners = new Map<string, Listener[]>();
  readonly children: FakeElement[] = [];
  readonly style: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  className = '';
  textContent = '';
  value = '';
  private compositionBase = '';
  readOnly = false;
  width = 0;
  height = 0;
  clientWidth = 0;
  clientHeight = 0;
  constructor(readonly tag: string, readonly ownerDocument: { createElement(tag: string): FakeElement; readonly body: FakeElement }) {}
  setAttribute(): void {}
  append(...nodes: FakeElement[]): void { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  remove(): void { this.parentElement = null; }
  addEventListener(type: string, fn: Listener): void { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn); }
  removeEventListener(): void {}
  focus(): void {}
  getContext(): unknown { return this.tag === 'canvas' ? { font: '', fillStyle: '', textBaseline: 'top', measureText: () => ({ width: 8 }), setTransform() {},
    fillRect: (x: number, y: number, w: number, h: number) => { if (y === 0 && x === 0 && h > 12) this.drawn = []; this.bars.push([x, y, w, h].join(',')); },
    fillText: (text: string, x: number, y: number) => { this.drawn.push({ text, x, y }); } } : null; }
  /** The letters of the last frame, and where each stands. */
  drawn: { text: string; x: number; y: number }[] = [];
  bars: string[] = [];
  getBoundingClientRect() { return { left: 0, top: 0, width: parseFloat(this.style.width ?? '0'), height: parseFloat(this.style.height ?? '0') }; }
  fire(type: string, init: Record<string, unknown> = {}): { prevented: boolean } {
    // A browser updates the textarea before firing an input event, including IME replacements.
    if (type === 'compositionstart') this.compositionBase = this.value;
    if (type === 'input' && init.isComposing && (init.inputType === 'insertCompositionText' || init.inputType === 'deleteCompositionText')) this.value = this.compositionBase + String(init.data ?? '');
    if (type === 'input' && !init.isComposing && init.inputType === 'insertText') this.value += String(init.data ?? '');
    const state = { prevented: false };
    const event = { type, defaultPrevented: false, preventDefault: () => { state.prevented = true; event.defaultPrevented = true; }, ...init };
    for (const fn of this.listeners.get(type) ?? []) fn(event);
    return state;
  }
}
const doc = { createElement: (tag: string): FakeElement => new FakeElement(tag, doc), get body(): FakeElement { return body; } };
const body: FakeElement = new FakeElement('body', doc);

/** keydown init: key · code · keyCode · isComposing (all modifiers off unless given). */
const kd = (k: string, code: string, keyCode: number, isComposing: boolean, mods: Record<string, boolean> = {}) =>
  ({ key: k, code, keyCode, isComposing, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

async function surface() {
  const term = new GhosttyTerminal({ runtime, cols: 20, rows: 4, fontSize: 10 });
  const sent: string[] = [];
  term.onData(d => sent.push(d));
  const parent = doc.createElement('div');
  term.open(parent as unknown as HTMLElement);
  await term.whenReady();
  const host = parent.children[0]!;
  const textarea = host.children.find(c => c.tag === 'textarea')!;
  const canvas = host.children.find(c => c.tag === 'canvas')!;
  /** The next frame, as a person sees it: every letter with its place. */
  const frame = async () => { await new Promise(resolve => setTimeout(resolve, 40)); return canvas.drawn.filter(d => d.text.trim()).map(d => `${d.text}@${d.x},${d.y}`); };
  /** One composing step: the IME's 229 keydown, then compositionupdate + its input event. */
  const compose = (text: string) => {
    textarea.fire('keydown', kd('Process', 'KeyG', 229, true));
    textarea.fire('compositionupdate', { data: text });
    textarea.fire('input', { inputType: 'insertCompositionText', data: text, isComposing: true });
  };
  const start = () => { textarea.fire('keydown', kd('Process', 'KeyG', 229, false)); textarea.fire('compositionstart', { data: '' }); };
  return { term, sent, textarea, canvas, frame, compose, start };
}

describe('TERM-IME-HANGUL a — the composing syllable is visible at the cursor', () => {
  test('ㅎ → 하 → 한 shows over the cursor cell (2 columns), stays in place when it is finished, follows the cursor', async () => {
    const { term, sent, textarea, canvas, frame, compose, start } = await surface();
    term.write('ls '); // the shell echoed «ls »: cursor at column 3 (cell 8px wide, 12px tall)
    start();
    expect(await frame()).toEqual(['l@0,9.5', 's@8,9.5']);
    canvas.bars = [];
    compose('ㅎ');
    expect(await frame()).toEqual(['l@0,9.5', 's@8,9.5', 'ㅎ@27.4,9.5']);
    expect(canvas.bars).toContain('24,0,16,12'); // two columns are covered
    compose('하');
    compose('한');
    const composing = await frame();
    expect(composing).toEqual(['l@0,9.5', 's@8,9.5', '한@27.4,9.5']);
    expect(sent).toEqual([]); // nothing reaches the PTY while composing
    textarea.fire('compositionend', { data: '한' });
    expect(sent).toEqual(['한']);
    expect(await frame()).toEqual(['l@0,9.5', 's@8,9.5']);
    term.write('한'); // echo: cursor now at column 5
    expect(await frame()).toEqual(composing); // the finished syllable stands exactly where the composing one stood
    start();
    compose('ㄱ');
    expect(await frame()).toEqual([...composing, 'ㄱ@43.4,9.5']);
    term.write('\r\n$ '); // output moved the cursor while composing: the letter follows on the next frame
    expect(await frame()).toContain('ㄱ@19.4,21.5');
    term.dispose();
  });
});

describe('TERM-IME-HANGUL b — keys that end a composition', () => {
  test('Chrome order: keydown Enter(229) → compositionend → keydown Enter(13)', async () => {
    const { term, sent, textarea, compose, start } = await surface();
    start(); compose('ㅎ'); compose('하'); compose('한');
    textarea.fire('keydown', kd('Enter', 'Enter', 229, true));
    textarea.fire('compositionend', { data: '한' });
    textarea.fire('keydown', kd('Enter', 'Enter', 13, false));
    expect(sent.join('')).toBe('한\r');
    term.dispose();
  });

  test('Safari order: compositionend → keydown Enter(229, isComposing=false) → line break input, Enter once', async () => {
    const { term, sent, textarea, compose, start } = await surface();
    start(); compose('한');
    textarea.fire('compositionend', { data: '한' });
    const enter = textarea.fire('keydown', kd('Enter', 'Enter', 229, false));
    expect(enter.prevented).toBe(true);
    textarea.fire('input', { inputType: 'insertLineBreak', data: null, isComposing: false }); // default action, if the IME inserted it anyway
    textarea.fire('keyup', kd('Enter', 'Enter', 13, false));
    expect(sent.join('')).toBe('한\r');
    term.dispose();
  });

  test('Safari order: arrow / Esc / Tab with keyCode 229 after compositionend are not lost', async () => {
    const { term, sent, textarea, compose, start } = await surface();
    start(); compose('한');
    textarea.fire('compositionend', { data: '한' });
    textarea.fire('keydown', kd('ArrowLeft', 'ArrowLeft', 229, false));
    start(); compose('글');
    textarea.fire('compositionend', { data: '글' });
    textarea.fire('keydown', kd('Escape', 'Escape', 229, false));
    start(); compose('ㄱ');
    textarea.fire('compositionend', { data: 'ㄱ' });
    textarea.fire('keydown', kd('Tab', 'Tab', 229, false));
    expect(sent.join('')).toBe('한\x1b[D글\x1bㄱ\t');
    term.dispose();
  });

  test('Firefox order: keydown Enter(13, isComposing=true) before compositionend sends 한 then CR, once', async () => {
    const { term, sent, textarea, compose, start } = await surface();
    start(); compose('ㅎ'); compose('하'); compose('한');
    textarea.fire('keydown', kd('Enter', 'Enter', 13, true));
    textarea.fire('compositionend', { data: '한' });
    expect(sent.join('')).toBe('한\r');
    sent.length = 0;
    start(); compose('글');
    textarea.fire('keydown', kd('ArrowRight', 'ArrowRight', 39, true));
    textarea.fire('compositionupdate', { data: '글자' }); // the same composition went on after the key
    textarea.fire('compositionend', { data: '글자' });
    expect(sent.join('')).toBe('글\x1b[C자');
    term.dispose();
  });
});

describe('TERM-IME-HANGUL c — jamo Backspace, fast typing, Shift, mixed text, paste', () => {
  test('Backspace inside a composition never reaches the PTY; emptying it sends nothing', async () => {
    const { term, sent, textarea, compose, start } = await surface();
    textarea.fire('keydown', kd('a', 'KeyA', 65, false));
    textarea.fire('input', { inputType: 'insertText', data: 'a', isComposing: false });
    start(); compose('ㅎ'); compose('하'); compose('한');
    for (const left of ['하', 'ㅎ', '']) {
      const bs = textarea.fire('keydown', kd('Backspace', 'Backspace', 229, true));
      expect(bs.prevented).toBe(false);
      textarea.fire('compositionupdate', { data: left });
      textarea.fire('input', { inputType: left ? 'insertCompositionText' : 'deleteCompositionText', data: left || null, isComposing: true });
    }
    textarea.fire('compositionend', { data: '' });
    textarea.fire('keydown', kd('Backspace', 'Backspace', 229, false)); // Safari: the IME's own Backspace, after compositionend
    expect(sent).toEqual(['a']);
    term.dispose();
  });

  test('안녕 하세요 — commit-on-next-syllable, Space, Shift double consonant (있), mixed Latin', async () => {
    const { term, sent, textarea, compose, start } = await surface();
    for (const ch of ['l', 's', ' ']) {
      textarea.fire('keydown', kd(ch, ch === ' ' ? 'Space' : `Key${ch.toUpperCase()}`, ch.charCodeAt(0), false));
      textarea.fire('input', { inputType: 'insertText', data: ch, isComposing: false });
    }
    start(); compose('ㅇ'); compose('아'); compose('안');
    textarea.fire('keydown', kd('Process', 'KeyS', 229, true));
    textarea.fire('compositionend', { data: '안' }); // ㄴ starts the next syllable
    start(); compose('ㄴ'); compose('녀'); compose('녕');
    textarea.fire('keydown', kd('Process', 'Space', 229, true));
    textarea.fire('compositionend', { data: '녕' });
    textarea.fire('input', { inputType: 'insertText', data: ' ', isComposing: false });
    for (const syl of [['ㅎ', '하'], ['ㅅ', '세'], ['ㅇ', '요']]) {
      start();
      for (const s of syl) compose(s);
      textarea.fire('compositionend', { data: syl[1] });
    }
    start(); compose('ㅇ'); compose('이');
    textarea.fire('keydown', kd('Shift', 'ShiftLeft', 16, true, { shiftKey: true }));
    compose('있');
    textarea.fire('compositionend', { data: '있' });
    textarea.fire('keydown', kd('-', 'Minus', 189, false));
    textarea.fire('input', { inputType: 'insertText', data: '-', isComposing: false });
    expect(sent.join('')).toBe('ls 안녕 하세요있-');
    term.dispose();
  });

  test('a multi-line Korean paste arrives as CR-separated text (bracketed when the program asked)', async () => {
    const { term, sent, textarea } = await surface();
    const paste = (text: string) => textarea.fire('paste', { clipboardData: { getData: () => text } });
    paste('첫 줄\n둘째 줄\r\n셋째');
    term.write('\x1b[?2004h');
    paste('가\n나');
    expect(sent).toEqual(['첫 줄\r둘째 줄\r셋째', '\x1b[200~가\r나\x1b[201~']);
    term.dispose();
  });
});

describe('TERM-IME-HANGUL d — wide characters', () => {
  test('wrap at the line end, cursor column, and a 2-column cursor bar on a wide cell', async () => {
    const term = new GhosttyTerminal({ runtime, cols: 10, rows: 4 });
    term.open(doc.createElement('div') as unknown as HTMLElement);
    await term.whenReady();
    term.write('한글abc\r\n');
    term.write('aaaaaaaaa한');
    let snap = term.snapshot()!;
    expect(snap.rowData[0]!.text).toBe('한글abc');
    expect(snap.rowData[0]!.cells.slice(0, 4).map(c => c.wide)).toEqual([1, 2, 1, 2]);
    expect(snap.rowData[1]!.text).toBe('aaaaaaaaa');
    expect(snap.rowData[1]!.cells[9]!.wide).toBe(3); // spacer head: 한 did not fit in the last column
    expect(snap.rowData[2]!.text).toBe('한');
    expect([snap.cursorX, snap.cursorY]).toEqual([2, 2]);
    term.write('\x1b[2D'); // cursor back onto 한
    snap = term.snapshot()!;
    const rects: number[][] = [];
    const ctx = { fillStyle: '', font: '', textBaseline: 'top' as CanvasTextBaseline, fillRect: (...r: number[]) => { rects.push(r); }, fillText() {} };
    renderGhosttyFrame(ctx, snap, { cellWidth: 8, cellHeight: 12, fontFamily: 'monospace', fontSize: 10, baseline: 10 });
    expect(rects[rects.length - 1]).toEqual([0, 34, 16, 2]);
    term.dispose();
  });

  test('cell widths and the IME key routing table', () => {
    expect(['한', 'ㅎ', 'ㅏ', '漢', 'Ａ', 'a', '-', ' '].map(cellWidthOf)).toEqual([2, 2, 2, 2, 2, 1, 1, 1]);
    const at = (k: string, keyCode: number, isComposing: boolean, composing: boolean, mods: Record<string, boolean> = {}) =>
      imeKeyDisposition({ key: k, keyCode, isComposing, ctrlKey: false, metaKey: false, ...mods }, composing);
    expect([
      at('Process', 229, true, true), at('Shift', 16, true, true), at('Backspace', 229, true, true), at('Backspace', 8, true, true),
      at('Enter', 13, true, true), at('ArrowLeft', 37, true, true), at('c', 67, true, true, { ctrlKey: true }), at('g', 71, true, true),
      at('Enter', 229, false, false), at('ArrowUp', 229, false, false), at('Backspace', 229, false, false), at('Process', 229, false, false),
      at('Enter', 13, false, false),
    ]).toEqual([
      'ime', 'ime', 'ime', 'ime',
      'commit-then-key', 'commit-then-key', 'commit-then-key', 'ime',
      'key', 'key', 'ime', 'ime',
      'key',
    ]);
  });
});

describe("an iPad's on-screen keyboard — no composition events, the letter before the cursor is rewritten", () => {
  test('ㅎ → 하 → 한 → 한글 joins in the shell; a click between words starts a fresh word', async () => {
    const { term, sent, textarea } = await surface();
    const type = (value: string) => { textarea.fire('keydown', kd(value.slice(-1), '', 0, false)); textarea.value = value; textarea.fire('input', { inputType: 'insertText', data: '', isComposing: false }); };
    for (const value of ['ㅎ', '하', '한', '한ㄱ', '한그', '한글']) type(value);
    expect(sent.join('')).toBe('ㅎ\x7f하\x7f한ㄱ\x7f그\x7f글');
    expect(textarea.value).toBe('한글'); // kept: Safari's keyboard reads it to join the next letter
    body.fire('pointerdown');
    expect(textarea.value).toBe('');
    sent.length = 0;
    type('ㄴ');
    expect(sent.join('')).toBe('ㄴ');
    term.dispose();
  });
});
