// DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT (대표 12-08 · DESKTOP-SHELL-REDESIGN §4f) — the Terminal mode's top-right chat is the
// same conversation seen as a «conductor»: one engine, one memory, two views. In the Terminal mode a turn carries the open
// terminal cells (body · state word · last line) on the turn's existing `_meta.elanous` envelope, and three conductor tools
// light up (send a line to cells · a one-line summary per cell · one suggested next cell). The Chat mode's view is plain:
// no cell context, no tools. The mode-specific values live in graphs/policies/desktop-modes.yaml.
import { createContext, useContext } from 'react';
import { parse } from 'yaml';
import layoutPack from '../../../../graphs/policies/desktop-layout.yaml';
import modesPack from '../../../../graphs/policies/desktop-modes.yaml';
import { PANE_STATE_DOT, PANE_STATE_LABEL, type PaneState } from '../../../../src/maturity/desktop-overview';
import type { DesktopSpace } from './desktop-space';
import type { Words } from './screen-words';

export type ChatView = 'conductor' | 'plain';

export interface ConductorPolicy {
  readonly views: Readonly<Record<DesktopSpace, ChatView>>;
  /** At most this many cells in a turn's context (the rest = «+n more»). */
  readonly maxCells: number;
  /** A cell's last line is the last non-blank line among its final `tailLines` lines. */
  readonly tailLines: number;
  /** The one line shown when no terminal cell is open. */
  readonly emptyNote: string;
}

const isView = (value: unknown): value is ChatView => value === 'conductor' || value === 'plain';
const posInt = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`desktop-layout policy: modes.${field} must be a positive integer`);
  }
  return value;
};

/** Parse (and clamp) the conductor part of a desktop-layout pack. A malformed field throws, naming it. */
export function parseConductorPolicy(source: unknown): ConductorPolicy {
  const pack = (typeof source === 'string' ? parse(source) : source) as {
    cells?: { max_cells?: unknown };
    modes?: { chat?: { chat_view?: unknown }; terminal?: { chat_view?: unknown }; conductor?: { max_cells?: unknown; tail_lines?: unknown; empty_note?: unknown } };
  };
  const modes = pack.modes;
  const chat = modes?.chat?.chat_view;
  const terminal = modes?.terminal?.chat_view;
  if (!isView(chat)) throw new Error('desktop-layout policy: modes.chat.chat_view must be conductor or plain');
  if (!isView(terminal)) throw new Error('desktop-layout policy: modes.terminal.chat_view must be conductor or plain');
  const emptyNote = modes?.conductor?.empty_note;
  if (typeof emptyNote !== 'string' || !emptyNote.trim()) throw new Error('desktop-layout policy: modes.conductor.empty_note must be a sentence');
  const cellLimit = posInt(pack.cells?.max_cells, 'cells.max_cells');
  return {
    views: { chat, terminal },
    // A context never lists more cells than a project can hold.
    maxCells: Math.min(posInt(modes?.conductor?.max_cells, 'conductor.max_cells'), cellLimit),
    tailLines: posInt(modes?.conductor?.tail_lines, 'conductor.tail_lines'),
    emptyNote: emptyNote.trim(),
  };
}

let cached: ConductorPolicy | null = null;
export function conductorPolicy(): ConductorPolicy {
  if (cached === null) {
    const layout = (typeof layoutPack === 'string' ? parse(layoutPack) : layoutPack) as { cells?: unknown } | null;
    const modes = (typeof modesPack === 'string' ? parse(modesPack) : modesPack) as { modes?: unknown } | null;
    cached = parseConductorPolicy({ cells: layout?.cells, modes: modes?.modes });
  }
  return cached;
}

/** The chat's view in a mode (the policy's `modes.<mode>.chat_view`). */
export function chatViewFor(space: DesktopSpace, policy: ConductorPolicy = conductorPolicy()): ChatView {
  return policy.views[space];
}

/** A terminal cell as the conductor sees it. */
export interface ConductorCellInput {
  readonly id: string;
  readonly kind: string;
  readonly terminalId?: string | undefined;
  readonly launcher?: string | null | undefined;
}

export interface ConductorRow {
  readonly id: string;
  readonly terminalId: string;
  /** What runs in the cell: codex · claude · agy · eln · shell (the cell's launcher). */
  readonly body: string;
  /** The Overview's state word, or `unknown` before the first read. */
  readonly state: PaneState | 'unknown';
  readonly lastLine: string;
  /** Zero-based order in the terminal layout, independent of attention sorting. */
  readonly position?: number;
}

export interface ConductorContext {
  readonly rows: readonly ConductorRow[];
  /** Cells left out by `conductor.max_cells`. */
  readonly more: number;
}

const needsYou = (state: ConductorRow['state']): boolean => state !== 'unknown' && PANE_STATE_DOT[state] === 'need';

