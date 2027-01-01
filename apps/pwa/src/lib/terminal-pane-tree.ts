// DESKTOP-TERM-SPLIT (대표 12-04 08:13) — the desktop window's terminal area as a tree of panes: split right or down, close,
// resize, move focus, and a «see all at once» grid of every pane of the project. Each new pane first asks what to run
// (graphs/policies/desktop-terminal-launchers.yaml: codex · claude · agy · eln · a plain shell). The layout is remembered per
// project on this device. Pure rules — no React, no window: TerminalPaneGrid.tsx renders them.

import { parse } from 'yaml';
import { shellQuote } from '../../../../src/maturity/desktop-overview';
import launchersPack from '../../../../graphs/policies/desktop-terminal-launchers.yaml';
import {
  launcherFixLine,
  parseDesktopTerminalLaunchers,
  type DesktopTerminalLauncher,
  type DesktopTerminalLauncherStatus,
  type DesktopTerminalLaunchers,
} from '../../../../src/maturity/desktop-terminal-launchers';

export type { DesktopTerminalLauncher, DesktopTerminalLauncherStatus, DesktopTerminalLaunchers };
import { isKeptSsh, isLauncherId, sshCommand, sshLauncher, sshLetInCommand } from '../../../../src/maturity/ssh-launchers';
export { launcherFixLine };

/** The pack as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function loadTerminalLaunchers(raw: unknown): DesktopTerminalLaunchers {
  return parseDesktopTerminalLaunchers(typeof raw === 'string' ? parse(raw) : raw);
}
let cached: DesktopTerminalLaunchers | null = null;
export function terminalLaunchers(): DesktopTerminalLaunchers {
  cached ??= loadTerminalLaunchers(launchersPack);
  return cached;
}

export interface PaneLeaf {
  readonly kind: 'pane';
  readonly id: string;
  /** The daemon PTY of this pane (a `split-…` id — never listed as a terminal tab). */
  readonly terminalId: string;
  /** What runs in it; null = not chosen yet (the picker shows, no PTY is started). */
  readonly launcher: string | null;
}
export interface PaneSplit {
  readonly kind: 'split';
  /** row = side by side (split right) · column = one above the other (split down). */
  readonly dir: 'row' | 'column';
  /** Share of the first child (0..1). */
  readonly ratio: number;
  readonly a: PaneNode;
  readonly b: PaneNode;
}
export type PaneNode = PaneLeaf | PaneSplit;

export interface PaneLayout {
  readonly root: PaneNode;
  readonly focus: string;
  /** tiles = the split tree · grid = every pane in equal cells (see all at once). */
  readonly view: 'tiles' | 'grid';
  /** The terminal area fills the center (the chat steps aside) — room for four or more panes at once. */
  readonly full: boolean;
}

export type SplitDirection = 'right' | 'down';
export type FocusDirection = 'left' | 'right' | 'up' | 'down';

export interface IdMint {
  readonly pane: () => string;
  readonly terminal: () => string;
}

export function newPane(mint: IdMint, launcher: string | null = null): PaneLeaf {
  return { kind: 'pane', id: mint.pane(), terminalId: mint.terminal(), launcher };
}

export function initialPaneLayout(mint: IdMint, existing?: { terminalId: string; launcher: string | null }): PaneLayout {
  const root: PaneLeaf = existing ? { kind: 'pane', id: mint.pane(), terminalId: existing.terminalId, launcher: existing.launcher } : newPane(mint);
  return { root, focus: root.id, view: 'tiles', full: false };
}

/** Panes in reading order (first child before second). */
export function paneLeaves(node: PaneNode): PaneLeaf[] {
  return node.kind === 'pane' ? [node] : [...paneLeaves(node.a), ...paneLeaves(node.b)];
}

