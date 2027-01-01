// DESKTOP-SHELL-1 scene 7 (내부 문서 `DESKTOP-APP` §5 1주) — the PWA /term terminal surface.
//
// One <canvas> drawn from a libghostty-vt snapshot (./core · ./renderer) plus one hidden <textarea> that
// owns keyboard focus, so IME composition, mobile soft keyboards and paste behave like a text field.
// The public shape is the small slice of the old xterm.js Terminal that XtermView, PtyLiveView and the
// modifier bar used (write · onData · onResize · fit · focus · clear · scrollLines/Pages · buffer ·
// modes · options.fontSize/disableStdin), so those views keep their behaviour and tests while the
// renderer underneath is the same code the desktop shell uses. No React state, no timers besides one
// animation frame per batch of output.

import { GhosttyTerminalCore, loadGhosttyRuntime, type GhosttyColor, type GhosttyRuntime, type GhosttySnapshot } from './core';
import { encodeMouse, encodePaste, GhosttyKeyEncoder, halfOfAStop, imeKeyDisposition, IME_RETAIN_MS, plainSpaces, typedDelta, type MouseReportKind } from './input';
import type { TerminalLook } from '../../../../../../src/ghostty-look/look';
import { canShowThrough, subscribeTerminalLook } from '../../../lib/terminal-look';
import { standOnGlass } from '../../../lib/terminal-through';
import { adjusted, colourOf } from './look-paint';
import { createOsc52Scanner } from '../../../../../../src/els/pane-clipboard';
import { OWN_ACTION_MS, PROGRAM_MENU_MS, PROGRAM_WORD_MS, drewMenu, framesAround, isApple, isCopyKey, isPasteKey, placesOf, wordAt, writeClipboard, type TerminalWord } from './clipboard';
import { forgetLetterWidths, letterBaseline, emptyBelowPx, renderGhosttyFrame, renderGhosttyPreedit, type GhosttyCellMetrics } from './renderer';

export interface GhosttyTerminalOptions {
  fontFamily?: string;
  fontSize?: number;
  theme?: { background?: string; foreground?: string; cursor?: string };
  /** Fixed grid when the surface is not fitted to its container. */
  cols?: number;
  rows?: number;
  disableStdin?: boolean;
  cursorBlink?: boolean;
  scrollback?: number;
  /** This look and no other (a preview). Without it the terminal wears the look the person chose for all of them. */
  look?: TerminalLook | null;
  /** Test seam: a ready runtime instead of fetching /app/libghostty/ghostty-vt.wasm. */
  runtime?: Promise<GhosttyRuntime>;
}

export interface Disposable {
  dispose(): void;
}

export type MouseTrackingMode = 'none' | 'x10' | 'vt200' | 'drag' | 'any';

export interface GhosttyBufferLine {
  translateToString(trimRight?: boolean): string;
}

export interface GhosttyBuffer {
  readonly type: 'normal' | 'alternate';
  /** First visible row, in scrollback coordinates. */
  readonly viewportY: number;
  /** First row of the live screen, in scrollback coordinates. */
  readonly baseY: number;
  readonly length: number;
  /** Only the visible rows are readable (scrollback coordinates, like xterm). */
  getLine(y: number): GhosttyBufferLine | undefined;
}

const replyDecoder = new TextDecoder();

const DEFAULT_FONT = '"JetBrainsMono Nerd Font", "JetBrains Mono", monospace';

function parseHex(color: string | undefined, fallback: GhosttyColor): GhosttyColor {
  const m = color ? /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim()) : null;
  return m ? { r: parseInt(m[1]!, 16), g: parseInt(m[2]!, 16), b: parseInt(m[3]!, 16) } : fallback;
}

/** `data` minus the part of this composition that was already sent ('' when it is exactly that part). */
function afterPrefix(data: string, prefix: string): string {
  return prefix && data.startsWith(prefix) ? data.slice(prefix.length) : data;
}

function trackingMode(core: GhosttyTerminalCore): MouseTrackingMode {
  if (core.mode(1003)) return 'any';
  if (core.mode(1002)) return 'drag';
  if (core.mode(1000)) return 'vt200';
  if (core.mode(9)) return 'x10';
  return 'none';
}

interface Cell { readonly col: number; readonly row: number }

const HOLD_MS = 450; // not-policy: how long a finger stays before it marks; phones use about half a second
const HOLD_MOVE_PX = 8; // not-policy: a finger that stays still trembles this much

export class GhosttyTerminal {
  cols: number;
  rows: number;
  element: HTMLDivElement | undefined;
  /** The canvas: its client rect is the cell grid (cellFromPoint / touch scroll read it). */
  screenElement: HTMLCanvasElement | undefined;
  textarea: HTMLTextAreaElement | undefined;
  readonly options: { fontSize: number; disableStdin: boolean; fontFamily: string };

