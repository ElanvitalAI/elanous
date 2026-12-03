// ELS-RIGHTCLICK-SPLIT — the attach app's side of the split-off panes. The tab's own pane keeps the app's usual attach; each
// split-off shell (SPLIT_WS) gets its own attach stream here — frames in, input / resize / scroll out — the popup terminal's
// pattern (popup-term-client.ts) for many panes. `sync` is called before each paint with the leaves on screen: new leaves
// attach, gone leaves detach (the shell keeps running — the next els reattaches), changed boxes resize the PTY.

import type { AttachFrame, AttachHandlers, Attached } from './attach-client.js';
import { fitAnsi } from './attach-view.js';

const CURSOR_HEADER = /^\[screen \d+x\d+ cursor=\(row (\d+), col (\d+), visible (true|false)\)\]\n/;
const R = '\u001b[0m';
const DIM = '\u001b[2m';

export interface SplitPanesDeps {
  readonly attach: (pane: string, size: { cols: number; rows: number }, handlers: AttachHandlers) => Attached;
  /** Repaint (a frame arrived · a stream ended). */
  readonly render: () => void;
  /** A split pane's stream ended (the shell exited or was closed): the app takes it out of the tab. */
  readonly ended: (pane: string, reason: string) => void;
  readonly note: (text: string) => void;
  /** ELS-LAYOUT-MODES: the pane's screen now (`read` op) — painted until the stream's first frame, so a fresh split shell never
   *  sits on «connecting…» while its shell starts (the stream sends a frame only when the PTY writes). */
  readonly read?: (pane: string) => Promise<string | undefined>;
}

interface One { attached: Attached; cols: number; rows: number; lines: string[]; cursor?: { row: number; col: number; visible: boolean }; back: number; framed: boolean }

export interface SplitPanes {
  readonly sync: (leaves: readonly { readonly pane: string; readonly w: number; readonly h: number }[]) => void;
  /** Exactly h rows of w cells: the pane's screen (or «connecting…»). */
  readonly render: (pane: string, w: number, h: number) => string[];
  /** The PTY cursor inside the pane (0-based), undefined = hidden or not live. */
  readonly cursor: (pane: string) => { readonly x: number; readonly y: number } | undefined;
  readonly input: (pane: string, bytes: string) => boolean;
  readonly scroll: (pane: string, lines: number) => void;
  readonly frameSeq: () => number;
  readonly dispose: () => void;
}

export function createSplitPanes(deps: SplitPanesDeps): SplitPanes {
  const live = new Map<string, One>();
  let seq = 0;
  const drop = (pane: string): void => { live.get(pane)?.attached.detach(); live.delete(pane); };
  return {
    sync(leaves) {
      const want = new Set(leaves.map((one) => one.pane));
      for (const pane of [...live.keys()]) if (!want.has(pane)) drop(pane);
      for (const leaf of leaves) {
        const cols = Math.max(1, leaf.w), rows = Math.max(1, leaf.h);
        const have = live.get(leaf.pane);
        if (have) { if (have.cols !== cols || have.rows !== rows) { have.cols = cols; have.rows = rows; have.attached.resize(cols, rows); } continue; }
        const pane = leaf.pane;
        const paint = (screen: string, back: number): void => {
          const one = live.get(pane);
          if (!one) return;
          const header = CURSOR_HEADER.exec(screen);
          if (header) one.cursor = { row: Number(header[1]), col: Number(header[2]), visible: header[3] === 'true' }; else delete one.cursor;
          one.lines = screen.replace(CURSOR_HEADER, '').replace(/^\[screen [^\]]*\]\n/, '').replace(/\n+$/, '').split('\n');
          one.back = back;
          one.framed = true;
          seq++;
          deps.render();
        };
        const onFrame = (frame: AttachFrame): void => { paint(frame.screen, frame.back); };
        const attached = deps.attach(pane, { cols, rows }, {
          onFrame,
          onEnd: (_code, reason) => { if (!live.has(pane)) return; live.delete(pane); deps.ended(pane, reason || 'the shell ended'); },
          onError: (message) => deps.note(message),
        });
        live.set(pane, { attached, cols, rows, lines: [], back: 0, framed: false });
        void deps.read?.(pane).then((screen) => { if (screen !== undefined && live.get(pane)?.framed === false) paint(screen, 0); }, () => undefined);
      }
    },
    render(pane, w, h) {
      const one = live.get(pane);
      const body = one && (one.framed || one.lines.length) ? one.lines : [`${DIM}starting a shell…${R}`];
      return Array.from({ length: h }, (_, at) => `${fitAnsi(body[at] ?? '', w)}${R}`);
    },
    cursor(pane) {
      const one = live.get(pane);
      const at = one?.cursor;
      return at && at.visible && one.back === 0 && at.row < one.rows && at.col < one.cols ? { x: at.col, y: at.row } : undefined;
    },
    input(pane, bytes) { const one = live.get(pane); if (!one) return false; one.attached.input(bytes); return true; },
    scroll(pane, lines) { live.get(pane)?.attached.scroll(lines); },
    frameSeq: () => seq,
    dispose() { for (const pane of [...live.keys()]) drop(pane); },
  };
}
