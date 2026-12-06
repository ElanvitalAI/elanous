// ELS-RIGHT-SIDETAB (대표 12-02 10:2x «특히 쉘을 많이 쓸 것 같다») — the shell view of the right slot: a real PTY shell beside
// the tab. The PTY is an ordinary els pane (spawned through the server's holder like every pane), kept in the reserved
// workspace SIDE_SHELL_WS that the attach view never lists — the popup terminal's pattern (popup-term-client.ts), with its own
// workspace so the two never share one shell. It starts in the selected tab's folder and then KEEPS its state: switching tabs
// does not cd (a half-typed command, a running job or a venv would be lost). ctrl+b . types «cd -- '<tab folder>'» + Enter
// on request. Leaving els detaches only; the next els reuses the live side shell.

import type { AttachFrame, AttachHandlers, Attached } from '../attach-client.js';
import { fitAnsi } from '../attach-view.js';
import { clampCell, highlightSelection, selectionText, type PaneSelection } from '../pane-selection.js';
import type { RightView, RightViewDeps, RightWhere } from '../right-panel.js';

// The reserved workspace and title now live with the side-shell op (src/els/side-shell.ts — the server finds the same pane).
export { SIDE_SHELL_TITLE, SIDE_SHELL_WS } from '../side-shell.js';

const CURSOR_HEADER = /^\[screen \d+x\d+ cursor=\(row (\d+), col (\d+), visible (true|false)\)\]\n/;
const R = '\u001b[0m';
const DIM = '\u001b[2m';
const CYAN = '\u001b[36m';
const BOLD = '\u001b[1m';
const YELLOW = '\u001b[33m';

/** What the shell view needs from the attach app (RightViewDeps.shell). */
export interface ShellDeps {
  readonly attach: (pane: string, size: { cols: number; rows: number }, handlers: AttachHandlers) => Attached;
  /** A live side shell from the latest listing (reused across els restarts), or undefined. */
  readonly livePane: () => string | undefined;
  /** ELN-INPUT-API §4: which shell the selected tab pairs with (`side-shell:<pane>` or the shared `side-shell`) — when it
   *  changes, the view shows that shell (the one shown before keeps running). Absent = one shell for every tab. */
  readonly key?: () => string;
  /** Start a side shell in `cwd` (SIDE_SHELL_WS); resolves to its pane id. */
  readonly create: (cwd: string) => Promise<string | undefined>;
  /** ELS-SIDE-SHELL-PTY-LOOP PR2: the shown shell's running mission as one line («◆ goal · 2/5 step · ⚠ blocked: note») from
   *  the listing the attach view already refreshes — undefined = no mission (the head shows the usual title). */
  readonly mission?: () => string | undefined;
}

/** POSIX single-quoting for the typed cd. */
const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

/** The text ctrl+b . types into the shell: cd to the tab's folder (a remote tab's folder is not on this machine). */
export function followCwdText(where: RightWhere | undefined): string | undefined {
  return where && !where.host && where.dir ? `cd -- ${quote(where.dir)}\r` : undefined;
}