  private core: GhosttyTerminalCore | null = null;
  private keys: GhosttyKeyEncoder | null = null;
  private pending: Array<string | Uint8Array> = [];
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly resizeListeners = new Set<(size: { cols: number; rows: number }) => void>();
  private fg: GhosttyColor;
  private bg: GhosttyColor;
  private look: TerminalLook | null = null;
  private focused = false;
  private metrics: GhosttyCellMetrics;
  private frame = 0;
  private disposed = false;
  private composing = false;
  /** Composed text already sent because a real key ended the composition before compositionend. */
  private committedPrefix = '';
  /** A keydown already sent this key's bytes: its default-action input (Safari IME line break) is not resent. */
  private keySent = false;
  /** The IME preedit ("ㅎ → 하 → 한" while composing), drawn over the cursor cell until the text commits. */
  private preedit = '';
  private selection: { anchor: Cell; head: Cell; word?: true } | null = null;
  private selecting = false;
  /** The selected text when the hand let go: it stays selected as long as the screen still shows it. */
  private marked = '';
  private pressReported = false;
  /** The word under a double click, until the button is up. */
  private word: TerminalWord | null = null;
  /** A drag the program got. els takes its own mark away at the release, so what it copied is marked here (`seen`) until the next click, key or change. */
  private dragged: { readonly from: Cell; to: Cell } | null = null;
  private seen: readonly TerminalWord[] | null = null;
  private wordTimer: ReturnType<typeof setTimeout> | undefined;
  private copies = createOsc52Scanner();
  private readonly bytes = new TextDecoder();
  private ownActionAt = Number.NEGATIVE_INFINITY;
  /** A copy of a program the browser refused; the next ⌘C brings it. */
  private refused = '';
  private readonly copyListeners = new Set<() => void>();
  private readonly menuListeners = new Set<(at: { x: number; y: number } | null) => void>();
  /** A right press the program got: it may draw a menu of its own. */
  private rightPress: { readonly cell: Cell; readonly frames: number; until: number; timer?: ReturnType<typeof setTimeout> } | null = null;
  private lastSnapshot: GhosttySnapshot | null = null;
  private mouseButtonDown = -1;
  private replies: string[] = [];
  private muteReplies = false;
  private readonly cleanups: Array<() => void> = [];
  private readonly ready: Promise<void>;

  constructor(options: GhosttyTerminalOptions = {}) {
    let fontSize = options.fontSize ?? 13;
    let disableStdin = options.disableStdin ?? false;
    const self = this;
    this.options = {
      fontFamily: options.fontFamily ?? DEFAULT_FONT,
      get fontSize() { return fontSize; },
      set fontSize(value: number) { if (value !== fontSize) { fontSize = value; self.remeasure(); } },
      get disableStdin() { return disableStdin; },
      set disableStdin(value: boolean) { disableStdin = value; if (self.textarea) self.textarea.readOnly = value; },
    };
    this.cols = Math.max(2, Math.floor(options.cols ?? 80));
    this.rows = Math.max(1, Math.floor(options.rows ?? 24));
    this.fg = parseHex(options.theme?.foreground, { r: 233, g: 227, b: 212 });
    this.bg = parseHex(options.theme?.background, { r: 13, g: 12, b: 8 });
    this.metrics = { cellWidth: Math.ceil(fontSize * 0.6), cellHeight: Math.ceil(fontSize * 1.2), fontFamily: this.options.fontFamily, fontSize, baseline: letterBaseline(Math.ceil(fontSize * 1.2), fontSize) };
    const plain = { fg: this.fg, bg: this.bg, font: this.options.fontFamily };
    const wear = (look: TerminalLook | null): void => {
      const before = this.look;
      if (look === before) return;
      this.look = look;
      this.fg = look ? colourOf(look.foreground) : plain.fg;
      this.bg = look ? colourOf(look.background) : plain.bg;
      this.options.fontFamily = look?.fontFamily.length ? [...look.fontFamily.map((name) => `"${name}"`), plain.font].join(', ') : plain.font;
      this.lookToCore(before !== null);
      this.remeasure();
    };
    if (options.look !== undefined) wear(options.look); else this.cleanups.push(subscribeTerminalLook(wear));
    this.ready = (options.runtime ?? loadGhosttyRuntime()).then((runtime) => {
      if (this.disposed) return;
      const core = new GhosttyTerminalCore(runtime, this.cols, this.rows);
      core.setDefaultColors(this.fg, this.bg);
      if (options.scrollback) core.setScrollback(options.scrollback);
      this.core = core;
      this.lookToCore();
      this.keys = new GhosttyKeyEncoder(core);
      // Buffered output is history: queries in it were asked before this viewer existed, so they get no answer.
      const [first, ...rest] = this.pending.splice(0);
      if (first === '\x1bc') core.resetAndWrite(''); // a reset before the library was there: the letters keep their columns
      else if (first !== undefined) core.write(first);
      for (const chunk of rest) core.write(chunk);
      // The terminal's own answers to queries (cursor report, DA, mode reports) go back as input, like any
      // terminal emulator. Surfaces whose PTY already has an answerer filter them (isXtermCapabilityResponse).
      // libghostty calls this from inside vt_write, so replies are queued and sent after the write returns.
      core.onPtyWrite((bytes) => { if (!this.muteReplies) this.replies.push(replyDecoder.decode(bytes)); });
      this.remeasure();
      this.schedule();
    });
    this.ready.catch(() => { /* surfaced through whenReady(); the canvas stays blank */ });
  }

  /** Resolves once the WASM runtime is loaded and buffered output was applied (rejects if it failed). */
  whenReady(): Promise<void> {
    return this.ready;
  }

  get cellHeight(): number {
    return this.metrics.cellHeight;
  }

  get cellWidth(): number {
    return this.metrics.cellWidth;
  }

  get modes(): { mouseTrackingMode: MouseTrackingMode; bracketedPasteMode: boolean } {
    const core = this.core;
    return { mouseTrackingMode: core ? trackingMode(core) : 'none', bracketedPasteMode: core ? core.mode(2004) : false };
  }

