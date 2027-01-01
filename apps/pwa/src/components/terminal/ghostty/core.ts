// DESKTOP-SHELL-1 slice 2 (내부 문서 `DESKTOP-APP` §4.2 · §5 1주) — libghostty-vt core.
//
// One terminal = one libghostty-vt handle (the pinned WASM in apps/pwa/public/libghostty, built by
// scripts/libghostty-wasm/build.sh). Bytes go in with `write`; `snapshot()` returns the cell grid the
// Canvas renderer draws. This is not an xterm compatibility layer and holds no React state.
//
// The ABI is read from the artifact itself (`ghostty_type_json`): every enum value and struct offset
// below is looked up by name, so a revision bump that renumbers an enum fails loudly at load instead of
// drawing garbage. Design reference: t3code apps/web/src/terminal/ghostty (MIT, Copyright (c) 2026 T3
// Tools Inc.) — that adapter targets an older ABI; this one is written against vt-1.0.2.

export interface GhosttyColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface GhosttyCell {
  /** The cell's grapheme ('' for an empty cell or the spacer tail of a wide character). */
  readonly text: string;
  /** 0 narrow · 1 wide (two columns) · 2 spacer tail · 3 spacer head. */
  readonly wide: number;
  readonly foreground: GhosttyColor;
  readonly background: GhosttyColor;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly inverse: boolean;
  readonly faint?: boolean;
  /** The program gave this cell a background of its own (transparency leaves it solid). */
  readonly ownBackground?: boolean;
}

export type GhosttyCursorShape = 'block' | 'bar' | 'underline' | 'block_hollow';

/** What a look sets in the core (src/ghostty-look). `palette` = the entries that differ from the standard 256. */
export interface GhosttyCoreLook {
  readonly palette: Readonly<Record<number, GhosttyColor>>;
  readonly cursor: GhosttyColor | null;
  readonly cursorShape: GhosttyCursorShape;
  readonly bold: GhosttyColor | 'bright' | null;
}

export interface GhosttyRow {
  readonly cells: readonly GhosttyCell[];
  /** The row's text with trailing blanks trimmed; a wide character counts once. */
  readonly text: string;
}

export interface GhosttySnapshot {
  readonly cols: number;
  readonly rows: number;
  readonly foreground: GhosttyColor;
  readonly background: GhosttyColor;
  readonly cursorX: number;
  readonly cursorY: number;
  readonly cursorVisible: boolean;
  /** Set by the program (OSC 12) or the look; null = none. */
  readonly cursorColor?: GhosttyColor | null;
  readonly cursorShape?: GhosttyCursorShape;
  /** true while the program is on the alternate screen (DEC 1049/47/1047). */
  readonly alternateScreen: boolean;
  readonly rowData: readonly GhosttyRow[];
}

type WasmFn = (...args: Array<number | bigint>) => number | bigint;

interface TypeEntry {
  readonly kind: string;
  readonly size?: number;
  readonly values?: Readonly<Record<string, number>>;
  readonly fields?: Readonly<Record<string, { readonly offset: number; readonly size: number }>>;
  readonly bits?: Readonly<Record<string, { readonly lsb: number; readonly width: number }>>;
}

interface TypeJson {
  readonly library_version: string;
  readonly types: Readonly<Record<string, TypeEntry>>;
}

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

/** The singleton WASM instance plus the ABI read from its own type description. */
export class GhosttyRuntime {
  readonly version: string;
  private readonly exports: WebAssembly.Exports;
  private readonly memory: WebAssembly.Memory;
  private readonly types: Readonly<Record<string, TypeEntry>>;
  private readonly ptyWriters = new Map<number, (bytes: Uint8Array) => void>();
  private writePtySlot = -1;

  private constructor(instance: WebAssembly.Instance) {
    this.exports = instance.exports;
    const memory = instance.exports.memory;
    if (!(memory instanceof WebAssembly.Memory)) throw new Error('libghostty-vt did not export its memory');
    this.memory = memory;
    const pointer = this.call('ghostty_type_json') as number;
    const json = JSON.parse(this.cString(pointer)) as TypeJson;
    this.types = json.types;
    this.version = json.library_version;
  }

