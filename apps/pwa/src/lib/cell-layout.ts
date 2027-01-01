// DESKTOP-CHAT-AS-CELL (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ②) — the page side of «everything is a cell»: the
// policy pack (graphs/policies/desktop-layout.yaml, parsed by src/maturity/desktop-cell-layout.ts), the per-project memory
// on this device, the move from the old «chat ⊕ terminal split» memory, and the pane view the sidebar still reads.
// Pure — no React, no window: CellShell.tsx renders it.

import { parse } from 'yaml';
import { workflowText } from '../../../../src/ui/workflow-brand';
import layoutPack from '../../../../graphs/policies/desktop-layout.yaml';
import {
  cellStateStorageKey,
  focusCell,
  openCell,
  parseDesktopCellLayout,
  readAppCell,
  readCellState,
  writeCellState,
  type CellKind,
  type CellSpec,
  type CellState,
  type DesktopCellLayoutPolicy,
} from '../../../../src/maturity/desktop-cell-layout';
import { paneLeaves, type PaneLayout, type PaneLeaf, type PaneNode } from './terminal-pane-tree';
import { PANE_STATE_DOT, PANE_STATE_LABEL, type PaneState } from '../../../../src/maturity/desktop-overview';

export * from '../../../../src/maturity/desktop-cell-layout';

/** The pack as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function loadCellLayoutPolicy(raw: unknown): DesktopCellLayoutPolicy {
  return parseDesktopCellLayout(typeof raw === 'string' ? parse(raw) : raw);
}
let cached: DesktopCellLayoutPolicy | null = null;
export function cellLayoutPolicy(): DesktopCellLayoutPolicy {
  cached ??= loadCellLayoutPolicy(layoutPack);
  return cached;
}

/** The one chat cell of the chat page (its conversation follows the page; closing the cell keeps it). */
export const CHAT_CELL_ID = 'chat-main';
/** The one Weave canvas cell of a project (CANVAS-VIEW-ADAPTER): Elan cards drawn by the shared canvas view adapter. */
export const CANVAS_CELL_ID = 'canvas-main';