  get buffer(): { active: GhosttyBuffer } {
    const core = this.core;
    const bar = core ? core.scrollbar() : { total: this.rows, offset: 0, len: this.rows };
    const alternate = core ? core.alternateScreen() : false;
    const snap = (): GhosttySnapshot | null => (core ? core.snapshot() : null);
    const active: GhosttyBuffer = {
      type: alternate ? 'alternate' : 'normal',
      viewportY: bar.offset,
      baseY: Math.max(0, bar.total - bar.len),
      length: bar.total,
      getLine: (y: number) => {
        const s = snap();
        const row = s?.rowData[y - bar.offset];
        return row ? { translateToString: () => row.text } : undefined;
      },
    };
    return { active };
  }

  open(parent: HTMLElement): void {
    const doc = parent.ownerDocument;
    const host = doc.createElement('div');
    host.className = 'ghostty-terminal';
    host.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;outline:none;';
    const canvas = doc.createElement('canvas');
    canvas.className = 'ghostty-screen';
    canvas.style.cssText = 'position:absolute;left:0;top:0;';
    const textarea = doc.createElement('textarea');
    textarea.setAttribute('aria-label', 'Terminal input');
    textarea.setAttribute('autocapitalize', 'off');
    textarea.setAttribute('autocomplete', 'off');
    textarea.setAttribute('autocorrect', 'off');
    textarea.setAttribute('spellcheck', 'false');
    textarea.readOnly = this.options.disableStdin;
    textarea.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1em;opacity:0;padding:0;border:0;resize:none;overflow:hidden;white-space:nowrap;z-index:-1;';
    // The textarea is invisible, so the composing text needs its own visible box (xterm's composition-view).
    host.append(canvas, textarea);
    parent.append(host);
    this.cleanups.push(standOnGlass(host));
    this.element = host;
    this.screenElement = canvas;
    this.textarea = textarea;
    this.bindInput(host, canvas, textarea);
    this.remeasure();
    const fonts = (doc as Document & { fonts?: Partial<EventTarget> & { ready?: Promise<unknown> } }).fonts;
    const arrived = (): void => { if (!this.disposed) this.remeasure(); };
    void fonts?.ready?.then(arrived);
    fonts?.addEventListener?.('loadingdone', arrived); // the bold letters come only when the first bold text asks for them
    this.cleanups.push(() => fonts?.removeEventListener?.('loadingdone', arrived));
  }

  write(data: string | Uint8Array): void {
    if (this.disposed) return;
    if (!this.core) { this.pending.push(data); return; }
    this.core.write(data);
    this.takeCopies(data);
    this.schedule();
    this.drainReplies();
  }

  /** OSC 52: a program (els, Claude Code, vim over ssh) copies its own selection. Only a write, only from the terminal the
   *  person works in and right after an action of theirs. A program that asks what is in the clipboard gets no answer. */
  private takeCopies(data: string | Uint8Array): void {
    const texts = this.copies.feed(typeof data === 'string' ? data : this.bytes.decode(data, { stream: true }));
    const text = texts.at(-1), field = this.textarea;
    if (!text?.trim() || !field || this.options.disableStdin || performance.now() - this.ownActionAt > OWN_ACTION_MS) return;
    const doc = field.ownerDocument;
    if (doc.activeElement !== field || doc.hasFocus?.() === false) return;
    clearTimeout(this.wordTimer);
    this.copy(text);
    const drag = this.dragged, core = this.core;
    this.dragged = null;
    if (!drag || !core) return;
    const [first, last] = drag.from.row <= drag.to.row ? [drag.from, drag.to] : [drag.to, drag.from];
    this.seen = placesOf(core.snapshot(), text, first.row, first.row === last.row ? Math.min(first.col, last.col) : first.col);
  }

  /** What a program copied and is marked here. */
  get seenCopy(): string { return (this.seen ?? []).map((one) => one.text).join('\n'); }

  private copy(text: string): void {
    const doc = this.element?.ownerDocument;
    if (!doc || !text.trim()) return;
    this.refused = '';
    void writeClipboard(doc, text).then((done) => {
      if (this.disposed) return;
      if (done) for (const listener of [...this.copyListeners]) listener(); else this.refused = text;
    });
  }

  /** Something was put into the clipboard from here. */
  onCopied(listener: () => void): Disposable {
    this.copyListeners.add(listener);
    return { dispose: () => { this.copyListeners.delete(listener); } };
  }

  /** The right-click menu: a place to show it at, or null: the program drew one of its own after all. */
  onMenu(listener: (at: { x: number; y: number } | null) => void): Disposable {
    this.menuListeners.add(listener);
    return { dispose: () => { this.menuListeners.delete(listener); } };
  }

  copyText(text: string): void { this.copy(text); }

  private markWord(word: TerminalWord): void {
    this.selection = { anchor: { col: word.from, row: word.row }, head: { col: word.to, row: word.row }, word: true };
    this.marked = this.getSelection();
    this.schedule();
  }

  /** Everything the screen shows now. Copied at once, as a drag is: a screen that moves takes the mark away again. */
  selectScreen(): void {
    this.selection = { anchor: { col: 0, row: 0 }, head: { col: this.cols - 1, row: this.rows - 1 } };
    this.marked = this.getSelection();
    this.copy(this.marked);
    this.schedule();
  }

  private drainReplies(): void {
    if (this.replies.length === 0) return;
    // One reply per data event, so surfaces can recognise (and drop) each answer on its own.
    for (const reply of this.replies.splice(0)) this.emit(reply);
  }

