// Browser-safe shared policy parser and resolver.
import { parse } from 'yaml';

/** What the screen is in when a gesture arrives. */
export interface LayoutModeState {
  readonly view: 'tab' | 'tile';
  /** A popup layer has the keys (popup terminal · files · notes · side chat …). */
  readonly popup_focused: boolean;
  /** The tab's own pane tracks its own mouse (vim with mouse on · a TUI). */
  readonly pane_mouse: boolean;
  /** The pointer is on a split-off shell (a plain shell: never tracks the mouse for els). */
  readonly on_split_shell: boolean;
  /** The terminal is below the narrow width (one dropdown instead of the side list). */
  readonly narrow: boolean;
}

export type RightClick = 'menu' | 'pane' | 'none';

export interface LayoutModeRow {
  readonly id: string;
  readonly when: Partial<LayoutModeState>;
  readonly rightClick: RightClick;
  readonly split: boolean;
  readonly side: boolean;
  readonly reason: string;
}

export interface LayoutModesTable {
  /** A narrow terminal hides the side tab before the split tree goes below its minimum width. */
  readonly sideYieldsToSplit: boolean;
  readonly rows: readonly LayoutModeRow[];
}

export interface LayoutModeAnswer {
  readonly row: string;
  readonly rightClick: RightClick;
  readonly split: { readonly enabled: boolean; readonly reason: string };
  readonly side: { readonly enabled: boolean; readonly reason: string };
}

export const STATE_KEYS = ['view', 'popup_focused', 'pane_mouse', 'on_split_shell', 'narrow'] as const;

/** The first row whose every `when` key equals the state. A table without a catch-all for a state is a pack error. */
export function resolveLayoutModes(table: LayoutModesTable, state: LayoutModeState): LayoutModeAnswer {
  const row = table.rows.find((one) => Object.entries(one.when).every(([key, value]) => state[key as keyof LayoutModeState] === value));
  if (!row) throw new Error(`els-layout-modes: no row matches ${JSON.stringify(state)}`);
  return {
    row: row.id,
    rightClick: row.rightClick,
    split: { enabled: row.split, reason: row.split ? '' : row.reason },
    side: { enabled: row.side, reason: row.side ? '' : row.reason },
  };
}

const onOff = (value: unknown, field: string): boolean => {
  if (value === 'on' || value === true) return true;
  if (value === 'off' || value === false) return false;
  throw new Error(`els-layout-modes: ${field} must be on or off`);
};

export function parseLayoutModes(text: unknown): LayoutModesTable {
  const raw = (typeof text === 'string' ? parse(text) : text) as { version?: unknown; side_yields_to_split?: unknown; rows?: unknown } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-layout-modes: version must be 1');
  if (!Array.isArray(raw.rows) || raw.rows.length === 0) throw new Error('els-layout-modes: rows must be a non-empty list');
  const ids = new Set<string>();
  const rows = raw.rows.map((one: unknown, at: number): LayoutModeRow => {
    const row = (one ?? {}) as Record<string, unknown>;
    const field = `rows[${at}]`;
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) throw new Error(`els-layout-modes: ${field}.id must be a unique name`);
    ids.add(row.id);
    const when = (row.when ?? {}) as Record<string, unknown>;
    if (typeof when !== 'object' || Array.isArray(when)) throw new Error(`els-layout-modes: ${field}.when must be a map`);
    for (const [key, value] of Object.entries(when)) {
      if (!(STATE_KEYS as readonly string[]).includes(key)) throw new Error(`els-layout-modes: ${field}.when.${key} is not a state key`);
      if (key === 'view' ? value !== 'tab' && value !== 'tile' : typeof value !== 'boolean') throw new Error(`els-layout-modes: ${field}.when.${key} has a bad value`);
    }
    if (row.right_click !== 'menu' && row.right_click !== 'pane' && row.right_click !== 'none') throw new Error(`els-layout-modes: ${field}.right_click must be menu, pane or none`);
    const split = onOff(row.split, `${field}.split`);
    const side = onOff(row.side, `${field}.side`);
    const reason = typeof row.reason === 'string' ? row.reason : '';
    if ((!split || !side) && !reason) throw new Error(`els-layout-modes: ${field}.reason is required when something is off`);
    return { id: row.id, when: when as Partial<LayoutModeState>, rightClick: row.right_click, split, side, reason };
  });
  return { sideYieldsToSplit: raw.side_yields_to_split === true, rows };
}
