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
import { emptyBelowPx, renderGhosttyFrame, renderGhosttyPreedit, type GhosttyCellMetrics } from './renderer';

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
  private readonly fg: GhosttyColor;
  private readonly bg: GhosttyColor;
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
  private selection: { anchor: Cell; head: Cell } | null = null;
  private selecting = false;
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
    this.metrics = { cellWidth: Math.ceil(fontSize * 0.6), cellHeight: Math.ceil(fontSize * 1.2), fontFamily: this.options.fontFamily, fontSize };
    this.ready = (options.runtime ?? loadGhosttyRuntime()).then((runtime) => {
      if (this.disposed) return;
      const core = new GhosttyTerminalCore(runtime, this.cols, this.rows);
      core.setDefaultColors(this.fg, this.bg);
      if (options.scrollback) core.setScrollback(options.scrollback);
      this.core = core;
      this.keys = new GhosttyKeyEncoder(core);
      // Buffered output is history: queries in it were asked before this viewer existed, so they get no answer.
      for (const chunk of this.pending.splice(0)) core.write(chunk);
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
    this.element = host;
    this.screenElement = canvas;
    this.textarea = textarea;
    this.bindInput(host, canvas, textarea);
    this.remeasure();
    const fonts = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
    void fonts?.ready?.then(() => { if (!this.disposed) this.remeasure(); });
  }

  write(data: string | Uint8Array): void {
    if (this.disposed) return;
    if (!this.core) { this.pending.push(data); return; }
    this.core.write(data);
    this.selection = null;
    this.schedule();
    this.drainReplies();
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
    this.core.setDefaultColors(this.fg, this.bg);
    this.selection = null;
    this.schedule();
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
    const width = parent.clientWidth;
    const height = parent.clientHeight;
    if (!(width > 0 && height > 0)) return;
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
    const fontSize = this.options.fontSize;
    let cellWidth = Math.ceil(fontSize * 0.6);
    const ctx = this.screenElement?.getContext?.('2d');
    if (ctx) {
      ctx.font = `${fontSize}px ${this.options.fontFamily}`;
      const measured = ctx.measureText('M').width;
      if (measured > 0) cellWidth = Math.max(1, Math.round(measured * 100) / 100);
    }
    this.metrics = { cellWidth, cellHeight: Math.ceil(fontSize * 1.2), fontFamily: this.options.fontFamily, fontSize };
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
    if (!core || !canvas || !ctx) return;
    const snap = core.snapshot();
    this.lastSnapshot = snap;
    const dpr = canvas.width / Math.max(1, this.cols * this.metrics.cellWidth);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderGhosttyFrame(ctx, snap, this.metrics);
    renderGhosttyPreedit(ctx, snap, this.metrics, this.preedit);
    canvas.style.setProperty?.('--term-empty-below', `${emptyBelowPx(snap, this.metrics.cellHeight)}px`);
    const sel = this.orderedSelection();
    if (sel) {
      ctx.fillStyle = 'rgba(233,227,212,0.28)';
      for (let row = sel.start.row; row <= sel.end.row; row += 1) {
        const from = row === sel.start.row ? sel.start.col : 0;
        const to = row === sel.end.row ? sel.end.col : this.cols - 1;
        ctx.fillRect(from * this.metrics.cellWidth, row * this.metrics.cellHeight, (to - from + 1) * this.metrics.cellWidth, this.metrics.cellHeight);
      }
    }
    // Keep the hidden textarea at the cursor so the IME candidate window opens there.
    if (this.textarea && snap.cursorX >= 0 && snap.cursorY >= 0) {
      this.textarea.style.left = `${snap.cursorX * this.metrics.cellWidth}px`;
      this.textarea.style.top = `${snap.cursorY * this.metrics.cellHeight}px`;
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
    if (!s || (s.anchor.col === s.head.col && s.anchor.row === s.head.row)) return null;
    const before = s.anchor.row < s.head.row || (s.anchor.row === s.head.row && s.anchor.col <= s.head.col);
    return before ? { start: s.anchor, end: s.head } : { start: s.head, end: s.anchor };
  }

  /** The selected text (rows joined by newlines, trailing blanks trimmed). */
  getSelection(): string {
    const sel = this.orderedSelection();
    const snap = this.lastSnapshot ?? this.core?.snapshot();
    if (!sel || !snap) return '';
    const lines: string[] = [];
    for (let row = sel.start.row; row <= sel.end.row; row += 1) {
      const cells = snap.rowData[row]?.cells ?? [];
      const from = row === sel.start.row ? sel.start.col : 0;
      const to = row === sel.end.row ? sel.end.col : cells.length - 1;
      lines.push(cells.slice(from, to + 1).map((c) => (c.wide === 2 ? '' : c.text || ' ')).join('').trimEnd());
    }
    return lines.join('\n');
  }

  private listen<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void {
    target.addEventListener(type, fn as EventListener, options);
    this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, options));
  }

  private mouseReport(kind: MouseReportKind, button: number, e: MouseEvent): boolean {
    const core = this.core;
    if (!core || this.options.disableStdin) return false;
    const mode = trackingMode(core);
    if (mode === 'none') return false;
    if (kind === 'motion' && !(mode === 'any' || (mode === 'drag' && this.mouseButtonDown >= 0))) return true;
    if (kind === 'release' && mode === 'x10') return true;
    const cell = this.cellAt(e);
    if (!cell) return true;
    this.emit(encodeMouse(kind, button, cell.col, cell.row, { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey }, core.mode(1006)));
    return true;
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
    this.listen(textarea, 'blur', () => {
      if (this.composing) clearAfterComposition = true;
      else forget();
    });
    this.listen(host.ownerDocument.body, 'pointerdown', forget, { capture: true }); // a key-row button or a click moves the cursor
    this.listen(textarea, 'keydown', (e) => {
      this.keySent = false;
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
      // ⌘C with a selection copies; other ⌘ shortcuts (paste, browser keys) stay with the browser.
      if (e.metaKey && !e.ctrlKey) {
        if (e.key.toLowerCase() === 'c' && this.orderedSelection()) { void navigator.clipboard?.writeText(this.getSelection()).catch(() => {}); e.preventDefault(); }
        return;
      }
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
      compositionStart = textarea.value;
      compositionSelectionStart = textarea.selectionStart;
      compositionSelectionEnd = textarea.selectionEnd;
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
        const now = compositionInputSeen ? plainSpaces(textarea.value) : compositionStart.slice(0, compositionSelectionStart) + text + compositionStart.slice(compositionSelectionEnd);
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
      const now = plainSpaces(textarea.value);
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
    this.listen(host, 'mousedown', (e) => {
      if (!this.options.disableStdin) e.preventDefault();
      this.focus();
      this.mouseButtonDown = e.button;
      if (this.mouseReport('press', e.button, e)) return;
      if (e.button !== 0) return;
      const cell = this.cellAt(e);
      this.selection = cell ? { anchor: cell, head: cell } : null;
      this.selecting = cell !== null;
      this.schedule();
    });
    this.listen(host, 'mousemove', (e) => {
      if (this.mouseReport('motion', this.mouseButtonDown >= 0 ? this.mouseButtonDown : 3, e)) return;
      if (!this.selecting || !this.selection) return;
      const cell = this.cellAt(e);
      if (cell) { this.selection = { anchor: this.selection.anchor, head: cell }; this.schedule(); }
    });
    this.listen(host, 'mouseup', (e) => {
      const button = this.mouseButtonDown;
      this.mouseButtonDown = -1;
      if (this.mouseReport('release', button >= 0 ? button : e.button, e)) return;
      if (!this.selecting) return;
      this.selecting = false;
      const text = this.getSelection();
      if (text) void navigator.clipboard?.writeText(text).catch(() => {});
    });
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
    this.listen(canvas, 'contextmenu', (e) => { if (this.core && trackingMode(this.core) !== 'none') e.preventDefault(); });
  }
}
