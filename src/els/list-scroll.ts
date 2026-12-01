// LOOPS-TAB-SCROLL (CEO 12-01 17:4x «한 번에 안 보이니 pagination · 페이지 구분 전에 스크롤이라도»): the scroll · page · filter
// state of a read-only list tab («↻ loops (N)» · «⏱ triggers (M)»). Pure: a key goes in, the next state comes out; the CLI
// draws `listWindow` of it. No timers, no I/O — the tab redraws on a key or when its registry file changes.
//
// Keys: ↑↓ / j k = one row · PgUp PgDn = one screen · g G (Home End) = top / bottom · mouse wheel = three rows ·
// n p = next / previous page · 1–9 = page k · / = search (Enter keeps it · Esc clears) · e = exceptions only · a = all ·
// Enter = open the row · Ctrl-C = quit.

export type ListFilter = 'all' | 'exceptions';

export interface ListState {
  /** Index of the selected row in the visible (filtered) rows. */
  readonly cursor: number;
  /** First visible row of the window. */
  readonly top: number;
  readonly filter: ListFilter;
  readonly query: string;
  /** `/` was pressed: printable keys go into the query until Enter or Esc. */
  readonly typing: boolean;
}

export const initialListState: ListState = { cursor: 0, top: 0, filter: 'all', query: '', typing: false };

/** What a row offers the filter: exceptions-first sorting and `/` search. */
export interface ListItem { readonly attention: boolean; readonly haystack: string }

export type ListAction = 'none' | 'open' | 'quit';

/** Rows the filter and the query keep, attention rows first (stable — the registry order is kept inside each group). */
export function visibleItems<T extends ListItem>(items: readonly T[], state: Pick<ListState, 'filter' | 'query'>): T[] {
  const q = state.query.trim().toLowerCase();
  const kept = items.filter((item) => (state.filter === 'all' || item.attention) && (!q || item.haystack.toLowerCase().includes(q)));
  return [...kept.filter((item) => item.attention), ...kept.filter((item) => !item.attention)];
}

/** One terminal key chunk may hold several keys (a wheel burst · a paste): split into escape sequences and characters. */
export function splitKeys(chunk: string): string[] {
  return chunk.match(/\u001b\[<\d+;\d+;\d+[Mm]|\u001b\[[0-9;]*[~A-Za-z]|\u001bO[A-Za-z]|[\s\S]/gu) ?? [];
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** Keep the cursor inside [0, total) and the window over it (`pageRows` rows tall). */
export function settle(state: ListState, total: number, pageRows: number): ListState {
  const rows = Math.max(1, pageRows);
  const cursor = total === 0 ? 0 : clamp(state.cursor, 0, total - 1);
  let top = clamp(state.top, 0, Math.max(0, total - rows));
  if (cursor < top) top = cursor;
  if (cursor >= top + rows) top = cursor - rows + 1;
  return { ...state, cursor, top };
}

const WHEEL_ROWS = 3;
/** Rows one mouse-wheel notch moves (SGR mouse report: 64 = up · 65 = down) · 0 = not a wheel key. */
export const wheelStep = (key: string): number => {
  const hit = /^\u001b\[<(\d+);\d+;\d+[Mm]$/u.exec(key);
  if (!hit) return 0;
  const code = Number(hit[1]);
  return code === 64 ? -WHEEL_ROWS : code === 65 ? WHEEL_ROWS : 0;
};

/** The next state after one key (`total` = visible rows before the key). */
export function listKey(state: ListState, key: string, total: number, pageRows: number): { state: ListState; action: ListAction } {
  const rows = Math.max(1, pageRows);
  const done = (next: ListState, action: ListAction = 'none'): { state: ListState; action: ListAction } => ({ state: next, action });
  if (key === '\u0003') return done(state, 'quit');
  if (state.typing) {
    if (key === '\r' || key === '\n') return done({ ...state, typing: false });
    if (key === '\u001b') return done({ ...state, typing: false, query: '', cursor: 0, top: 0 });
    if (key === '\u007f' || key === '\b') return done({ ...state, query: [...state.query].slice(0, -1).join(''), cursor: 0, top: 0 });
    if (key.length === 1 && key >= ' ' || (key.length > 1 && !key.startsWith('\u001b'))) return done({ ...state, query: state.query + key, cursor: 0, top: 0 });
    return done(state);
  }
  const move = (cursor: number, top = state.top): { state: ListState; action: ListAction } => done(settle({ ...state, cursor, top }, total, rows));
  const page = (k: number): { state: ListState; action: ListAction } => {
    const pages = Math.max(1, Math.ceil(total / rows));
    const at = clamp(k, 0, pages - 1) * rows;
    return done(settle({ ...state, cursor: at, top: at }, total, rows));
  };
  const step = wheelStep(key);
  if (step) return done(settle({ ...state, cursor: state.cursor + step, top: state.top + step }, total, rows));
  switch (key) {
    case '\u001b[A': case 'k': return move(state.cursor - 1);
    case '\u001b[B': case 'j': return move(state.cursor + 1);
    case '\u001b[5~': return move(state.cursor - rows, state.top - rows);
    case '\u001b[6~': case ' ': return move(state.cursor + rows, state.top + rows);
    case 'g': case '\u001b[H': case '\u001b[1~': case '\u001bOH': return move(0, 0);
    case 'G': case '\u001b[F': case '\u001b[4~': case '\u001bOF': return move(total - 1, total);
    case 'n': return page(Math.floor(state.top / rows) + 1);
    case 'p': return page(Math.ceil(state.top / rows) - 1);
    case '/': return done({ ...state, typing: true, query: '', cursor: 0, top: 0 });
    case 'e': return done({ ...state, filter: state.filter === 'exceptions' ? 'all' : 'exceptions', cursor: 0, top: 0 });
    case 'a': case '\u001b': return done({ ...state, filter: 'all', query: '', cursor: 0, top: 0 });
    case '\r': case '\n': return done(state, total > 0 ? 'open' : 'none');
    default:
      if (/^[1-9]$/u.test(key)) return page(Number(key) - 1);
      return done(state);
  }
}

/** «31–60 / 130 · page 2/5» (the rows on screen of the visible rows) · «0 / 0» when nothing is visible. */
export function positionLabel(top: number, pageRows: number, total: number): string {
  if (total === 0) return '0 / 0';
  const rows = Math.max(1, pageRows);
  const last = Math.min(total, top + rows);
  return `${top + 1}–${last} / ${total} · page ${Math.floor((last - 1) / rows) + 1}/${Math.max(1, Math.ceil(total / rows))}`;
}

/** «filter: exceptions · search "cron"» — what narrows the list now (empty = nothing). */
export function filterLabel(state: ListState): string {
  const parts = [...(state.filter === 'exceptions' ? ['exceptions only'] : []), ...(state.query || state.typing ? [`search "${state.query}${state.typing ? '▏' : ''}"`] : [])];
  return parts.join(' · ');
}

/** Lines of the header a list screen keeps above its rows (title · summary · position · rule). */
export const LIST_HEAD_LINES = 4;
/** Rows a list screen of `height` lines shows (the last terminal line stays empty so the screen never scrolls itself). */
export const listPageRows = (height: number): number => Math.max(1, height - 1 - LIST_HEAD_LINES);
