// ELS-TILE-SPACE-PAGING (under ELS-TILE-OFFICIAL):
//   ① Space tile mode: 1 space = 1 summary tile (coordinator · hand count · status dots · active items), Enter drills into its tab tiles.
//   ② Explicit grid spec (2x2 / 3x3 / 4x3 / auto) + paging (page badge 1/N · key paging [ / ] · demo --auto-page).
//   ③ Two-step space ↔ tab navigation with focus & page restoration on climb-back.

export interface AutoPageInput {
  readonly nowMs: number;
  readonly lastAdvanceMs: number | undefined;
  readonly autoPageMs: number | undefined;
  readonly page: number;
  readonly pages: number;
}

export interface AutoPageResult {
  readonly page: number;
  readonly lastAdvanceMs: number | undefined;
  readonly advanced: boolean;
}

/**
 * Pure auto-page scheduler step (fixes two bugs: first tick arms timer even when nowMs === 0,
 * and returns `advanced: true` so the caller always repaints when the page turns).
 */
export function nextAutoPageState(input: AutoPageInput): AutoPageResult {
  const { nowMs, lastAdvanceMs, autoPageMs, page, pages } = input;
  if (!autoPageMs || autoPageMs <= 0) {
    return { page, lastAdvanceMs, advanced: false };
  }
  if (lastAdvanceMs === undefined) {
    return { page, lastAdvanceMs: nowMs, advanced: false };
  }
  if (nowMs - lastAdvanceMs < autoPageMs) {
    return { page, lastAdvanceMs, advanced: false };
  }
  if (pages <= 1) {
    return { page: 0, lastAdvanceMs: nowMs, advanced: false };
  }
  const nextPage = (page + 1) % pages;
  return { page: nextPage, lastAdvanceMs: nowMs, advanced: nextPage !== page };
}

/** Wrap-around page step for `[` (prev) and `]` (next). */
export function stepPage(page: number, pages: number, dir: 'next' | 'prev'): number {
  const total = Math.max(1, pages);
  const clamped = Math.min(Math.max(0, page), total - 1);
  return (clamped + (dir === 'next' ? 1 : total - 1)) % total;
}

/**
 * Compute the `{ page, focus }` in SPACES mode that points back to `targetWs` (by id or name)
 * when climbing up from a space's tab grid via Esc.
 */
export function spaceFocusForWorkspace(
  spaces: readonly { readonly wsId: string; readonly name: string }[],
  targetWs: string | undefined,
  capacity: number,
): { readonly page: number; readonly focus: number } {
  if (!targetWs || spaces.length === 0) return { page: 0, focus: 0 };
  const idx = spaces.findIndex((s) => s.wsId === targetWs || s.name === targetWs);
  if (idx < 0) return { page: 0, focus: 0 };
  const perPage = Math.max(1, capacity);
  return {
    page: Math.floor(idx / perPage),
    focus: idx % perPage,
  };
}

/** Visible space IDs on the current page of SPACES mode (avoids polling off-page space screens). */
export function visibleSpaceIds(visibleTiles: readonly ({ readonly pane: string } | undefined)[]): Set<string> {
  const ids = new Set<string>();
  for (const tile of visibleTiles) {
    if (tile?.pane.startsWith('space:')) ids.add(tile.pane.slice('space:'.length));
  }
  return ids;
}
