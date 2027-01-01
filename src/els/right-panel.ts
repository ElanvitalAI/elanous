// ELS-RIGHT-SIDETAB (대표 12-02 09:3x «right sidetab 에 fileexplorer · 크기 조정 vim/tmux · 접기 · 좁으면 무조건 숨김 · 단축키 ·
// 탭마다 CWD · 폴더 이동» ⊕ 09:4x «고정 obsidian 도 뜰 수 있게 미리 염두»).
// Two parts, kept apart on purpose:
//   · the SLOT (this file): the right-hand column of the els screen — open or collapsed, its width (session memory), the
//     responsive rule (a terminal too narrow for the main pane hides it, whatever was asked), focus, and which view it shows.
//     Keys, resize and hiding belong to the slot; no view re-implements them.
//   · a VIEW (right-views/*.ts): what is drawn inside — a pure-ish provider (render · key · mouse · cwd change · focus · dispose).
//     The first is the file explorer (right-views/file-explorer.ts, the z-axis files element's own render/key/hydrate).
// Contract for a new view = ONE provider file + ONE row in right-views/index.ts RIGHT_VIEWS. A view that does not follow the
// tab's folder (a fixed Obsidian vault) simply leaves `cwdChange` out. Each view keeps its own state (scroll · cursor) in
// its own instance: switching views never resets the other one.

import type { FilesOpen, FilesRemote } from './elements/files-view.js';

/** Where the selected tab lives: its folder and host ('' = this machine). */
export interface RightWhere { readonly dir: string; readonly host: string }

/** What a view's key or click asks: kept · not used · open a file elsewhere (the attach app's openFromElement). */
export type RightAnswer = 'consumed' | 'pass' | { readonly open: FilesOpen };

export interface RightView {
  readonly id: string;
  /** Short English title for the status line («Files»). */
  readonly title: string;
  /** Rows for a box of w × h (exactly h rows ideally; the slot pads and clips to w). */
  readonly render: (size: { readonly w: number; readonly h: number }, focused: boolean) => readonly string[];
  /** One key while the view has the keys (one key per call — the slot splits a read). */
  readonly key: (bytes: string) => RightAnswer;
  /** A left click (row/col 0-based inside the box) or a wheel step (+1 down / -1 up). */
  readonly mouse?: (at: { readonly row: number; readonly col: number }, wheel: 0 | 1 | -1, size: { readonly w: number; readonly h: number }) => RightAnswer;
  /** ELS-SIDE-SHELL-PTY-LOOP: a left drag in the box (row/col 0-based inside the box, row 0 = the title row): start · move ·
   *  end; `end` answers the selected text (undefined = a plain click, nothing selected). */
  readonly select?: (phase: 'start' | 'move' | 'end', at: { readonly row: number; readonly col: number }) => string | undefined;
  /** The last finished selection, kept for ctrl+b y until the next press (undefined = none). */
  readonly selection?: () => string | undefined;
  readonly clearSelection?: () => void;
  /** The selected tab changed (or its folder did). Absent = the view ignores the tab (a fixed vault). */
  readonly cwdChange?: (where: RightWhere) => void;
  /** Select the Elan for views that support an explicit target. */
  readonly target?: (seat: string) => boolean;
  /** ctrl+b . — go to the selected tab's folder now (the files view re-roots; the shell types a cd). Answers a note ('' = done). */
  readonly follow?: () => string;
  /** The pane currently displayed by a terminal-backed view. */
  readonly pane?: () => string | undefined;
  /** Where the terminal cursor goes while the view has the keys (0-based, inside the box) — undefined = hidden. */
  readonly cursor?: () => { readonly x: number; readonly y: number } | undefined;
  /** The slot stopped showing this view (collapsed, hidden by size, another view picked): drop live streams, keep the state. */
  readonly park?: () => void;
  readonly focus?: () => void;
  readonly blur?: () => void;
  readonly dispose?: () => void;
}