  /** Full reset then replay — one frame replaces the whole screen (TUI mirror · snapshot re-attach). */
  reset(data = ''): void {
    if (this.disposed) return;
    if (!this.core) { this.pending = ['\x1bc', data]; return; }
    // A replayed screen is history too — its queries are not answered again.
    this.muteReplies = true;
    try { this.core.resetAndWrite(data); } finally { this.muteReplies = false; }
    this.lookToCore();
    this.copies = createOsc52Scanner();
    this.selection = null;
    this.schedule();
  }

  /** Hands the colours to the core: at the start, after a reset, and when the look changes. */
  private lookToCore(hadLook = false): void {
    const { core, look } = this;
    if (!core) return;
    core.setDefaultColors(this.fg, this.bg);
    if (!look && !hadLook) return;
    core.setLook(look && {
      palette: Object.fromEntries(Object.entries(look.palette).map(([index, hex]) => [index, colourOf(hex)])),
      cursor: look.cursorColor?.startsWith('#') ? colourOf(look.cursorColor) : null,
      cursorShape: look.cursorShape,
      bold: look.boldColor === null || look.boldColor === 'bright' ? look.boldColor : colourOf(look.boldColor),
    });
  }

  /** left, top, and what both sides take together. */
  private get padding(): { left: number; top: number; across: number; down: number } {
    const [left, right] = this.look?.paddingX ?? [0, 0], [top, bottom] = this.look?.paddingY ?? [0, 0];
    return { left, top, across: left + right, down: top + bottom };
  }

  onData(listener: (data: string) => void): Disposable {
    this.dataListeners.add(listener);
    return { dispose: () => { this.dataListeners.delete(listener); } };
  }

  onResize(listener: (size: { cols: number; rows: number }) => void): Disposable {
    this.resizeListeners.add(listener);
    return { dispose: () => { this.resizeListeners.delete(listener); } };
  }

  /** Fits the grid to the parent's box (the old FitAddon.fit()). */
  fit(): void {
    const parent = this.element?.parentElement;
    if (!parent) return;
    if (!(parent.clientWidth > 0 && parent.clientHeight > 0)) return;
    const width = parent.clientWidth - this.padding.across;
    const height = parent.clientHeight - this.padding.down;
    this.resize(Math.max(2, Math.floor(width / this.metrics.cellWidth)), Math.max(1, Math.floor(height / this.metrics.cellHeight)));
  }

  resize(cols: number, rows: number): void {
    cols = Math.max(2, Math.floor(cols));
    rows = Math.max(1, Math.floor(rows));
    const changed = cols !== this.cols || rows !== this.rows;
    this.cols = cols;
    this.rows = rows;
    this.core?.resize(cols, rows, this.metrics.cellWidth, this.metrics.cellHeight);
    this.sizeCanvas();
    this.schedule();
    if (changed) for (const listener of [...this.resizeListeners]) listener({ cols, rows });
  }

  focus(): void {
    this.textarea?.focus({ preventScroll: true });
  }

  /** Clears the scrollback and the screen, keeping the cursor row (the old xterm clear()). */
  clear(): void {
    const core = this.core;
    if (!core) return;
    const snap = core.snapshot();
    const keep = snap.cursorY >= 0 ? snap.rowData[snap.cursorY]?.text ?? '' : '';
    core.write(`\x1b[3J\x1b[2J\x1b[H${keep}`);
    this.schedule();
  }

  scrollLines(lines: number): void {
    if (!this.core || lines === 0) return;
    this.core.scrollViewport(lines);
    this.schedule();
  }

  scrollPages(pages: number): void {
    this.scrollLines(pages * Math.max(1, this.rows - 1));
  }

  scrollToBottom(): void {
    if (!this.core) return;
    this.core.scrollViewport('bottom');
    this.schedule();
  }