function mapNode(node: PaneNode, visit: (leaf: PaneLeaf) => PaneNode): PaneNode {
  if (node.kind === 'pane') return visit(node);
  const a = mapNode(node.a, visit);
  const b = mapNode(node.b, visit);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

/** Split `paneId`: the new pane goes right of it (row) or below it (column), takes half, and gets the focus. */
export function splitPane(layout: PaneLayout, paneId: string, direction: SplitDirection, mint: IdMint, maxPanes: number): PaneLayout {
  if (paneLeaves(layout.root).length >= maxPanes) return layout;
  let added: PaneLeaf | null = null;
  const root = mapNode(layout.root, (leaf) => {
    if (leaf.id !== paneId) return leaf;
    added = newPane(mint);
    return { kind: 'split', dir: direction === 'right' ? 'row' : 'column', ratio: 0.5, a: leaf, b: added };
  });
  return added ? { ...layout, root, focus: (added as PaneLeaf).id } : layout;
}

/**
 * DESKTOP-PROJECT-SESSION-LIST (DESKTOP-SHELL-REDESIGN §3a «New terminal here») — a project's remembered layout with one new
 * pane on the picker, split right of its focused pane; at the limit (or with no layout yet) the layout is left as it is —
 * opening the project's terminal area then shows the picker (no layout) or its panes (full).
 */
export function layoutWithNewPane(layout: PaneLayout | null, mint: IdMint, maxPanes: number): PaneLayout | null {
  if (!layout) return null;
  return splitPane(layout, layout.focus, 'right', mint, maxPanes);
}

/** Remove a pane; its sibling takes the parent's place. Closing the last pane answers null (no terminal left). */
export function closePane(layout: PaneLayout, paneId: string): PaneLayout | null {
  const order = paneLeaves(layout.root);
  const at = order.findIndex((leaf) => leaf.id === paneId);
  if (at < 0) return layout;
  if (order.length === 1) return null;
  const drop = (node: PaneNode): PaneNode | null => {
    if (node.kind === 'pane') return node.id === paneId ? null : node;
    const a = drop(node.a);
    const b = drop(node.b);
    if (a === null) return b;
    if (b === null) return a;
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  const root = drop(layout.root)!;
  const left = paneLeaves(root);
  const focus = layout.focus === paneId ? (left[Math.max(0, at - 1)] ?? left[0]!).id : layout.focus;
  return { ...layout, root, focus };
}

export function chooseLauncher(layout: PaneLayout, paneId: string, launcher: string): PaneLayout {
  return { ...layout, root: mapNode(layout.root, (leaf) => (leaf.id === paneId ? { ...leaf, launcher } : leaf)), focus: paneId };
}

/** The split at `path` (a string of 'a'/'b' steps from the root) takes `ratio` for its first child. */
export function setSplitRatio(layout: PaneLayout, path: string, ratio: number): PaneLayout {
  const clamped = Math.min(0.95, Math.max(0.05, Number.isFinite(ratio) ? ratio : 0.5));
  const walk = (node: PaneNode, rest: string): PaneNode => {
    if (node.kind === 'pane') return node;
    if (rest === '') return { ...node, ratio: clamped };
    return rest[0] === 'a' ? { ...node, a: walk(node.a, rest.slice(1)) } : { ...node, b: walk(node.b, rest.slice(1)) };
  };
  return { ...layout, root: walk(layout.root, path) };
}

/**
 * The share a split's first child may take when its container is `containerPx` long: both sides keep `minPx` when they
 * can; a container too small for both splits evenly.
 */
export function clampPaneRatio(ratio: number, containerPx: number, minPx: number): number {
  if (!(containerPx > 0)) return 0.5;
  const min = minPx / containerPx;
  if (min >= 0.5) return 0.5;
  return Math.min(1 - min, Math.max(min, Number.isFinite(ratio) ? ratio : 0.5));
}

export function setFocus(layout: PaneLayout, paneId: string): PaneLayout {
  return paneLeaves(layout.root).some((leaf) => leaf.id === paneId) ? { ...layout, focus: paneId } : layout;
}

export function toggleGridView(layout: PaneLayout): PaneLayout {
  return { ...layout, view: layout.view === 'grid' ? 'tiles' : 'grid' };
}

export function toggleFull(layout: PaneLayout): PaneLayout {
  return { ...layout, full: !layout.full };
}

/** Columns of the «see all at once» grid: as square as it gets (1 → 1, 2 → 2, 3–4 → 2, 5–9 → 3, …). */
export function gridColumns(count: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(Math.max(1, count))));
}