export interface RightViewDeps {
  /** The view's data changed outside a key (a remote read landed): repaint. */
  readonly changed: () => void;
  /** Remote reads (ssh, cached, event-driven) — absent = remote tabs say «not available». */
  readonly remoteFiles?: (onReady: () => void) => FilesRemote & { readonly dispose?: () => void };
  readonly home: string;
  /** The side shell's PTY door (right-views/shell.ts) — absent = the shell view says «not available». */
  readonly shell?: import('./right-views/shell.js').ShellDeps;
  /** Attach files to the selected tab when it is an eln tab (the eln-attach door); false = refused (not an eln tab), with a note. */
  readonly attach?: (paths: readonly string[], source: 'files' | 'obsidian' | 'side-shell') => boolean;
  /** The Obsidian vault root (config obsidian.vault) — the obsidian view's fixed folder. */
  readonly vault?: () => string | undefined;
}

export interface RightViewDef {
  readonly id: string;
  readonly title: string;
  readonly create: (deps: RightViewDeps) => RightView;
}

import type { RightPanelPolicy } from './right-panel-policy.js';

/** The column the slot gets: 0 when collapsed or when the terminal cannot keep the main pane (`forced` = hidden by size,
 *  though the person asked for it open). `leftUsed` = the left list's columns including its border (0 when hidden).
 *  The numbers are policy (graphs/policies/els-right-panel.yaml). */
export function rightWidthFor(cols: number, leftUsed: number, open: boolean, want: number, narrowBelow: number, policy: RightPanelPolicy): { readonly width: number; readonly forced: boolean } {
  if (!open) return { width: 0, forced: false };
  const room = cols - leftUsed - policy.mainMinCols - 1;          // 1 = the slot's own border column
  if (cols < narrowBelow || room < policy.minCols) return { width: 0, forced: true };
  return { width: Math.max(policy.minCols, Math.min(want, policy.maxCols, room)), forced: false };
}

/** The total columns a terminal needs before the slot can show (for the «too narrow» line). */
export const rightNeedsCols = (leftUsed: number, narrowBelow: number, policy: RightPanelPolicy): number => Math.max(narrowBelow, leftUsed + policy.mainMinCols + 1 + policy.minCols);

/** A wanted width moved by `delta` columns, kept inside the slot's limits. */
export const resizedWant = (want: number, delta: number, policy: RightPanelPolicy): number => Math.max(policy.minCols, Math.min(policy.maxCols, want + delta));

/** The slot's view registry and per-view instances: created on first show, kept (with their own state) until dispose. */
export function createRightViews(defs: readonly RightViewDef[], deps: RightViewDeps, first?: string): {
  readonly current: () => RightView | undefined;
  readonly currentId: () => string | undefined;
  /** A view's instance when it was already made (never makes one). */
  readonly peek: (id: string) => RightView | undefined;
  /** Next registered view (wraps); answers the new id, or undefined when there is only one. */
  readonly cycle: () => string | undefined;
  readonly count: () => number;
  /** Switch to a registered view by id (false = no such view). */
  readonly pick: (id: string) => boolean;
  readonly dispose: () => void;
} {
  const made = new Map<string, RightView>();
  let id = defs.find((def) => def.id === first)?.id ?? defs[0]?.id;
  const view = (): RightView | undefined => {
    if (!id) return undefined;
    let one = made.get(id);
    if (!one) { const def = defs.find((each) => each.id === id); if (!def) return undefined; one = def.create(deps); made.set(id, one); }
    return one;
  };
  return {
    current: view,
    currentId: () => id,
    peek: (one) => made.get(one),
    count: () => defs.length,
    pick: (next) => { if (!defs.some((def) => def.id === next)) return false; id = next; return true; },
    cycle: () => {
      if (defs.length < 2 || !id) return undefined;
      const at = defs.findIndex((def) => def.id === id);
      id = defs[(at + 1) % defs.length]!.id;
      return id;
    },
    dispose: () => { for (const one of made.values()) { try { one.dispose?.(); } catch { /* a view that fails to close is gone anyway */ } } made.clear(); },
  };
}
