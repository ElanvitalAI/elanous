/**
 * The terminal loop every read-mostly board shares (Release Board · loop agent view): alternate screen, hidden cursor, raw keys
 * through the session's pure reducer, home + overwrite paint (no clear → no flicker), resize repaint. Refresh comes from a timer
 * (`tickMs`) and — LOOP-AGENT-SPACE, «els 가볍게» — from file events: `watch()` names files / directories whose change triggers one
 * coalesced refresh (`debounceMs`), so an event-driven view can keep its timer slow. Restores the terminal on exit.
 */
import { watch as fsWatch, type FSWatcher } from 'node:fs';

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
  // file events → one coalesced refresh
  const watchers = new Map<string, FSWatcher>();
  let pending: ReturnType<typeof setTimeout> | null = null;
  const onEvent = () => {
    if (pending) return;
    pending = setTimeout(() => { pending = null; session.refresh(); paint(); rewatch(); }, Math.max(0, o.debounceMs ?? 0));
  };
  const rewatch = () => {
    if (!o.watch) return;
    const want = new Set(o.watch());
    for (const [p, w] of watchers) if (!want.has(p)) { try { w.close(); } catch { /* gone */ } watchers.delete(p); }
    for (const p of want) {
      if (watchers.has(p)) continue;
      try { watchers.set(p, fsWatch(p, { persistent: false }, onEvent)); } catch { /* not there yet — the next refresh retries */ }
    }
  };
  out.write(`\x1b[?1049h\x1b[?25l${o.mouse ? '\x1b[?1000h\x1b[?1006h' : ''}`);
  const stdin = process.stdin;
  let done = false;
  let finish: () => void = () => {};
  const closed = new Promise<void>(r => { finish = r; });
  const stop = () => { if (done) return; done = true; finish(); };
  const onData = (d: Buffer) => { if (session.key(d.toString('utf8'))) stop(); else paint(); };
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.on('data', onData);
  stdin.resume();
  const onResize = () => paint();
  out.on('resize', onResize);
  const timer = setInterval(() => {
    void (async () => {
      if (o.onTick) await o.onTick();
      session.refresh();
      paint();
      rewatch();
    })();
  }, o.tickMs);
  session.onRepaint?.(() => { if (done) return; session.refresh(); paint(); rewatch(); });
  session.refresh();
  paint();
  rewatch();
  try { await closed; } finally {
    clearInterval(timer);
    if (pending) clearTimeout(pending);
    for (const w of watchers.values()) { try { w.close(); } catch { /* gone */ } }
    stdin.off('data', onData);
    out.off('resize', onResize);
    if (stdin.isTTY) stdin.setRawMode(false);
    stdin.pause();
    out.write(`${o.mouse ? '\x1b[?1000l\x1b[?1006l' : ''}\x1b[?25h\x1b[?1049l`);
  }
}