export interface PaneRect { readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** Where each pane sits, as shares of the terminal area (0..1), for the layout's view. */
export function paneRects(layout: PaneLayout): PaneRect[] {
  const leaves = paneLeaves(layout.root);
  if (layout.view === 'grid') {
    const cols = gridColumns(leaves.length);
    const rows = Math.ceil(leaves.length / cols);
    return leaves.map((leaf, index) => ({ id: leaf.id, x: (index % cols) / cols, y: Math.floor(index / cols) / rows, w: 1 / cols, h: 1 / rows }));
  }
  const out: PaneRect[] = [];
  const walk = (node: PaneNode, x: number, y: number, w: number, h: number): void => {
    if (node.kind === 'pane') { out.push({ id: node.id, x, y, w, h }); return; }
    if (node.dir === 'row') { walk(node.a, x, y, w * node.ratio, h); walk(node.b, x + w * node.ratio, y, w * (1 - node.ratio), h); }
    else { walk(node.a, x, y, w, h * node.ratio); walk(node.b, x, y + h * node.ratio, w, h * (1 - node.ratio)); }
  };
  walk(layout.root, 0, 0, 1, 1);
  return out;
}

export interface SplitFrame {
  /** 'a'/'b' steps from the root (setSplitRatio's path). */
  readonly path: string;
  readonly dir: 'row' | 'column';
  readonly ratio: number;
  readonly x: number; readonly y: number; readonly w: number; readonly h: number;
}

/** Every split of the tiles view with the box it divides (shares of the area) — where its divider sits and drags. */
export function splitFrames(layout: PaneLayout): SplitFrame[] {
  if (layout.view === 'grid') return [];
  const out: SplitFrame[] = [];
  const walk = (node: PaneNode, path: string, x: number, y: number, w: number, h: number): void => {
    if (node.kind === 'pane') return;
    out.push({ path, dir: node.dir, ratio: node.ratio, x, y, w, h });
    if (node.dir === 'row') { walk(node.a, `${path}a`, x, y, w * node.ratio, h); walk(node.b, `${path}b`, x + w * node.ratio, y, w * (1 - node.ratio), h); }
    else { walk(node.a, `${path}a`, x, y, w, h * node.ratio); walk(node.b, `${path}b`, x, y + h * node.ratio, w, h * (1 - node.ratio)); }
  };
  walk(layout.root, '', 0, 0, 1, 1);
  return out;
}

/** The pane next to the focused one in `direction` (the nearest whose side touches and overlaps most); none = stay. */
export function focusNeighbor(layout: PaneLayout, direction: FocusDirection): PaneLayout {
  const rects = paneRects(layout);
  const from = rects.find((rect) => rect.id === layout.focus);
  if (!from) return layout;
  const eps = 1e-6;
  const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  let best: { id: string; gap: number; shared: number } | null = null;
  for (const rect of rects) {
    if (rect.id === from.id) continue;
    let gap: number; let shared: number;
    if (direction === 'right') { gap = rect.x - (from.x + from.w); shared = overlap(from.y, from.y + from.h, rect.y, rect.y + rect.h); }
    else if (direction === 'left') { gap = from.x - (rect.x + rect.w); shared = overlap(from.y, from.y + from.h, rect.y, rect.y + rect.h); }
    else if (direction === 'down') { gap = rect.y - (from.y + from.h); shared = overlap(from.x, from.x + from.w, rect.x, rect.x + rect.w); }
    else { gap = from.y - (rect.y + rect.h); shared = overlap(from.x, from.x + from.w, rect.x, rect.x + rect.w); }
    if (gap < -eps || shared <= eps) continue;
    if (!best || gap < best.gap - eps || (Math.abs(gap - best.gap) <= eps && shared > best.shared)) best = { id: rect.id, gap, shared };
  }
  return best ? { ...layout, focus: best.id } : layout;
}

// ── the keyboard ────────────────────────────────────────────────────────────────────────────────────────────────────────
// macOS: ⌘D splits right · ⌘⇧D splits down · ⌥⌘←↑→↓ moves focus. On Ctrl keyboards Ctrl+D belongs to the
// shell (EOF), so terminal splitting deliberately uses Ctrl+Alt+D / Ctrl+Alt+Shift+D and Ctrl+Alt+arrows. Every new
// pane is a plain shell in the same folder; the app menu never claims these terminal accelerators.

export type PaneKeyAction =
  | { readonly kind: 'split'; readonly direction: SplitDirection }
  | { readonly kind: 'new' }
  | { readonly kind: 'close' }
  | { readonly kind: 'focus'; readonly direction: FocusDirection }
  | { readonly kind: 'grid' };

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;
const ARROWS: Record<string, FocusDirection> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

export function paneKeyAction(event: KeyLike, isMac: boolean): PaneKeyAction | null {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (isMac) {
    if (!event.metaKey || event.ctrlKey) return null;
    if (event.altKey && !event.shiftKey && ARROWS[key]) return { kind: 'focus', direction: ARROWS[key]! };
    if (event.altKey) return null;
    if (key === 'd') return { kind: 'split', direction: event.shiftKey ? 'down' : 'right' };
    if (!event.shiftKey && key === 'w') return { kind: 'close' };
    if (!event.shiftKey && key === 't') return { kind: 'new' };
    if (event.shiftKey && key === 'g') return { kind: 'grid' };
    return null;
  }
  // Ctrl+D must reach a Windows shell as EOF. Alt is the terminal-only namespace on Ctrl keyboards.
  if (!event.altKey || event.metaKey) return null;
  if (ARROWS[key] && !event.shiftKey) return { kind: 'focus', direction: ARROWS[key]! };
  if (key === 'd' && !event.ctrlKey) return null;
  if (key === 'd' && event.ctrlKey) return { kind: 'split', direction: event.shiftKey ? 'down' : 'right' };
  // Keep the historical Windows Terminal aliases as well as the explicit Ctrl+Alt contract.
  if (!event.ctrlKey && event.shiftKey && (key === '+' || key === '=')) return { kind: 'split', direction: 'right' };
  if (!event.ctrlKey && event.shiftKey && (key === '_' || key === '-')) return { kind: 'split', direction: 'down' };
  if (key === 'w' && (event.ctrlKey || event.shiftKey) && event.shiftKey) return { kind: 'close' };
  if (key === 't' && (event.ctrlKey || event.shiftKey) && event.shiftKey) return { kind: 'new' };
  if (key === 'g' && (event.ctrlKey || event.shiftKey) && event.shiftKey) return { kind: 'grid' };
  return null;
}

/** The picker: a launcher's one-key shortcut → its id (only installed ones answer). */
export function launcherForKey(launchers: readonly DesktopTerminalLauncherStatus[], key: string): string | null {
  return launchers.find((launcher) => launcher.key === key && launcher.installed)?.id ?? null;
}

/** The numbers a person sees and presses: 1, 2, 3 … over what is installed here, with no gap for what is not. */
export function numberedLaunchers(launchers: readonly DesktopTerminalLauncherStatus[]): DesktopTerminalLauncherStatus[] {
  let next = 1;
  return launchers.map((launcher) => ({ ...launcher, key: launcher.installed && next <= 9 ? String(next++) : '' }));
}

/** Antigravity needs a probed path before it can start. Other launchers can start before the daemon answers. */
export function unknownLauncherStatuses(policy: DesktopTerminalLaunchers): DesktopTerminalLauncherStatus[] {
  return policy.launchers.map((launcher) => ({ ...launcher, installed: launcher.id !== 'agy' }));
}

/** The line typed into a pane's fresh shell for its launcher; null = a plain shell (nothing typed). */
export function launcherStartLine(
  policy: DesktopTerminalLaunchers,
  launcherId: string | null,
  statuses?: readonly DesktopTerminalLauncherStatus[],
): string | null {
  if (launcherId === 'agy') {
    const path = statuses?.find((status) => status.id === launcherId)?.resolvedPath;
    return path ? `${shellQuote(path)}\r` : null;
  }
  const remote = sshLauncher(launcherId);
  // The els screen of another computer comes back by itself after a lost line: this computer's own elanous holds the terminal meanwhile.
  const own = remote?.kind === 'els' && !remote.letIn ? statuses?.find((status) => status.id === 'eln')?.resolvedPath : null;
  if (own) return `${shellQuote(own)} side --on ${remote!.host}\r`;
  if (remote) return `${remote.letIn ? sshLetInCommand(remote.host, remote.letIn) : sshCommand(remote.kind, remote.host)}\r`;
  const launcher = policy.launchers.find((candidate) => candidate.id === launcherId);
  return launcher && launcher.command !== '' ? `${launcher.command}\r` : null;
}

// ── memory (one key per project) ────────────────────────────────────────────────────────────────────────────────────────

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function paneLayoutStorageKey(policy: DesktopTerminalLaunchers, projectId: string | null): string {
  return `${policy.panes.storageKey}.${projectId && projectId.trim() ? projectId.trim() : 'none'}`;
}

const ID_RE = /^[\w.-]{1,128}$/;

function readNode(raw: unknown, depth: number): PaneNode | null {
  if (!raw || typeof raw !== 'object' || depth > 16) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === 'pane') {
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || typeof r.terminalId !== 'string' || !ID_RE.test(r.terminalId)) return null;
    const launcher = isLauncherId(r.launcher) ? r.launcher : null;
    return { kind: 'pane', id: r.id, terminalId: r.terminalId, launcher };
  }
  if (r.kind === 'split') {
    if (r.dir !== 'row' && r.dir !== 'column') return null;
    const a = readNode(r.a, depth + 1);
    const b = readNode(r.b, depth + 1);
    if (!a || !b) return null;
    const ratio = typeof r.ratio === 'number' && r.ratio > 0 && r.ratio < 1 ? r.ratio : 0.5;
    return { kind: 'split', dir: r.dir, ratio, a, b };
  }
  return null;
}