  /** Instantiates from the artifact bytes (no imports: the pinned build is freestanding). */
  static fromBytes(bytes: BufferSource): GhosttyRuntime {
    return new GhosttyRuntime(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}));
  }

  call(name: string, ...args: Array<number | bigint>): number | bigint {
    const fn = this.exports[name];
    if (typeof fn !== 'function') throw new Error(`libghostty-vt export is unavailable: ${name}`);
    return (fn as WasmFn)(...args);
  }

  /** Enum value by type and member name, e.g. enumValue('GhosttyRenderStateData', 'COLS'). */
  enumValue(type: string, member: string): number {
    const value = this.types[type]?.values?.[member];
    if (value === undefined) throw new Error(`libghostty-vt enum is unavailable: ${type}.${member}`);
    return value;
  }

  field(type: string, name: string): { readonly offset: number; readonly size: number } {
    const field = this.types[type]?.fields?.[name];
    if (!field) throw new Error(`libghostty-vt field is unavailable: ${type}.${name}`);
    return field;
  }

  bits(type: string, name: string): { readonly lsb: number; readonly width: number } {
    const bits = this.types[type]?.bits?.[name];
    if (!bits) throw new Error(`libghostty-vt bit field is unavailable: ${type}.${name}`);
    return bits;
  }

  size(type: string): number {
    const size = this.types[type]?.size;
    if (size === undefined) throw new Error(`libghostty-vt type size is unavailable: ${type}`);
    return size;
  }

  alloc(size: number): number {
    const pointer = this.call('ghostty_wasm_alloc', size) as number;
    if (pointer === 0) throw new Error(`libghostty-vt failed to allocate ${size} bytes`);
    this.bytes(pointer, size).fill(0);
    return pointer;
  }

  free(pointer: number, size: number): void {
    if (pointer !== 0) this.call('ghostty_wasm_free', pointer, size);
  }

  allocOpaque(): number {
    const slot = this.call('ghostty_wasm_alloc_opaque') as number;
    if (slot === 0) throw new Error('libghostty-vt failed to allocate an opaque slot');
    this.view().setUint32(slot, 0, true);
    return slot;
  }

  freeOpaque(slot: number): void {
    if (slot !== 0) this.call('ghostty_wasm_free_opaque', slot);
  }

  /**
   * Routes the terminal's own replies (DSR cursor report, DA, DECRPM, OSC colour answers …) for one
   * terminal handle to `writer`; null removes it. libghostty calls WRITE_PTY through its indirect function
   * table, so one trampoline — a 4-byte-param WASM function that re-exports a JS import — is installed per
   * runtime and dispatches by handle.
   */
  setPtyWriter(handle: number, writer: ((bytes: Uint8Array) => void) | null): void {
    if (!writer) { this.ptyWriters.delete(handle); return; }
    this.ptyWriters.set(handle, writer);
    if (this.writePtySlot < 0) {
      const table = this.exports.__indirect_function_table;
      if (!(table instanceof WebAssembly.Table)) throw new Error('libghostty-vt did not export its function table');
      const trampoline = new WebAssembly.Instance(new WebAssembly.Module(WRITE_PTY_TRAMPOLINE), {
        e: { f: (terminal: number, _userdata: number, pointer: number, length: number) => {
          const target = this.ptyWriters.get(terminal);
          if (target && length > 0) target(this.bytes(pointer, length).slice());
        } },
      });
      const slot = table.grow(1);
      table.set(slot, trampoline.exports.f as never);
      this.writePtySlot = slot;
    }
    this.call('ghostty_terminal_set', handle, this.enumValue('GhosttyTerminalOption', 'WRITE_PTY'), this.writePtySlot);
  }

  /** Fresh views every call: a memory grow detaches the old buffer. */
  view(): DataView {
    return new DataView(this.memory.buffer);
  }

  bytes(pointer: number, size: number): Uint8Array {
    return new Uint8Array(this.memory.buffer, pointer, size);
  }

  private cString(pointer: number): string {
    const all = new Uint8Array(this.memory.buffer);
    let end = pointer;
    while (end < all.length && all[end] !== 0) end += 1;
    return decoder.decode(all.subarray(pointer, end));
  }
}