  /** The current grid (null until the runtime is ready). */
  snapshot(): GhosttySnapshot | null {
    return this.core ? this.core.snapshot() : null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.frame);
    for (const fn of this.cleanups.splice(0)) { try { fn(); } catch { /* listener already gone */ } }
    this.dataListeners.clear();
    this.resizeListeners.clear();
    this.keys?.dispose();
    this.core?.dispose();
    this.keys = null;
    this.core = null;
    this.element?.remove();
  }

  private emit(data: string): void {
    if (this.options.disableStdin || !data) return;
    const bar = this.core?.scrollbar();
    if (bar && bar.offset + bar.len < bar.total) this.scrollToBottom();
    for (const listener of [...this.dataListeners]) listener(data);
  }

  private remeasure(): void {
    forgetLetterWidths(); // a font that arrived later is wider or narrower than the one it stood in for
    const fontSize = this.options.fontSize;
    let cellWidth = Math.ceil(fontSize * 0.6);
    let box: TextMetrics | undefined;
    const ctx = this.screenElement?.getContext?.('2d');
    if (ctx) {
      ctx.font = `${fontSize}px ${this.options.fontFamily}`;
      box = ctx.measureText('M');
      const measured = box.width;
      if (measured > 0) cellWidth = Math.max(1, Math.round(measured * 100) / 100);
    }
    let cellHeight = Math.ceil(fontSize * 1.2);
    if (this.look) { // Ghostty's row is as high as the font's own box
      if (box?.fontBoundingBoxAscent) cellHeight = Math.round(box.fontBoundingBoxAscent + box.fontBoundingBoxDescent);
      cellHeight = adjusted(cellHeight, this.look.cellHeight);
      cellWidth = adjusted(cellWidth, this.look.cellWidth);
    }
    this.metrics = { cellWidth, cellHeight, fontFamily: this.options.fontFamily, fontSize, baseline: letterBaseline(cellHeight, fontSize, box) };
    if (this.element?.parentElement) this.fit();
    this.sizeCanvas();
    this.schedule();
  }

  private sizeCanvas(): void {
    const canvas = this.screenElement;
    if (!canvas) return;
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    const width = this.cols * this.metrics.cellWidth;
    const height = this.rows * this.metrics.cellHeight;
    canvas.width = Math.ceil(width * dpr);
    canvas.height = Math.ceil(height * dpr);
    canvas.style.left = `${this.padding.left}px`;
    canvas.style.top = `${this.padding.top}px`;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }

  private schedule(): void {
    if (this.disposed || this.frame || !this.screenElement) return;
    const run = () => { this.frame = 0; this.render(); };
    this.frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : (setTimeout(run, 16) as unknown as number);
  }

  private render(): void {
    const core = this.core;
    const canvas = this.screenElement;
    const ctx = canvas?.getContext?.('2d');
    if (!core || !canvas) return;
    const snap = core.snapshot();
    this.lastSnapshot = snap;
    if (this.selection && !this.selecting && this.getSelection() !== this.marked) this.selection = null;
    if (this.seen?.some((one) => placesOf(snap, one.text, one.row, one.from)?.[0]?.from !== one.from)) this.seen = null;
    this.watchForMenu(snap);
    if (!ctx) return;
    const dpr = canvas.width / Math.max(1, this.cols * this.metrics.cellWidth);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const marked = this.orderedSelection(), look = this.look,
      // a wide letter is marked as a whole, in the look's colours too
      sel = marked && { start: { row: marked.start.row, col: this.span(snap, marked, marked.start.row).from }, end: { row: marked.end.row, col: this.span(snap, marked, marked.end.row).to } }, opacity = look && canShowThrough() ? look.backgroundOpacity : 1;
    renderGhosttyFrame(ctx, snap, this.metrics, look ? { look, selection: sel, focused: this.focused, opacity } : undefined);
    if (look && this.element) { // the edge around the letters: the box behind has the look's colour, a program can have asked for another
      const { r, g, b } = snap.background, same = r === this.bg.r && g === this.bg.g && b === this.bg.b;
      this.element.style.background = same ? '' : `rgb(${r},${g},${b})`;
    } else if (this.element?.style.background) this.element.style.background = '';
    renderGhosttyPreedit(ctx, snap, this.metrics, this.preedit);
    canvas.style.setProperty?.('--term-empty-below', `${emptyBelowPx(snap, this.metrics.cellHeight)}px`);
    if (sel && !look) {
      ctx.fillStyle = 'rgba(233,227,212,0.28)';
      for (let row = sel.start.row; row <= sel.end.row; row += 1) {
        const { from, to } = this.span(snap, sel, row);
        ctx.fillRect(from * this.metrics.cellWidth, row * this.metrics.cellHeight, (to - from + 1) * this.metrics.cellWidth, this.metrics.cellHeight);
      }
    }
    if (this.seen) {
      const { r, g, b } = snap.foreground;
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(${r},${g},${b},0.28)`;
      for (const one of this.seen) ctx.fillRect(one.from * this.metrics.cellWidth, one.row * this.metrics.cellHeight, (one.to - one.from + 1) * this.metrics.cellWidth, this.metrics.cellHeight);
    }
    // Keep the hidden textarea at the cursor so the IME candidate window opens there.
    if (this.textarea && snap.cursorX >= 0 && snap.cursorY >= 0) {
      this.textarea.style.left = `${this.padding.left + snap.cursorX * this.metrics.cellWidth}px`;
      this.textarea.style.top = `${this.padding.top + snap.cursorY * this.metrics.cellHeight}px`;
    }
  }

  /** Shows (or hides, for '') the composing text over the cursor cell, in the terminal's font and colours. */
  private showPreedit(text: string): void {
    this.preedit = text;
    this.schedule();
  }

  private cellAt(event: { clientX: number; clientY: number }): Cell | null {
    const rect = this.screenElement?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const col = Math.floor(((event.clientX - rect.left) / rect.width) * this.cols);
    const row = Math.floor(((event.clientY - rect.top) / rect.height) * this.rows);
    return { col: Math.max(0, Math.min(this.cols - 1, col)), row: Math.max(0, Math.min(this.rows - 1, row)) };
  }

  private orderedSelection(): { start: Cell; end: Cell } | null {
    const s = this.selection;
    if (!s || (!s.word && s.anchor.col === s.head.col && s.anchor.row === s.head.row)) return null;
    const before = s.anchor.row < s.head.row || (s.anchor.row === s.head.row && s.anchor.col <= s.head.col);
    return before ? { start: s.anchor, end: s.head } : { start: s.head, end: s.anchor };
  }

  /** The selected columns of one row. A Hangul letter is two columns wide and is taken as a whole. */
  private span(snap: GhosttySnapshot, sel: { start: Cell; end: Cell }, row: number): { from: number; to: number } {
    const cells = snap.rowData[row]?.cells ?? [];
    const from = row === sel.start.row ? sel.start.col : 0, to = row === sel.end.row ? sel.end.col : this.cols - 1;
    return { from: cells[from]?.wide === 2 ? Math.max(0, from - 1) : from, to: cells[to]?.wide === 1 ? Math.min(this.cols - 1, to + 1) : to };
  }

  /** The selected text (rows joined by newlines, trailing blanks trimmed). */
  getSelection(): string {
    const sel = this.orderedSelection();
    const snap = this.lastSnapshot ?? this.core?.snapshot();
    if (!sel || !snap) return '';
    const lines: string[] = [];
    for (let row = sel.start.row; row <= sel.end.row; row += 1) {
      const cells = snap.rowData[row]?.cells ?? [];
      const { from, to } = this.span(snap, sel, row);
      lines.push(cells.slice(from, to + 1).map((c) => (c.wide === 2 ? '' : c.text || ' ')).join('').trimEnd());
    }
    return lines.join('\n');
  }

  private listen<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void {
    target.addEventListener(type, fn as EventListener, options);
    this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, options));
  }

  private mouseReport(kind: MouseReportKind, button: number, e: MouseEvent, ctrl = e.ctrlKey): boolean {
    const core = this.core;
    if (!core || this.options.disableStdin) return false;
    const mode = trackingMode(core);
    if (mode === 'none') return false;
    if (kind === 'motion' && !(mode === 'any' || (mode === 'drag' && this.mouseButtonDown >= 0))) return true;
    if (kind === 'release' && mode === 'x10') return true;
    const cell = this.cellAt(e);
    if (!cell) return true;
    this.emit(encodeMouse(kind, button, cell.col, cell.row, { shift: e.shiftKey, alt: e.altKey, ctrl }, core.mode(1006)));
    return true;
  }

  private showMenu(at: { x: number; y: number } | null): void { for (const listener of [...this.menuListeners]) listener(at); }

  /** After a right-click the program got: is there a menu of its own now? Then ours is not shown, or goes again. */
  private watchForMenu(snap: GhosttySnapshot): void {
    const press = this.rightPress;
    if (!press) return;
    if (performance.now() > press.until) { this.rightPress = null; return; }
    if (!drewMenu(press.frames, framesAround(snap, press.cell.col, press.cell.row))) return;
    clearTimeout(press.timer);
    this.rightPress = null;
    this.showMenu(null);
  }

  private bindInput(host: HTMLDivElement, canvas: HTMLCanvasElement, textarea: HTMLTextAreaElement): void {
    // The field keeps what was typed since the last key, click or pause. Emptying it after every letter made iPad Safari
    // drop letters typed fast and never join Hangul: its keyboard reads the letters before the cursor.
    let held = '';
    let compositionStart = '';
    let compositionSelectionStart = 0;
    let compositionSelectionEnd = 0;
    let compositionInputSeen = false;
    let clearAfterComposition = false;
    let pause: ReturnType<typeof setTimeout> | undefined;
    const cancelPause = (): void => { if (pause !== undefined) clearTimeout(pause); pause = undefined; };
    const forget = (): void => { if (this.composing) return; cancelPause(); held = ''; textarea.value = ''; };
    const scheduleForget = (): void => { cancelPause(); pause = setTimeout(forget, IME_RETAIN_MS); };
    this.cleanups.push(cancelPause);
    const sendValue = (now: string): void => {
      const bytes = typedDelta(held, now);
      held = now;
      if (bytes) this.emit(bytes);
    };
    this.listen(textarea, 'focus', () => { this.focused = true; if (this.look) this.schedule(); });
    this.listen(textarea, 'blur', () => {
      this.focused = false;
      if (this.look) this.schedule();
      if (this.composing) clearAfterComposition = true;
      else forget();
    });
    // The browser document has a body; a recording DOM or an early mount may not. Keep input usable in both.
    const body = host.ownerDocument.body;
    if (body) this.listen(body, 'pointerdown', forget, { capture: true }); // a key-row button or a click moves the cursor
    const apple = isApple(host.ownerDocument);
    this.listen(textarea, 'keydown', (e) => {
      this.keySent = false;
      this.ownActionAt = performance.now();
      clearTimeout(this.wordTimer);
      if (this.seen && !['Shift', 'Meta', 'Control', 'Alt'].includes(e.key) && !e.metaKey) { this.seen = null; this.schedule(); }
      const marked = this.getSelection();
      if (isCopyKey(e, apple, marked !== '')) {
        // With nothing selected the clipboard keeps what a program copied a moment ago, and no ^C goes to it.
        const text = marked || this.refused;
        if (text) this.copy(text);
        if (marked && !e.metaKey && !e.shiftKey) { this.selection = null; this.schedule(); } // the next Ctrl+C interrupts
        e.preventDefault();
        return;
      }
      if (this.options.disableStdin) return;
      const ime = imeKeyDisposition(e, this.composing);
      if (ime === 'ime') return;
      if (ime === 'commit-then-key') {
        // A real key (Enter, an arrow…) arrived while composing (Firefox order: keydown before
        // compositionend): send the composed text first, then the key; compositionend sends only what is new.
        const text = this.preedit;
        this.committedPrefix += text;
        this.showPreedit('');
        if (text) {
          const now = compositionInputSeen ? plainSpaces(textarea.value) : compositionStart.slice(0, compositionSelectionStart) + text + compositionStart.slice(compositionSelectionEnd);
          sendValue(now);
        }
        clearAfterComposition = true;
      }
      // ⌘ shortcuts (paste, browser keys) stay with the browser, and so does paste with Ctrl.
      if ((e.metaKey && !e.ctrlKey) || isPasteKey(e, apple)) return;
      const bytes = this.keys?.encode(e) ?? null;
      if (bytes) {
        e.preventDefault();
        forget();
        // Cleared on keyup, or after this task if the keyup never comes (focus moved mid-press).
        this.keySent = true;
        setTimeout(() => { this.keySent = false; }, 0);
        this.emit(bytes);
      }
    });
    this.listen(textarea, 'keyup', () => { this.keySent = false; });
    this.listen(textarea, 'compositionstart', () => {
      cancelPause();
      this.composing = true;
      this.committedPrefix = '';
      compositionStart = textarea.value || held;
      compositionSelectionStart = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : compositionStart.length;
      compositionSelectionEnd = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : compositionStart.length;
      compositionInputSeen = false;
      clearAfterComposition = false;
      this.showPreedit('');
    });
    this.listen(textarea, 'compositionupdate', (e) => { this.showPreedit(afterPrefix(e.data ?? '', this.committedPrefix)); });
    this.listen(textarea, 'compositionend', (e) => {
      this.composing = false;
      this.showPreedit('');
      const text = afterPrefix(e.data ?? '', this.committedPrefix);
      if (!this.committedPrefix) {
        const value = plainSpaces(textarea.value);
        const now = compositionInputSeen && (value || !text)
          ? value
          : compositionStart.slice(0, compositionSelectionStart) + text + compositionStart.slice(compositionSelectionEnd);
        sendValue(now);
      } else if (text) {
        this.emit(text);
      }
      this.committedPrefix = '';
      if (clearAfterComposition) forget(); else scheduleForget();
    });
    this.listen(textarea, 'input', (e) => {
      const input = e as InputEvent;
      if (this.composing || input.isComposing) { if (this.composing) compositionInputSeen = true; return; }
      if (this.keySent) { forget(); return; }
      if (input.inputType === 'insertLineBreak') { this.emit('\r'); forget(); return; }
      if (input.inputType === 'insertFromPaste') { forget(); return; }
      let now = plainSpaces(textarea.value);
      // InputEvent.data is the only value available in a recording DOM that does not emulate textarea.value.
      if (input.inputType === 'insertText' && now === held && input.data) now = plainSpaces(held + input.data);
      if (halfOfAStop(input.inputType, held, now)) return;
      const before = held;
      sendValue(now);
      if (before === now && input.inputType === 'deleteContentBackward') this.emit('\x7f');
      scheduleForget();
    });
    this.listen(textarea, 'paste', (e) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      e.preventDefault();
      if (text) this.emit(encodePaste(text, this.core?.mode(2004) ?? false));
    });
    const doc = host.ownerDocument;
    const addDocumentListener = (type: 'mousemove' | 'mouseup', listener: (event: MouseEvent) => void): void => {
      if (typeof doc.addEventListener === 'function') doc.addEventListener(type, listener, true);
    };
    const removeDocumentListener = (type: 'mousemove' | 'mouseup', listener: (event: MouseEvent) => void): void => {
      if (typeof doc.removeEventListener === 'function') doc.removeEventListener(type, listener, true);
    };
    const drag = (e: MouseEvent): void => {
      if (e.isTrusted && e.buttons === 0) { letGo(e); return; } // the button came up where the page could not see it
      if (this.pressReported) { this.mouseReport('motion', this.mouseButtonDown, e); return; }
      if (this.word) return;
      const cell = this.selecting && this.selection ? this.cellAt(e) : null;
      if (cell) { this.selection = { anchor: this.selection!.anchor, head: cell }; this.schedule(); }
    };
    const letGo = (e: MouseEvent): void => {
      removeDocumentListener('mousemove', drag);
      removeDocumentListener('mouseup', letGo);
      const button = this.mouseButtonDown;
      if (button < 0) return;
      const word = this.word;
      this.mouseButtonDown = -1;
      this.word = null;
      this.ownActionAt = performance.now();
      if (this.pressReported) {
        this.mouseReport('release', button, e, button === e.button && e.ctrlKey);
        const to = button === 0 ? this.cellAt(e) : null;
        if (this.dragged && to && (to.col !== this.dragged.from.col || to.row !== this.dragged.from.row)) this.dragged.to = to; else this.dragged = null;
        // els marks no words. The word must still be there: a double click may have opened something.
        if (word) this.wordTimer = setTimeout(() => { // wait-reason: the program that got the double click may copy the word itself
          const now = this.core && wordAt(this.core.snapshot(), { col: word.from, row: word.row });
          if (now?.text === word.text && !this.disposed) { this.markWord(word); this.copy(word.text); }
        }, PROGRAM_WORD_MS);
        return;
      }
      if (word) { this.copy(word.text); return; }
      if (!this.selecting) return;
      this.selecting = false;
      this.marked = this.getSelection();
      if (this.marked) this.copy(this.marked);
    };
    this.cleanups.push(() => { removeDocumentListener('mousemove', drag); removeDocumentListener('mouseup', letGo); clearTimeout(this.rightPress?.timer); clearTimeout(this.wordTimer); });
    this.listen(host, 'mousedown', (e) => {
      if (!this.options.disableStdin) e.preventDefault();
      this.focus();
      this.ownActionAt = performance.now();
      const button = apple && e.ctrlKey && e.button === 0 ? 2 : e.button; // Control + click is the right-click of a Mac
      this.mouseButtonDown = button;
      clearTimeout(this.rightPress?.timer);
      this.rightPress = null;
      clearTimeout(this.wordTimer);
      if (button === 0 && this.selection) { this.selection = null; this.schedule(); }
      if (this.seen) { this.seen = null; this.schedule(); }
      this.dragged = null;
      // A drag goes on outside the terminal and outside the window: the whole page is listened to until the button is up.
      addDocumentListener('mousemove', drag);
      addDocumentListener('mouseup', letGo);
      // Shift keeps the mouse here, whatever the program asked for (Ghostty, xterm and iTerm2 do the same).
      this.pressReported = !e.shiftKey && this.mouseReport('press', button, e, button === e.button && e.ctrlKey);
      const cell = this.cellAt(e);
      this.word = button === 0 && e.detail === 2 && cell && this.core ? wordAt(this.core.snapshot(), cell) : null;
      if (this.pressReported) {
        if (button === 0 && cell) this.dragged = { from: cell, to: cell };
        const snap = button === 2 && cell ? this.core?.snapshot() : null;
        if (snap && cell) this.rightPress = { cell, frames: framesAround(snap, cell.col, cell.row), until: Number.POSITIVE_INFINITY };
        return;
      }
      if (button !== 0) return;
      if (this.word) { this.markWord(this.word); return; }
      this.selection = cell ? { anchor: cell, head: cell } : null;
      this.selecting = cell !== null;
      this.schedule();
    });
    // A real document listener catches releases outside the terminal; the host fallback keeps a minimal recording DOM safe.
    this.listen(host, 'mouseup', letGo);
    this.listen(host, 'mousemove', (e) => { if (this.mouseButtonDown < 0) this.mouseReport('motion', 3, e); });
    this.listen(host, 'wheel', (e) => {
      if (e.defaultPrevented || e.deltaY === 0 || e.ctrlKey || e.metaKey) return;
      const core = this.core;
      if (!core) return;
      const steps = Math.max(1, Math.round(Math.abs(e.deltaY) / Math.max(1, this.metrics.cellHeight)));
      const up = e.deltaY < 0;
      e.preventDefault();
      if (this.mouseReport(up ? 'wheel-up' : 'wheel-down', 0, e)) return;
      if (this.buffer.active.type === 'alternate') {
        // Alternate scroll (xterm 1007 default): the wheel becomes cursor keys for full-screen programs.
        if (!this.options.disableStdin) this.emit((core.mode(1) ? (up ? '\x1bOA' : '\x1bOB') : (up ? '\x1b[A' : '\x1b[B')).repeat(steps));
        return;
      }
      this.scrollLines(up ? -steps : steps);
    }, { passive: false });
    // A finger that stays marks the word under it, moves on to mark more, and copies when it goes. One that moves at once scrolls (TerminalView), two zoom.
    let finger: { readonly x: number; readonly y: number; readonly timer: ReturnType<typeof setTimeout>; word: TerminalWord | null; held: boolean } | null = null;
    const letFingerGo = (): void => { clearTimeout(finger?.timer); finger = null; };
    this.cleanups.push(letFingerGo);
    this.listen(host, 'touchstart', (e) => {
      const marked = finger?.held;
      letFingerGo();
      const at = e.touches[0];
      if (marked || e.touches.length !== 1 || !at) return;
      const { clientX: x, clientY: y } = at;
      const timer = setTimeout(() => { // wait-reason: a finger that stays this long marks, as everywhere on a phone
        const cell = this.cellAt({ clientX: x, clientY: y });
        if (!finger || !cell || !this.core) return;
        finger.held = true;
        finger.word = wordAt(this.core.snapshot(), cell);
        this.seen = null;
        if (finger.word) this.markWord(finger.word); else { this.selection = null; this.schedule(); }
      }, HOLD_MS);
      finger = { x, y, timer, word: null, held: false };
    }, { capture: true, passive: true });
    this.listen(host, 'touchmove', (e) => {
      const at = e.touches[0];
      if (!finger || !at) return;
      if (!finger.held) { if (Math.hypot(at.clientX - finger.x, at.clientY - finger.y) > HOLD_MOVE_PX) letFingerGo(); return; }
      e.preventDefault();
      e.stopImmediatePropagation(); // it marks: nothing scrolls under it
      const cell = this.cellAt(at), word = finger.word;
      if (!cell || !word) return;
      const back = cell.row < word.row || (cell.row === word.row && cell.col < word.from), inside = cell.row === word.row && cell.col >= word.from && cell.col <= word.to;
      this.selection = { anchor: { col: back ? word.to : word.from, row: word.row }, head: inside ? { col: word.to, row: word.row } : cell };
      this.marked = this.getSelection();
      this.schedule();
    }, { capture: true, passive: false });
    this.listen(host, 'touchend', (e) => {
      const held = finger?.held, at = e.changedTouches[0];
      letFingerGo();
      if (!held || !at) return;
      e.preventDefault(); // no click and no keyboard after it
      this.ownActionAt = performance.now();
      this.marked = this.getSelection();
      if (this.marked) this.copy(this.marked);
      this.showMenu({ x: at.clientX, y: at.clientY });
    }, { capture: true, passive: false });
    this.listen(host, 'touchcancel', letFingerGo, { capture: true });
    this.listen(host, 'contextmenu', (e) => {
      if (finger) { e.preventDefault(); return; } // Android sends it while the finger still marks
      if (this.menuListeners.size === 0) { if (this.core && trackingMode(this.core) !== 'none') e.preventDefault(); return; }
      e.preventDefault();
      const at = { x: e.clientX, y: e.clientY }, press = this.rightPress;
      if (!press) { this.showMenu(at); return; }
      press.until = performance.now() + PROGRAM_MENU_MS * 4; // a slower one still takes ours away
      press.timer = setTimeout(() => this.showMenu(at), PROGRAM_MENU_MS); // wait-reason: the program that got the click may draw its own menu
    });
  }
}