/**
 * The open terminal cells as a turn's context: ⚠ (needs-you) cells first, then the cells in their order; at most
 * `maxCells` rows, the rest counted in `more`. Cells that have not picked what to run yet are not terminals yet.
 */
export function conductorContext(
  cells: readonly ConductorCellInput[],
  statusOf: (terminalId: string) => PaneState | undefined,
  tailOf: (terminalId: string) => readonly string[] | undefined,
  policy: ConductorPolicy = conductorPolicy(),
): ConductorContext {
  const all: ConductorRow[] = [];
  for (const cell of cells) {
    if (cell.kind !== 'terminal' || !cell.terminalId || !cell.launcher) continue;
    const tail = (tailOf(cell.terminalId) ?? []).slice(-policy.tailLines);
    const lastLine = [...tail].reverse().find((line) => line.trim().length > 0)?.trim() ?? '';
    all.push({ id: cell.id, terminalId: cell.terminalId, body: cell.launcher, state: statusOf(cell.terminalId) ?? 'unknown', lastLine });
  }
  const ordered = [...all.filter((row) => needsYou(row.state)), ...all.filter((row) => !needsYou(row.state))];
  return { rows: ordered.slice(0, policy.maxCells), more: Math.max(0, ordered.length - policy.maxCells) };
}

export const stateWord = (state: ConductorRow['state']): string => (state === 'unknown' ? 'Unknown' : PANE_STATE_LABEL[state]);

/** `cells.summary` — one line per cell. */
export function conductorSummary(context: ConductorContext, t: Words): string[] {
  const lines = context.rows.map((row) => `${row.body} · ${t(stateWord(row.state))}${row.lastLine ? ` · ${row.lastLine}` : ''}`);
  return context.more > 0 ? [...lines, t('+{count} more', { count: context.more })] : lines;
}

/** `cells.suggest` — one cell to look at next (a picker item; the person clicks it): a ⚠ cell first, then an idle one. */
export function conductorSuggest(context: ConductorContext, t: Words): { id: string; label: string } | null {
  const pick = context.rows.find((row) => needsYou(row.state))
    ?? context.rows.find((row) => row.state === 'idle' || row.state === 'done')
    ?? context.rows[0];
  return pick ? { id: pick.id, label: `${pick.body} · ${t(stateWord(pick.state))}` } : null;
}

/** What a terminal answered to a line of the app (`terminal/line`, src/terminal-hand/write-line.ts). */
export interface LineAnswer { readonly state: 'sent' | 'held' | 'unsure'; readonly why?: string }

/** `cells.send` — one line per chosen open cell (duplicates and unknown ids dropped); the service looks before it writes and presses Enter itself. */
export function planCellsSend(context: ConductorContext, ids: readonly string[], line: string): Array<{ terminalId: string; body: string; line: string }> {
  const text = line.trim();
  if (!text) return [];
  const wanted = new Set(ids);
  return context.rows.filter((row) => wanted.has(row.id)).map((row) => ({ terminalId: row.terminalId, body: row.body, line: text }));
}

/** The tools are on only in the conductor view with at least one terminal cell. */
export function conductorToolsOn(view: ChatView, context: ConductorContext): boolean {
  return view === 'conductor' && context.rows.length > 0;
}

/** What a turn carries on `_meta.elanous.conductor` (nothing in the plain view). */
export function conductorTurnMeta(view: ChatView, context: ConductorContext, layout?: readonly ConductorCellInput[]): { cells: ConductorRow[]; more: number } | null {
  if (view !== 'conductor' || context.rows.length === 0) return null;
  const terminals = layout?.filter((cell) => cell.kind === 'terminal' && cell.terminalId && cell.launcher);
  return { cells: context.rows.map((row) => {
    const position = terminals?.findIndex((cell) => cell.id === row.id);
    return position !== undefined && position >= 0 ? { ...row, position } : row;
  }), more: context.more };
}

// The turn's cells belong to the view that sends it: CellShell provides its current snapshot to the chat it holds, and that
// chat reads it when it sends (no page-wide store — two views of one conversation never see each other's cells).
export type ConductorTurnMeta = { cells: ConductorRow[]; more: number };
export const ConductorTurnContext = createContext<() => ConductorTurnMeta | null>(() => null);
export function useConductorTurnMeta(): () => ConductorTurnMeta | null {
  return useContext(ConductorTurnContext);
}

/** A conductor note belongs to the conversation it was made in: another conversation's chat ignores it. */
export function conductorNoteFor(detail: unknown, sessionId: string | null | undefined): { id: string; text: string } | null {
  const note = detail as { id?: unknown; text?: unknown; sessionId?: unknown } | null | undefined;
  if (typeof note?.id !== 'string' || typeof note.text !== 'string' || typeof note.sessionId !== 'string') return null;
  return sessionId && note.sessionId === sessionId ? { id: note.id, text: note.text } : null;
}

/** A conductor result (summary · send receipt) posted into the same chat history. */
export const CONDUCTOR_NOTE_EVENT = 'elanous:conductor-note';