/** (module (import "e" "f" (func (param i32 i32 i32 i32))) (export "f" (func 0))) — GhosttyTerminalWritePtyFn. */
const WRITE_PTY_TRAMPOLINE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x08, 0x01, 0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x00,
  0x02, 0x07, 0x01, 0x01, 0x65, 0x01, 0x66, 0x00, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00,
]);

let runtimePromise: Promise<GhosttyRuntime> | null = null;

/** Browser loader: the asset is served by the PWA static export under its basePath. */
export function loadGhosttyRuntime(url = '/app/libghostty/ghostty-vt.wasm'): Promise<GhosttyRuntime> {
  runtimePromise ??= fetch(url)
    .then(async (response) => {
      if (!response.ok) throw new Error(`Unable to load libghostty-vt (${response.status})`);
      return GhosttyRuntime.fromBytes(await response.arrayBuffer());
    })
    .catch((error: unknown) => {
      runtimePromise = null;
      throw error;
    });
  return runtimePromise;
}

const SCRATCH_BYTES = 64;
const PALETTE_BYTES = 256 * 3;
const CURSOR_SHAPES = { BAR: 'bar', BLOCK: 'block', UNDERLINE: 'underline', BLOCK_HOLLOW: 'block_hollow' } as const;
const SCROLLBACK_MAX_BYTES = 10_000_000;

export class GhosttyTerminalCore {
  private readonly rt: GhosttyRuntime;
  private terminalSlot = 0;
  private terminal = 0;
  private renderStateSlot = 0;
  private renderState = 0;
  private rowIteratorSlot = 0;
  private rowCellsSlot = 0;
  private scratch = 0;
  private codepoints = 0;
  private codepointCapacity = 0;
  private disposed = false;
  private bold: GhosttyColor | 'bright' | null = null;
  private readonly cursorShapes: ReadonlyMap<number, GhosttyCursorShape>;

  private readonly k: {
    readonly success: number;
    readonly rs: (name: string) => number;
    readonly row: (name: string) => number;
    readonly cell: (name: string) => number;
    readonly term: (name: string) => number;
    readonly styleFlags: number;
    readonly styleSize: number;
    readonly bold: number;
    readonly italic: number;
    readonly faint: number;
    readonly fgTag: number;
    readonly fgValue: number;
    readonly fromPalette: number;
    readonly inverse: number;
    readonly underlineLsb: number;
    readonly underlineWidth: number;
    readonly wideLsb: number;
    readonly bufPtr: number;
    readonly bufCap: number;
    readonly bufLen: number;
  };

