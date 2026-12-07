/**
 * The terminal loop every read-mostly board shares (Release Board · loop agent view): alternate screen, hidden cursor, raw keys
 * through the session's pure reducer, home + overwrite paint (no clear → no flicker), resize repaint. Refresh comes from a timer
 * (`tickMs`) and — LOOP-AGENT-SPACE, «els 가볍게» — from file events: `watch()` names files / directories whose change triggers one
 * coalesced refresh (`debounceMs`), so an event-driven view can keep its timer slow. Restores the terminal on exit.
 */
import { watch as fsWatch, type FSWatcher } from 'node:fs';

export interface BoardVisibility {
  /** Report the current visibility on subscription, then report changes until disposed. */
  subscribe(report: (visible: boolean) => void): () => void;
}

export interface BoardTerminalSession {
  refresh(): void;
  frame(width: number, height: number): string[];
  /** Returns true to quit. */
  key(data: string): boolean;
  /** LOOP-TAB-TALK: an async step (a sent line's result) asks for one refresh ⊕ repaint — the session keeps the callback. */
  onRepaint?(repaint: () => void): void;
}

export interface BoardTerminalOptions {
  readonly width?: number;
  readonly height?: number;
  /** Timer refresh period (ms). */
  readonly tickMs: number;
  /** Runs before each timer refresh (replay step). */
  readonly onTick?: () => Promise<void>;
  readonly colorize?: (line: string) => string;
  /** Paths whose change triggers a refresh (missing paths are skipped · re-read after every refresh). */
  readonly watch?: () => readonly string[];
  readonly debounceMs?: number;
  /** Return false to drop a watch event before it schedules a collection (LOOP-VIEW-CPU-DIET). */
  readonly acceptWatchEvent?: (path: string, filename: string | null) => boolean;
  /** Timer ticks repaint cached data without collecting (ages are derived from the clock at paint). */
  readonly paintOnlyTick?: boolean;
  /** Session repaint requests (async history / talk results) paint without collecting. */
  readonly paintOnlyRepaint?: boolean;
  readonly visibility?: BoardVisibility;
  /** LOOP-VIEW-HISTORY: SGR mouse reporting on (the wheel arrives as keys «ESC[<64;x;yM» / «ESC[<65;x;yM») — off again on exit. */
  readonly mouse?: boolean;
}

export async function runBoardTerminal(session: BoardTerminalSession, o: BoardTerminalOptions): Promise<void> {
  const out = process.stdout;
  const size = () => ({ w: o.width ?? out.columns ?? 120, h: o.height ?? out.rows ?? 36 });
  const tty = out.isTTY;
  const paint = () => {
    const { w, h } = size();
    const lines = session.frame(w, h).map(l => (tty && o.colorize ? o.colorize(l) : l));
    out.write(`\x1b[H${lines.map(l => `${l}\x1b[K`).join('\r\n')}\x1b[J`);
  };
  out.write(`\x1b[?1049h\x1b[?25l${o.mouse ? '\x1b[?1000h\x1b[?1006h' : ''}`);
  const board = startBoardRefresh(() => session.refresh(), paint, o);
  const stdin = process.stdin;
  let done = false;
  let finish: () => void = () => {};
  const closed = new Promise<void>(r => { finish = r; });
  const stop = () => { if (done) return; done = true; finish(); };
  const onData = (d: Buffer) => { if (session.key(d.toString('utf8'))) stop(); else board.paint(); };
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.on('data', onData);
  stdin.resume();
  out.on('resize', board.paint);
  session.onRepaint?.(board.repaint);
  try { await closed; } finally {
    board.dispose();
    stdin.off('data', onData);
    out.off('resize', board.paint);
    if (stdin.isTTY) stdin.setRawMode(false);
    stdin.pause();
    out.write(`${o.mouse ? '\x1b[?1000l\x1b[?1006l' : ''}\x1b[?25h\x1b[?1049l`);
  }
}

/** Owns the data watchers and the age timer for a single terminal board · collects only while visible. */
export function startBoardRefresh(collect: () => void, draw: () => void, o: BoardTerminalOptions) {
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let visible = false;
  let disposed = false;
  const paint = () => { if (visible) draw(); };
  const rewatch = () => {
    if (!visible) return;
    const want = new Set(o.watch?.());
    for (const [path, watcher] of watchers) {
      if (want.has(path)) continue;
      watcher.close();
      watchers.delete(path);
    }
    for (const path of want) {
      if (watchers.has(path)) continue;
      try {
        const watcher = fsWatch(path, { persistent: false }, (_event, name) => { if (visible) core.event(path, name); });
        watchers.set(path, watcher);
        watcher.on('error', () => {
          if (watchers.get(path) !== watcher) return;
          watcher.close();
          watchers.delete(path);
        });
      } catch { /* A missing path is retried during the next refresh. */ }
    }
  };
  const core = boardRefreshes({ refresh: collect }, o, paint, rewatch);
  const refresh = () => { if (visible) core.redraw(true); };
  const repaint = () => { if (visible) core.repaint(); };
  const suspend = () => {
    clearInterval(timer);
    core.close();
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
  const resume = () => {
    timer = setInterval(() => { if (visible) void core.tick(); }, o.tickMs);
    refresh();
  };
  const setVisible = (next: boolean) => {
    if (disposed || visible === next) return;
    visible = next;
    if (visible) resume();
    else suspend();
  };
  const unsubscribe = o.visibility?.subscribe(setVisible);
  if (!o.visibility) setVisible(true);
  return { refresh, repaint, paint, dispose() {
    if (disposed) return;
    setVisible(false);
    disposed = true;
    unsubscribe?.();
  } };
}

/** The refresh policy shared by the real terminal and simulated watch sources (LOOP-VIEW-CPU-DIET). */
export function boardRefreshes(session: Pick<BoardTerminalSession, 'refresh'>, o: BoardTerminalOptions, paint: () => void, rewatch: () => void) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const redraw = (collect: boolean) => {
    if (collect) session.refresh();
    paint();
    rewatch();
  };
  return {
    redraw,
    event(path: string, filename: string | null) {
      if (pending !== undefined || o.acceptWatchEvent?.(path, filename) === false) return;
      pending = setTimeout(() => {
        pending = undefined;
        redraw(true);
      }, Math.max(0, o.debounceMs ?? 0));
    },
    async tick() {
      if (o.onTick) await o.onTick();
      redraw(!o.paintOnlyTick);
    },
    repaint: () => redraw(!o.paintOnlyRepaint),
    close: () => { clearTimeout(pending); pending = undefined; },
  };
}