/** A stored layout that does not read back whole (bad JSON, a broken node, repeated ids) is no layout. */
export function readPaneLayout(text: string | null): PaneLayout | null {
  if (!text) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const root = readNode(r.root, 0);
  if (!root) return null;
  const leaves = paneLeaves(root);
  if (new Set(leaves.map((leaf) => leaf.id)).size !== leaves.length) return null;
  if (new Set(leaves.map((leaf) => leaf.terminalId)).size !== leaves.length) return null;
  const focus = typeof r.focus === 'string' && leaves.some((leaf) => leaf.id === r.focus) ? r.focus : leaves[0]!.id;
  return { root, focus, view: r.view === 'grid' ? 'grid' : 'tiles', full: r.full === true };
}

export function loadPaneLayout(storage: StorageLike | null, policy: DesktopTerminalLaunchers, projectId: string | null): PaneLayout | null {
  let text: string | null = null;
  try { text = storage?.getItem(paneLayoutStorageKey(policy, projectId)) ?? null; } catch { text = null; }
  return readPaneLayout(text);
}

export function savePaneLayout(storage: StorageLike | null, policy: DesktopTerminalLaunchers, projectId: string | null, layout: PaneLayout | null): void {
  try { storage?.setItem(paneLayoutStorageKey(policy, projectId), layout ? JSON.stringify(layout) : ''); } catch { /* the layout still applies; only the memory is lost */ }
}