export function mintCellId(kind: CellKind, now: number, random: number): string {
  return kind === 'chat' ? CHAT_CELL_ID : `${kind}-${now.toString(36)}-${Math.floor(random * 1e9).toString(36)}`;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * A project's cells on this device. Never stored before → the old memory moves over: the chat cell, then every pane of the
 * remembered terminal layout as a terminal cell (the same pane id and PTY, so running shells reattach); the chat keeps the
 * focus unless the old split had a terminal focused and open.
 */
export function loadCellState(
  storage: StorageLike | null,
  policy: DesktopCellLayoutPolicy,
  projectId: string | null,
  legacy: { panes: PaneLayout | null; terminalOpen: boolean },
  mint: (kind: CellKind) => string,
  mintTerminalId: () => string,
): CellState {
  let text: string | null = null;
  try { text = storage?.getItem(cellStateStorageKey(policy, projectId)) ?? null; } catch { text = null; }
  if (text) {
    // A terminal remembered before its picker was answered has no PTY id yet: it gets one now (nothing was started).
    const state = readCellState(text, policy, mint);
    return { ...state, cells: state.cells.map((c) => (c.kind === 'terminal' && !c.terminalId ? { ...c, terminalId: mintTerminalId(), launcher: null } : c)) };
  }
  const base = readCellState(null, policy, mint);
  if (!legacy.panes) return base;
  const terminals: CellSpec[] = paneLeaves(legacy.panes.root)
    .slice(0, Math.max(0, policy.cells.maxCells - base.cells.length))
    .map((pane) => ({ id: pane.id, kind: 'terminal', terminalId: pane.terminalId, launcher: pane.launcher }));
  const focus = legacy.terminalOpen && terminals.some((t) => t.id === legacy.panes!.focus) ? legacy.panes.focus : base.focus;
  const legacyTree = (node: PaneNode): import('../../../../src/maturity/desktop-cell-layout').TerminalSplitNode => node.kind === 'pane'
    ? { kind: 'pane', id: node.id }
    : { kind: 'split', direction: node.dir === 'row' ? 'right' : 'down', ratio: node.ratio, a: legacyTree(node.a), b: legacyTree(node.b) };
  const root = legacyTree(legacy.panes.root);
  const terminalSplit = terminals.length > 1 ? { root, focus: legacy.panes.focus } : undefined;
  return readCellState(writeCellState({ ...base, cells: [...base.cells, ...terminals], focus, ...(terminalSplit ? { terminalSplit } : {}) }), policy, mint);
}

export function saveCellState(storage: StorageLike | null, policy: DesktopCellLayoutPolicy, projectId: string | null, state: CellState): void {
  try { storage?.setItem(cellStateStorageKey(policy, projectId), writeCellState(state)); } catch { /* the layout still applies; only the memory is lost */ }
}

/**
 * The terminal cells as the pane layout the sidebar lists (projectTerminalRows) — one chain, the focused terminal first in
 * focus. Null when the project has no terminal cell.
 */
export function paneLayoutFromCells(state: CellState): PaneLayout | null {
  const leaves: PaneLeaf[] = state.cells
    .filter((c) => c.kind === 'terminal' && c.terminalId)
    .map((c) => ({ kind: 'pane', id: c.id, terminalId: c.terminalId!, launcher: c.launcher ?? null }));
  if (leaves.length === 0) return null;
  const root = leaves.slice(1).reduce<PaneNode>((a, b) => ({ kind: 'split', dir: 'row', ratio: 0.5, a, b }), leaves[0]!);
  const focus = leaves.some((l) => l.id === state.focus) ? state.focus! : leaves[0]!.id;
  return { root, focus, view: state.view === 'grid' ? 'grid' : 'tiles', full: false };
}

/** localStorage key of «show this PTY when the project's page loads» (one shot). */
export function cellOpenRequestKey(policy: DesktopCellLayoutPolicy, projectId: string | null): string {
  return `${cellStateStorageKey(policy, projectId)}.open`;
}

/**
 * The sidebar (a session row of another project) and the Overview («Open») ask that project's page to show a running PTY:
 * one explicit request, separate from the old split's memory — so the page never mistakes a moved-over split for a request.
 */
export function requestOpenTerminal(storage: StorageLike | null, policy: DesktopCellLayoutPolicy, projectId: string | null, terminalId: string): void {
  try { storage?.setItem(cellOpenRequestKey(policy, projectId), terminalId); } catch { /* the page opens on its own focus */ }
}

/** The page reads the request once (and clears it). Null = none, or not a desktop PTY id. */
export function takeOpenRequest(storage: (StorageLike & Partial<Pick<Storage, 'removeItem'>>) | null, policy: DesktopCellLayoutPolicy, projectId: string | null): string | null {
  let value: string | null = null;
  try {
    value = storage?.getItem(cellOpenRequestKey(policy, projectId)) ?? null;
    if (value !== null) { if (storage?.removeItem) storage.removeItem(cellOpenRequestKey(policy, projectId)); else storage?.setItem(cellOpenRequestKey(policy, projectId), ''); }
  } catch { return null; }
  return value && /^split-[\w.-]{1,120}$/.test(value) ? value : null;
}

/** localStorage key of «open this app in a cell when the project's page loads» (one shot · DESKTOP-APPS-FIND-RUN). */
export function appOpenRequestKey(policy: DesktopCellLayoutPolicy, projectId: string | null): string {
  return `${cellStateStorageKey(policy, projectId)}.open-app`;
}

/** The Apps screen (Run) and the side menu's pinned apps ask the chat page to open an app in a cell. */
export function requestOpenApp(storage: StorageLike | null, policy: DesktopCellLayoutPolicy, projectId: string | null, app: NonNullable<CellSpec['app']>): void {
  try { storage?.setItem(appOpenRequestKey(policy, projectId), JSON.stringify(app)); } catch { /* the page opens on its own focus */ }
}

/** The page reads the app request once (and clears it). Null = none, or not an app it may open. */
export function takeAppOpenRequest(storage: (StorageLike & Partial<Pick<Storage, 'removeItem'>>) | null, policy: DesktopCellLayoutPolicy, projectId: string | null): NonNullable<CellSpec['app']> | null {
  const key = appOpenRequestKey(policy, projectId);
  let value: string | null = null;
  try {
    value = storage?.getItem(key) ?? null;
    if (value !== null) { if (storage?.removeItem) storage.removeItem(key); else storage?.setItem(key, ''); }
  } catch { return null; }
  if (!value) return null;
  try { return readAppCell(JSON.parse(value)) ?? null; } catch { return null; }
}

/**
 * The app's cell takes the focus with what the daemon answered now (address · allowed devices — a re-published app never
 * keeps the old ones); the same app twice = the same cell. A new app opens a cell; at the cell limit the oldest app cell
 * gives its place to it (no terminal or chat is closed). With no app cell to give and no room: `refused` (the page says so).
 */
export function adoptOpenedApp(state: CellState, app: NonNullable<CellSpec['app']>, policy: DesktopCellLayoutPolicy, mint: (kind: CellKind) => string): { state: CellState; refused: boolean } {
  const swap = (id: string): CellState => focusCell({ ...state, cells: state.cells.map((c) => (c.id === id ? { ...c, app } : c)) }, id);
  const known = state.cells.find((c) => c.kind === 'app' && c.app?.id === app.id);
  if (known) return { state: swap(known.id), refused: false };
  const opened = openCell(state, { id: mint('app'), kind: 'app', app }, policy);
  if (opened !== state) return { state: opened, refused: false };
  const oldestApp = state.cells.find((c) => c.kind === 'app');
  if (oldestApp) return { state: swap(oldestApp.id), refused: false };
  return { state, refused: true };
}

/**
 * The Overview (or anything that used the old split's «open this PTY» memory) asks the page to show a running pane: its cell
 * takes the focus, or a terminal cell adopts it (launcher `shell` — the pane already runs, nothing is typed into it).
 */
export function adoptOpenedTerminal(state: CellState, terminalId: string, policy: DesktopCellLayoutPolicy, mint: (kind: CellKind) => string): CellState {
  const known = state.cells.find((c) => c.kind === 'terminal' && c.terminalId === terminalId);
  if (known) return focusCell(state, known.id);
  return openCell(state, { id: mint('terminal'), kind: 'terminal', terminalId, launcher: 'shell' }, policy);
}

/** Header label of a cell. */
export function cellLabel(cell: CellSpec, launcherLabel: (id: string | null) => string): string {
  if (cell.kind === 'chat') return 'Chat';
  if (cell.kind === 'terminal') return launcherLabel(cell.launcher ?? null);
  if (cell.kind === 'app') return cell.app?.name ?? 'App';
  if (cell.kind === 'canvas') return workflowText('workflow.brand');
  if (cell.kind === 'screen') return cell.screen?.label ?? 'Screen';
  return cell.kind === 'browser' ? 'Browser' : 'Files';
}

// ── DESKTOP-STATUS-VOCAB (대표 12-06 12:5x): one status word per terminal cell, the same as the Overview's tiles ───────────

/** A terminal cell's status as the daemon reads its pane (GET /v1/desktop/overview `panes[]`). */
export interface CellPaneStatus { readonly state: PaneState; readonly reason: string; readonly commandRunning?: boolean }

export interface CellStatusView {
  /** The dot word (STATUS_COLOR key): need · running · ok · idle. */
  readonly dot: 'need' | 'running' | 'ok' | 'idle';
  /** English, shown on hover with the reason. */
  readonly label: string;
  readonly reason: string;
}

/** The Overview's panes → one status per PTY id (only the desktop's own `split-…` panes matter here). */
export function cellPaneStatuses(panes: ReadonlyArray<{ terminalId?: unknown; state?: unknown; reason?: unknown; commandRunning?: unknown }> | undefined): Map<string, CellPaneStatus> {
  const out = new Map<string, CellPaneStatus>();
  for (const pane of panes ?? []) {
    if (typeof pane.terminalId !== 'string' || typeof pane.state !== 'string' || !(pane.state in PANE_STATE_DOT)) continue;
    out.set(pane.terminalId, { state: pane.state as PaneState, reason: typeof pane.reason === 'string' ? pane.reason : '',
      ...(typeof pane.commandRunning === 'boolean' ? { commandRunning: pane.commandRunning } : {}) });
  }
  return out;
}

export function cellStatusView(status: CellPaneStatus | undefined): CellStatusView | null {
  if (!status) return null;
  return { dot: PANE_STATE_DOT[status.state], label: PANE_STATE_LABEL[status.state], reason: status.reason };
}

/**
 * TERMINAL-MODE-LEDGER — the terminal cell header's ONE status word, folded from the same daemon PaneState the
 * dot comes from: `working` (running) · `needs-you` (the three «need» states) · `waiting` (idle · done, not
 * working, not blocked on the person). The exhaustive map keeps every PaneState honest (add a state → tsc makes
 * you choose its word). The nonterminal vocabulary above (dot · per-state label · reason) is untouched.
 */
export type CellStatusWord = 'working' | 'waiting' | 'needs-you';
const PANE_STATE_WORD: Record<PaneState, CellStatusWord> = {
  running: 'working',
  'needs-approval': 'needs-you',
  'asks-update': 'needs-you',
  'needs-reply': 'needs-you',
  'error-loop': 'needs-you',
  idle: 'waiting',
  done: 'waiting',
};

/** Fold one pane's daemon status into the terminal cell's single status word; `undefined` = not read yet → nothing to paint. */
export function cellStatusWord(status: CellPaneStatus | undefined): CellStatusWord | null {
  return status ? PANE_STATE_WORD[status.state] : null;
}

/**
 * ⚠ = a terminal cell whose pane waits for the person (needs approval · needs a reply · an error loop — the Overview's
 * «need» dot). The answer is the same object when nothing changed (no re-render, no write). A pane the daemon did not list
 * keeps what it had (one missed read never clears a ⚠).
 */
export function applyCellAttention(state: CellState, statuses: ReadonlyMap<string, CellPaneStatus>): CellState {
  let changed = false;
  const cells = state.cells.map((c) => {
    if (c.kind !== 'terminal' || !c.terminalId || !statuses.has(c.terminalId)) return c;
    const need = PANE_STATE_DOT[statuses.get(c.terminalId)!.state] === 'need';
    if (!!c.attention === need) return c;
    changed = true;
    return { ...c, attention: need };
  });
  return changed ? { ...state, cells } : state;
}

/** The last word of every pane: a newer read wins; a pane a read leaves out keeps what it had (same object when unchanged). */
export function mergeCellPaneStatuses(prev: ReadonlyMap<string, CellPaneStatus>, read: ReadonlyMap<string, CellPaneStatus>): ReadonlyMap<string, CellPaneStatus> {
  let changed = false;
  const out = new Map(prev);
  for (const [id, status] of read) {
    const was = prev.get(id);
    if (was && was.state === status.state && was.reason === status.reason && was.commandRunning === status.commandRunning) continue;
    out.set(id, status);
    changed = true;
  }
  return changed ? out : prev;
}

/**
 * A poll that never overlaps itself: a tick while the last read is still out is skipped, so answers apply in the order the
 * reads were made (a slow, older answer can never overwrite a newer one). Resolves when the tick's read (if any) is applied.
 */
export function serialPoll<T>(read: () => Promise<T>, apply: (value: T) => void, onError: (error: unknown) => void): () => Promise<void> {
  let inFlight = false;
  return async () => {
    if (inFlight) return;
    inFlight = true;
    try { apply(await read()); } catch (error) { onError(error); } finally { inFlight = false; }
  };
}