export function createShellView(deps: RightViewDeps): RightView {
  let pane: string | undefined;
  let parked: string | undefined;                                // the shell parked while the slot is not shown (it keeps running)
  let attached: Attached | undefined;
  let starting = false;
  let ended = '';
  let lines: string[] = [];
  let cursor: { row: number; col: number; visible: boolean } | undefined;
  let back = 0;
  let size = { cols: 0, rows: 0 };
  let where: RightWhere | undefined;
  // ELS-SIDE-SHELL-PTY-LOOP: a left drag in the body selects (rows of the body, not the title row); on release the text is
  // kept for ctrl+b y (attach to the eln tab) until the next press — the highlight lasts only while dragging.
  let sel: PaneSelection | undefined;
  let kept: string | undefined;
  const homeShort = (path: string): string => deps.home && (path === deps.home || path.startsWith(`${deps.home}/`)) ? `~${path.slice(deps.home.length)}` : path;
  const onFrame = (frame: AttachFrame): void => {
    const header = CURSOR_HEADER.exec(frame.screen);
    cursor = header ? { row: Number(header[1]), col: Number(header[2]), visible: header[3] === 'true' } : undefined;
    lines = frame.screen.replace(CURSOR_HEADER, '').replace(/^\[screen [^\]]*\]\n/, '').replace(/\n+$/, '').split('\n');
    back = frame.back;
    deps.changed();
  };
  const wire = (id: string): void => {
    pane = id;
    ended = '';
    attached = deps.shell!.attach(id, size, {
      onFrame,
      onEnd: (_code, reason) => { if (pane !== id) return; attached = undefined; pane = undefined; parked = undefined; lines = []; ended = reason || 'the shell ended'; deps.changed(); },
      onError: (message) => { ended = message; deps.changed(); },
    });
  };
  let shownKey: string | undefined;
  /** The selected tab paired with another shell: let go of this one (it keeps running) and show that one. */
  const follow = (): void => {
    const key = deps.shell?.key?.();
    if (key === undefined || key === shownKey) return;
    if (shownKey !== undefined) { attached?.detach(); attached = undefined; pane = undefined; parked = undefined; lines = []; ended = ''; sel = undefined; kept = undefined; back = 0; }
    shownKey = key;
  };
  const start = (): void => {
    follow();
    if (!deps.shell || attached || starting || size.cols < 1) return;
    const live = deps.shell.livePane() ?? parked;
    if (live) { wire(live); return; }
    starting = true;
    const forKey = shownKey;
    void deps.shell.create(where && !where.host && where.dir ? where.dir : deps.home).then((id) => {
      starting = false;
      if (forKey !== shownKey) { deps.changed(); return; }          // the tab changed meanwhile: the next render picks its shell
      if (id && !attached) wire(id); else if (!id) ended = 'could not start a shell';
      deps.changed();
    }, () => { starting = false; ended = 'could not start a shell'; deps.changed(); });
  };
  return {
    id: 'shell',
    pane: () => pane,
    title: 'Shell',
    render: (box, focused) => {
      const want = { cols: Math.max(1, box.w), rows: Math.max(1, box.h - 1) };
      if (want.cols !== size.cols || want.rows !== size.rows) { size = want; attached?.resize(want.cols, want.rows); }
      follow();
      if (!ended) start();
      const mission = attached ? deps.shell?.mission?.() : undefined;
      const help = kept ? 'ctrl+b y → eln' : focused ? 'ctrl+b y → eln · . cd to tab' : 'click to type';
      // PR2: a running mission takes the head (one line — the help keeps whatever room is left); the PTY size never changes.
      const title = mission ? ` ${mission} ` : ` ⌨ Shell${back > 0 ? ` · ↑ ${back}` : ''}${where?.dir && !where.host ? ` · tab ${homeShort(where.dir)}` : ''} `;
      const room = box.w - Bun.stringWidth(title) - Bun.stringWidth(help);
      const head = fitAnsi(`${mission ? (mission.includes(' · ⚠ blocked: ') ? YELLOW : CYAN) : focused ? CYAN : DIM}${BOLD}${title}${R}${DIM}${mission && room < 1 ? '' : `${' '.repeat(Math.max(1, room))}${help}`}${R}`, box.w);
      const body = attached ? (sel?.dragged ? highlightSelection(lines.join('\n'), sel, size.cols).split('\n') : lines) : [`${DIM} ${!deps.shell ? 'shell — not available here' : ended ? `${ended} · ctrl+b e twice for a new one` : 'starting a shell…'}${R}`];
      const rows = [head];
      for (let at = 0; at < box.h - 1; at++) rows.push(fitAnsi(body[at] ?? '', box.w));
      return rows;
    },
    key: (bytes) => { if (attached) attached.input(bytes); return 'consumed'; },
    mouse: (_at, wheel) => { if (wheel && attached) attached.scroll(wheel < 0 ? 3 : -3); return 'consumed'; },
    cursor: () => cursor && cursor.visible && attached && back === 0 && cursor.row < size.rows && cursor.col < size.cols ? { x: cursor.col, y: cursor.row + 1 } : undefined,
    select: (phase, at) => {
      const cell = clampCell({ row: at.row - 1, col: at.col }, Math.max(1, size.cols), Math.max(1, size.rows));
      if (phase === 'start') { kept = undefined; sel = at.row >= 1 && attached ? { anchor: cell, cursor: cell, dragged: false } : undefined; return undefined; }
      if (!sel) return undefined;
      if (phase === 'move') { sel = { ...sel, cursor: cell, dragged: true }; return undefined; }
      const done = sel;
      sel = undefined;
      if (!done.dragged) return undefined;
      const text = selectionText(lines.join('\n'), done, size.cols);
      kept = text.trim() ? text : undefined;
      return kept;
    },
    selection: () => kept,
    clearSelection: () => { kept = undefined; },
    cwdChange: (next) => { where = next; },
    follow: () => {
      const text = followCwdText(where);
      if (!text) return where?.host ? `Shell: the tab is on ${where.host} — its folder is not on this machine` : 'Shell: the tab has no folder';
      if (!attached) return 'Shell: not running';
      attached.input(text);
      return '';
    },
    focus: () => { if (!attached) ended = ''; },          // shown again after the shell ended: start a fresh one
    park: () => { if (!attached) return; parked = pane; attached.detach(); attached = undefined; pane = undefined; sel = undefined; },
    dispose: () => { attached?.detach(); attached = undefined; pane = undefined; parked = undefined; },
  };
}