// ── the picker's default (Enter) ────────────────────────────────────────────────────────────────────────────────────────

/** localStorage key: the launcher picked last on this device (the picker's Enter). */
export const LAST_LAUNCHER_KEY = 'elanous.desktop.termLastLauncher';

/** localStorage key: the ssh launchers opened lately on this device, newest first (the picker's order). */
export const RECENT_SSH_KEY = 'elanous.desktop.termRecentSsh';
const RECENT_SSH_KEPT = 8; // not-policy: more than the picker shows at once

export function readRecentSsh(text: string | null): string[] {
  try {
    const raw: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && isKeptSsh(id)).slice(0, RECENT_SSH_KEPT) : [];
  } catch { return []; }
}
export const withRecentSsh = (recent: readonly string[], id: string): string[] => (isKeptSsh(id) ? [id, ...recent.filter((one) => one !== id)].slice(0, RECENT_SSH_KEPT) : [...recent]);

/** Enter in the picker: the last pick when it is still installed, else the first installed (Claude Code in the policy order). */
export function defaultLauncher(launchers: readonly DesktopTerminalLauncherStatus[], last: string | null): string | null {
  if (last && launchers.some((launcher) => launcher.id === last && launcher.installed)) return last;
  return launchers.find((launcher) => launcher.installed)?.id ?? null;
}

// ── the sidebar: a project's terminal sessions ─────────────────────────────────────────────────────────────────────────

/** running = printed lately · idle = alive and quiet · ended = the shell is gone. («needs you» = DESKTOP-STATUS-VOCAB.) */
export type PaneStatus = 'running' | 'idle' | 'ended';

export interface PaneLiveness { readonly terminalId: string; readonly alive: boolean; readonly lastOutputAt: number }