  constructor(runtime: GhosttyRuntime, cols: number, rows: number) {
    this.rt = runtime;
    const rt = runtime;
    this.cursorShapes = new Map(Object.entries(CURSOR_SHAPES).map(([name, shape]) => [rt.enumValue('GhosttyCursorStyle', name), shape]));
    this.k = {
      success: rt.enumValue('GhosttyResult', 'SUCCESS'),
      rs: (name) => rt.enumValue('GhosttyRenderStateData', name),
      row: (name) => rt.enumValue('GhosttyRenderStateRowData', name),
      cell: (name) => rt.enumValue('GhosttyRenderStateRowCellsData', name),
      term: (name) => rt.enumValue('GhosttyTerminalData', name),
      styleFlags: rt.field('GhosttyStyle', 'flags').offset,
      styleSize: rt.size('GhosttyStyle'),
      bold: rt.bits('GhosttyStyleFlags', 'bold').lsb,
      italic: rt.bits('GhosttyStyleFlags', 'italic').lsb,
      faint: rt.bits('GhosttyStyleFlags', 'faint').lsb,
      fgTag: rt.field('GhosttyStyle', 'fg_color').offset + rt.field('GhosttyStyleColor', 'tag').offset,
      fgValue: rt.field('GhosttyStyle', 'fg_color').offset + rt.field('GhosttyStyleColor', 'value').offset,
      fromPalette: rt.enumValue('GhosttyStyleColorTag', 'PALETTE'),
      inverse: rt.bits('GhosttyStyleFlags', 'inverse').lsb,
      underlineLsb: rt.bits('GhosttyStyleFlags', 'underline').lsb,
      underlineWidth: rt.bits('GhosttyStyleFlags', 'underline').width,
      wideLsb: rt.bits('GhosttyCell', 'wide').lsb,
      bufPtr: rt.field('GhosttyCodepointBuffer', 'ptr').offset,
      bufCap: rt.field('GhosttyCodepointBuffer', 'cap').offset,
      bufLen: rt.field('GhosttyCodepointBuffer', 'len').offset,
    };
    try {
      this.scratch = rt.alloc(SCRATCH_BYTES);
      this.terminalSlot = rt.allocOpaque();
      this.ok('ghostty_terminal_new', rt.call('ghostty_terminal_new', 0, this.terminalSlot, clampDim(cols), clampDim(rows)));
      this.terminal = rt.view().getUint32(this.terminalSlot, true);
      this.renderStateSlot = rt.allocOpaque();
      this.ok('ghostty_render_state_new', rt.call('ghostty_render_state_new', 0, this.renderStateSlot));
      this.renderState = rt.view().getUint32(this.renderStateSlot, true);
      this.rowIteratorSlot = rt.allocOpaque();
      this.ok('ghostty_render_state_row_iterator_new', rt.call('ghostty_render_state_row_iterator_new', 0, this.rowIteratorSlot));
      this.rowCellsSlot = rt.allocOpaque();
      this.ok('ghostty_render_state_row_cells_new', rt.call('ghostty_render_state_row_cells_new', 0, this.rowCellsSlot));
      this.countWholeLetters();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Feeds PTY output (raw bytes or text). Split escape sequences across calls are fine. */
  write(data: string | Uint8Array): void {
    this.ensureActive();
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    if (bytes.length === 0) return;
    const pointer = this.rt.alloc(bytes.length);
    try {
      this.rt.bytes(pointer, bytes.length).set(bytes);
      this.rt.call('ghostty_terminal_vt_write', this.terminal, pointer, bytes.length);
    } finally {
      this.rt.free(pointer, bytes.length);
    }
  }

  /** Mode 2027, on by default in the Ghostty app and off in the library: «🛰️» takes two columns, as els and the agents count it.
   *  Without it a row with such a picture moved one column to the left behind it (the CEO's screen, 12-28). */
  private countWholeLetters(): void {
    this.write('\x1b[?2027h');
  }

  /** Full reset (RIS) then replay — how a viewer applies an els `pty-snapshot` on (re)attach. */
  resetAndWrite(data: string | Uint8Array): void {
    this.ensureActive();
    this.rt.call('ghostty_terminal_reset', this.terminal);
    this.countWholeLetters();
    this.write(data);
  }

  resize(cols: number, rows: number, cellWidthPx = 1, cellHeightPx = 1): void {
    this.ensureActive();
    this.ok('ghostty_terminal_resize', this.rt.call('ghostty_terminal_resize', this.terminal, clampDim(cols), clampDim(rows), Math.max(1, Math.round(cellWidthPx)), Math.max(1, Math.round(cellHeightPx))));
  }

  /** The raw libghostty terminal handle — for the key encoder in ./input.ts. */
  get handle(): number {
    this.ensureActive();
    return this.terminal;
  }

  get runtime(): GhosttyRuntime {
    return this.rt;
  }

  /** DEC private mode state (e.g. 2004 bracketed paste, 1000/1002/1003 mouse, 1006 SGR mouse). */
  mode(mode: number): boolean {
    this.ensureActive();
    const rt = this.rt;
    rt.bytes(this.scratch, 4).fill(0);
    rt.view().setUint16(this.scratch, mode & 0x7fff, true);
    const result = rt.call('ghostty_terminal_get', this.terminal, this.k.term('MODE'), this.scratch);
    return Number(result) === this.k.success && rt.bytes(this.scratch + 2, 1)[0] !== 0;
  }

  /** The terminal's replies to queries (bytes destined for the PTY); null stops them. */
  onPtyWrite(writer: ((bytes: Uint8Array) => void) | null): void {
    this.ensureActive();
    this.rt.setPtyWriter(this.terminal, writer);
  }

  /** true while the program is on the alternate screen. */
  alternateScreen(): boolean {
    this.ensureActive();
    this.rt.view().setUint32(this.scratch, 0, true);
    this.ok('ghostty_terminal_get(active screen)', this.rt.call('ghostty_terminal_get', this.terminal, this.k.term('ACTIVE_SCREEN'), this.scratch));
    return this.rt.view().getUint32(this.scratch, true) !== 0;
  }

  /** Scrollback position: total rows, the viewport's first row, and the viewport height. */
  scrollbar(): { readonly total: number; readonly offset: number; readonly len: number } {
    this.ensureActive();
    const rt = this.rt;
    rt.bytes(this.scratch, 24).fill(0);
    this.ok('ghostty_terminal_get(scrollbar)', rt.call('ghostty_terminal_get', this.terminal, this.k.term('SCROLLBAR'), this.scratch));
    const view = rt.view();
    return { total: Number(view.getBigUint64(this.scratch, true)), offset: Number(view.getBigUint64(this.scratch + 8, true)), len: Number(view.getBigUint64(this.scratch + 16, true)) };
  }

  /**
   * How many lines stay above the screen. The core alone keeps 10,000 bytes (326 lines of 200 columns), and its byte limit
   * goes before a line limit: both are set. Memory is taken as lines come; the bound is for lines where every word has its colour.
   */
  setScrollback(lines: number): void {
    this.ensureActive();
    const rt = this.rt;
    for (const [option, value] of [['SCROLLBACK_MAX_BYTES', SCROLLBACK_MAX_BYTES], ['SCROLLBACK_MAX_LINES', lines]] as const) {
      rt.view().setUint32(this.scratch, value, true);
      this.ok(`ghostty_terminal_set(${option})`, rt.call('ghostty_terminal_set', this.terminal, rt.enumValue('GhosttyTerminalOption', option), this.scratch));
    }
  }

  /** Moves the viewport by `delta` rows (negative = up into scrollback); 'bottom' returns to the live screen. */
  scrollViewport(delta: number | 'bottom'): void {
    this.ensureActive();
    const rt = this.rt;
    rt.bytes(this.scratch, 24).fill(0);
    const tag = rt.enumValue('GhosttyTerminalScrollViewportTag', delta === 'bottom' ? 'BOTTOM' : 'DELTA');
    rt.view().setUint32(this.scratch, tag, true);
    if (delta !== 'bottom') rt.view().setInt32(this.scratch + rt.field('GhosttyTerminalScrollViewport', 'value').offset, Math.trunc(delta), true);
    rt.call('ghostty_terminal_scroll_viewport', this.terminal, this.scratch);
  }

  /** Sets the default foreground/background (the theme); explicit SGR colours are unaffected. */
  setDefaultColors(foreground: GhosttyColor, background: GhosttyColor): void {
    this.ensureActive();
    const rt = this.rt;
    for (const [option, color] of [['COLOR_FOREGROUND', foreground], ['COLOR_BACKGROUND', background]] as const) {
      rt.bytes(this.scratch, 3).set([color.r, color.g, color.b]);
      rt.call('ghostty_terminal_set', this.terminal, rt.enumValue('GhosttyTerminalOption', option), this.scratch);
    }
  }

  /** The colours and the cursor of a look; null = the core's own. What a program set by itself (OSC 4, OSC 12, DECSCUSR) stays. */
  setLook(look: GhosttyCoreLook | null): void {
    this.ensureActive();
    const rt = this.rt;
    const option = (name: string) => rt.enumValue('GhosttyTerminalOption', name);
    const colors = rt.alloc(PALETTE_BYTES);
    try {
      rt.call('ghostty_color_palette_default', colors);
      for (const [index, color] of Object.entries(look?.palette ?? {})) rt.bytes(colors + Number(index) * 3, 3).set([color.r, color.g, color.b]);
      this.ok('ghostty_terminal_set(COLOR_PALETTE)', rt.call('ghostty_terminal_set', this.terminal, option('COLOR_PALETTE'), colors));
      if (look?.cursor) rt.bytes(this.scratch, 3).set([look.cursor.r, look.cursor.g, look.cursor.b]);
      this.ok('ghostty_terminal_set(COLOR_CURSOR)', rt.call('ghostty_terminal_set', this.terminal, option('COLOR_CURSOR'), look?.cursor ? this.scratch : 0));
      const shape = [...this.cursorShapes].find(([, name]) => name === (look?.cursorShape ?? 'block'))![0];
      rt.view().setUint32(this.scratch, shape, true);
      this.ok('ghostty_terminal_set(DEFAULT_CURSOR_STYLE)', rt.call('ghostty_terminal_set', this.terminal, option('DEFAULT_CURSOR_STYLE'), this.scratch));
    } finally { rt.free(colors, PALETTE_BYTES); }
    this.bold = look?.bold ?? null;
  }

  /** «bold-color» as Ghostty applies it: the first eight colours become their bright ones, the plain text colour the given one. */
  private boldColor(paletteIndex: number, foreground: GhosttyColor, plain: GhosttyColor, palette: () => Uint8Array): GhosttyColor {
    if (!this.bold) return foreground;
    if (paletteIndex >= 0) { if (paletteIndex > 7) return foreground; const at = (paletteIndex + 8) * 3, all = palette(); return { r: all[at]!, g: all[at + 1]!, b: all[at + 2]! }; }
    return this.bold !== 'bright' && foreground.r === plain.r && foreground.g === plain.g && foreground.b === plain.b ? this.bold : foreground;
  }

  /** The 256 colours as they are now. */
  private currentPalette(): Uint8Array {
    const pointer = this.rt.alloc(PALETTE_BYTES);
    try {
      this.ok('ghostty_render_state_get(palette)', this.rt.call('ghostty_render_state_get', this.renderState, this.k.rs('COLOR_PALETTE'), pointer));
      return this.rt.bytes(pointer, PALETTE_BYTES).slice();
    } finally { this.rt.free(pointer, PALETTE_BYTES); }
  }

  snapshot(): GhosttySnapshot {
    this.ensureActive();
    const rt = this.rt;
    const k = this.k;
    this.ok('ghostty_render_state_update', rt.call('ghostty_render_state_update', this.renderState, this.terminal));
    const cols = this.stateU16(k.rs('COLS'));
    const rows = this.stateU16(k.rs('ROWS'));
    const foreground = this.stateColor(k.rs('COLOR_FOREGROUND')) ?? { r: 255, g: 255, b: 255 };
    const background = this.stateColor(k.rs('COLOR_BACKGROUND')) ?? { r: 0, g: 0, b: 0 };
    const cursorInViewport = this.stateBool(k.rs('CURSOR_VIEWPORT_HAS_VALUE'));
    const cursorX = cursorInViewport ? this.stateU16(k.rs('CURSOR_VIEWPORT_X')) : -1;
    const cursorY = cursorInViewport ? this.stateU16(k.rs('CURSOR_VIEWPORT_Y')) : -1;
    const cursorVisible = cursorInViewport && this.stateBool(k.rs('CURSOR_VISIBLE'));
    const cursorColor = this.stateBool(k.rs('COLOR_CURSOR_HAS_VALUE')) ? this.stateColor(k.rs('COLOR_CURSOR')) : null;
    rt.view().setUint32(this.scratch, 0, true);
    this.ok('ghostty_render_state_get(cursor style)', rt.call('ghostty_render_state_get', this.renderState, k.rs('CURSOR_VISUAL_STYLE'), this.scratch));
    const cursorShape = this.cursorShapes.get(rt.view().getUint32(this.scratch, true)) ?? 'block';
    let palette: Uint8Array | undefined;
    const paletteNow = (): Uint8Array => (palette ??= this.currentPalette());
    rt.view().setUint32(this.scratch, 0, true);
    this.ok('ghostty_terminal_get(active screen)', rt.call('ghostty_terminal_get', this.terminal, k.term('ACTIVE_SCREEN'), this.scratch));
    const alternateScreen = rt.view().getUint32(this.scratch, true) !== 0;

    this.ok('ghostty_render_state_get(row iterator)', rt.call('ghostty_render_state_get', this.renderState, k.rs('ROW_ITERATOR'), this.rowIteratorSlot));
    const iterator = rt.view().getUint32(this.rowIteratorSlot, true);
    const rowData: GhosttyRow[] = [];
    while (rowData.length < rows && rt.call('ghostty_render_state_row_iterator_next', iterator) !== 0) {
      rowData.push(this.readRow(iterator, cols, foreground, background, paletteNow));
    }
    while (rowData.length < rows) rowData.push(emptyRow(cols, foreground, background));
    return { cols, rows, foreground, background, cursorX, cursorY, cursorVisible, cursorColor, cursorShape, alternateScreen, rowData };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const rt = this.rt;
    const view = rt.view();
    if (this.rowCellsSlot) {
      const cells = view.getUint32(this.rowCellsSlot, true);
      if (cells) rt.call('ghostty_render_state_row_cells_free', cells);
    }
    if (this.rowIteratorSlot) {
      const it = view.getUint32(this.rowIteratorSlot, true);
      if (it) rt.call('ghostty_render_state_row_iterator_free', it);
    }
    if (this.terminal) rt.setPtyWriter(this.terminal, null);
    if (this.renderState) rt.call('ghostty_render_state_free', this.renderState);
    if (this.terminal) rt.call('ghostty_terminal_free', this.terminal);
    for (const slot of [this.rowCellsSlot, this.rowIteratorSlot, this.renderStateSlot, this.terminalSlot]) rt.freeOpaque(slot);
    rt.free(this.codepoints, this.codepointCapacity);
    rt.free(this.scratch, SCRATCH_BYTES);
  }

  private readRow(iterator: number, cols: number, defaultFg: GhosttyColor, defaultBg: GhosttyColor, palette: () => Uint8Array): GhosttyRow {
    const rt = this.rt;
    const k = this.k;
    this.ok('ghostty_render_state_row_get(cells)', rt.call('ghostty_render_state_row_get', iterator, k.row('CELLS'), this.rowCellsSlot));
    const cellsIt = rt.view().getUint32(this.rowCellsSlot, true);
    const cells: GhosttyCell[] = [];
    while (cells.length < cols && rt.call('ghostty_render_state_row_cells_next', cellsIt) !== 0) {
      // Raw cell → wide (packed u64 bit field).
      this.ok('row_cells_get(raw)', rt.call('ghostty_render_state_row_cells_get', cellsIt, k.cell('RAW'), this.scratch));
      const raw = rt.view().getBigUint64(this.scratch, true);
      const wide = Number((raw >> BigInt(k.wideLsb)) & 3n);
      // Grapheme codepoints.
      rt.view().setUint32(this.scratch, 0, true);
      this.ok('row_cells_get(graphemes len)', rt.call('ghostty_render_state_row_cells_get', cellsIt, k.cell('GRAPHEMES_LEN'), this.scratch));
      const length = rt.view().getUint32(this.scratch, true);
      const text = length > 0 ? this.readGraphemes(cellsIt, length) : '';
      // Style flags.
      rt.bytes(this.scratch, k.styleSize).fill(0);
      this.ok('row_cells_get(style)', rt.call('ghostty_render_state_row_cells_get', cellsIt, k.cell('STYLE'), this.scratch));
      const flags = rt.view().getUint16(this.scratch + k.styleFlags, true);
      const paletteIndex = rt.bytes(this.scratch + k.fgTag, 1)[0] === k.fromPalette ? rt.bytes(this.scratch + k.fgValue, 1)[0]! : -1;
      const bit = (lsb: number) => ((flags >> lsb) & 1) === 1;
      const underline = ((flags >> k.underlineLsb) & ((1 << k.underlineWidth) - 1)) !== 0;
      // Resolved colours (NO_VALUE = the default colour). The render state does not apply SGR 7, so
      // inverse swaps here and the renderer only ever draws resolved colours.
      const own = this.cellColor(cellsIt, k.cell('BG_COLOR'));
      let background = own ?? defaultBg;
      let foreground = this.cellColor(cellsIt, k.cell('FG_COLOR')) ?? defaultFg;
      if (bit(k.bold)) foreground = this.boldColor(paletteIndex, foreground, defaultFg, palette);
      const inverse = bit(k.inverse);
      if (inverse) [foreground, background] = [background, foreground];
      cells.push({ text, wide, foreground, background, bold: bit(k.bold), italic: bit(k.italic), underline, inverse, faint: bit(k.faint), ownBackground: own !== null });
    }
    while (cells.length < cols) cells.push(emptyCell(defaultFg, defaultBg));
    return { cells, text: cells.map((c) => (c.wide === 2 ? '' : c.text || ' ')).join('').trimEnd() };
  }

  private readGraphemes(cellsIt: number, length: number): string {
    const rt = this.rt;
    const k = this.k;
    const need = length * 4;
    if (need > this.codepointCapacity) {
      rt.free(this.codepoints, this.codepointCapacity);
      this.codepointCapacity = Math.max(need, this.codepointCapacity * 2, 64);
      this.codepoints = rt.alloc(this.codepointCapacity);
    }
    const buffer = this.scratch + 32;
    const view = rt.view();
    view.setUint32(buffer + k.bufPtr, this.codepoints, true);
    view.setUint32(buffer + k.bufCap, this.codepointCapacity / 4, true);
    view.setUint32(buffer + k.bufLen, 0, true);
    if (rt.call('ghostty_render_state_row_cells_get', cellsIt, k.cell('GRAPHEMES_BUF'), buffer) !== k.success) return '';
    const after = rt.view();
    const count = Math.min(after.getUint32(buffer + k.bufLen, true), length);
    const codes: number[] = [];
    for (let i = 0; i < count; i += 1) codes.push(after.getUint32(this.codepoints + i * 4, true));
    return String.fromCodePoint(...codes);
  }

  private cellColor(cellsIt: number, key: number): GhosttyColor | null {
    this.rt.bytes(this.scratch, 3).fill(0);
    if (this.rt.call('ghostty_render_state_row_cells_get', cellsIt, key, this.scratch) !== this.k.success) return null;
    return this.readColor(this.scratch);
  }

  private stateU16(key: number): number {
    this.rt.view().setUint16(this.scratch, 0, true);
    this.ok('ghostty_render_state_get', this.rt.call('ghostty_render_state_get', this.renderState, key, this.scratch));
    return this.rt.view().getUint16(this.scratch, true);
  }

  private stateBool(key: number): boolean {
    this.rt.bytes(this.scratch, 1)[0] = 0;
    return this.rt.call('ghostty_render_state_get', this.renderState, key, this.scratch) === this.k.success && this.rt.bytes(this.scratch, 1)[0] !== 0;
  }

  private stateColor(key: number): GhosttyColor | null {
    this.rt.bytes(this.scratch, 3).fill(0);
    if (this.rt.call('ghostty_render_state_get', this.renderState, key, this.scratch) !== this.k.success) return null;
    return this.readColor(this.scratch);
  }

  private readColor(pointer: number): GhosttyColor {
    const b = this.rt.bytes(pointer, 3);
    return { r: b[0]!, g: b[1]!, b: b[2]! };
  }

  private ok(operation: string, result: number | bigint): void {
    if (Number(result) !== this.k.success) throw new Error(`${operation} failed with result ${String(result)}`);
  }

  private ensureActive(): void {
    if (this.disposed) throw new Error('libghostty-vt terminal has been disposed');
  }
}

function clampDim(value: number): number {
  return Math.max(1, Math.min(65_535, Math.floor(value)));
}

function emptyCell(foreground: GhosttyColor, background: GhosttyColor): GhosttyCell {
  return { text: '', wide: 0, foreground, background, bold: false, italic: false, underline: false, inverse: false };
}

function emptyRow(cols: number, foreground: GhosttyColor, background: GhosttyColor): GhosttyRow {
  return { cells: Array.from({ length: cols }, () => emptyCell(foreground, background)), text: '' };
}