/**
 * One pane's status. `known` = the daemon's answer (null = not asked or not answered: a started pane counts as idle, never
 * as ended on a guess).
 */
export function paneStatus(known: ReadonlyMap<string, PaneLiveness> | null, terminalId: string, now: number, runningMs: number): PaneStatus {
  if (!known) return 'idle';
  const live = known.get(terminalId);
  if (!live || !live.alive) return 'ended';
  return now - live.lastOutputAt <= runningMs ? 'running' : 'idle';
}

export interface ProjectTerminalRow {
  readonly paneId: string;
  readonly terminalId: string;
  readonly launcher: string;
  /** The body badge: claude · codex · agy · eln · sh. */
  readonly badge: string;
  readonly label: string;
  readonly status: Exclude<PaneStatus, 'ended'>;
  readonly lastOutputAt: number;
}

/** The started panes of a project layout: live ones as rows (focus first, then reading order), ended ones only counted. */
export function projectTerminalRows(
  layout: PaneLayout | null,
  launchers: readonly DesktopTerminalLauncher[],
  known: ReadonlyMap<string, PaneLiveness> | null,
  now: number,
  runningMs: number,
): { rows: ProjectTerminalRow[]; ended: number } {
  if (!layout) return { rows: [], ended: 0 };
  const rows: ProjectTerminalRow[] = [];
  let ended = 0;
  for (const pane of paneLeaves(layout.root)) {
    if (pane.launcher === null) continue;
    const status = paneStatus(known, pane.terminalId, now, runningMs);
    if (status === 'ended') { ended++; continue; }
    const launcher = launchers.find((candidate) => candidate.id === pane.launcher);
    rows.push({
      paneId: pane.id,
      terminalId: pane.terminalId,
      launcher: pane.launcher,
      badge: launcher && launcher.command === '' ? 'sh' : pane.launcher,
      label: launcher?.label ?? pane.launcher,
      status,
      lastOutputAt: known?.get(pane.terminalId)?.lastOutputAt ?? 0,
    });
  }
  return { rows, ended };
}

// ── page events (the sidebar ⇄ the terminal area of the same page) ────────────────────────────────────────────────────

/** Sidebar → terminal area: `{ action: 'new' }` opens a new pane (the picker) · `{ action: 'focus', paneId }` shows that pane. */
export { TERMINAL_PANES_EVENT } from '../../../../src/maturity/working-place';
/** Terminal area → sidebar: a project's pane layout changed (re-read it). */
export const TERMINAL_PANES_CHANGED_EVENT = 'elanous:terminal-panes-changed';

/** `new` with a launcher = DESKTOP-AGENT-DROPDOWN: the agent was already picked on the menu — the pane starts it at once. */
export type TerminalPanesCommand = { readonly action: 'new'; readonly launcher?: string } | { readonly action: 'focus'; readonly paneId: string };

export function parseTerminalPanesCommand(detail: unknown): TerminalPanesCommand | null {
  if (!detail || typeof detail !== 'object') return null;
  const d = detail as { action?: unknown; paneId?: unknown; launcher?: unknown };
  if (d.action === 'new') return typeof d.launcher === 'string' && (isLauncherId(d.launcher) || sshLauncher(d.launcher)) ? { action: 'new', launcher: d.launcher } : { action: 'new' };
  if (d.action === 'focus' && typeof d.paneId === 'string' && ID_RE.test(d.paneId)) return { action: 'focus', paneId: d.paneId };
  return null;
}

/** DESKTOP-AGENT-DROPDOWN — the agent picked on the menu starts in the new cell at once only when it is installed; else the
 *  cell waits on its icon tiles (null). An ssh launcher needs nothing installed: a server written by hand is in no list. */
export function pickedLauncherToStart(picked: string | undefined, statuses: readonly DesktopTerminalLauncherStatus[]): string | null {
  return picked && (sshLauncher(picked) !== null || statuses.some((s) => s.id === picked && s.installed)) ? picked : null;
}

/** The menu's keys: 1–5 pick that launcher (installed only) · Enter = the default (the last pick) · anything else = nothing. */
export function menuKeyPick(launchers: readonly DesktopTerminalLauncherStatus[], key: string, defaultId: string | null): string | null {
  if (key === 'Enter') return defaultId && launchers.some((l) => l.id === defaultId && l.installed) ? defaultId : null;
  return launcherForKey(launchers, key);
}
