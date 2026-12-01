// KIT mail-route · the cell a ✋ is about and who owns it — the live lookups behind hand-routes.yaml `cell-owner` and
// the `hand-ask:<root>:<cell>` dedupe identity. One checklist read per process per minute (the active board version).
// Under bun test there is no live lookup (a test must never open the real ledger); every caller can inject its own.
import { claimedCellOf } from '../../seat/hand-tab-title.js';
import { readHandRoutes } from './hand-routes.js';

export interface HandCellLookups {
  /** The yellow cell `seat` holds (null = none / unknown). */
  readonly claimedCellOf: (seat: string) => string | null;
  /** The checklist owner of `cell` (null = unknown cell). */
  readonly cellOwnerOf: (cell: string) => string | null;
}

interface Row { readonly id: string; readonly status: string; readonly owner?: string; readonly updatedAt?: string }

/** Lookups over a fixed cell list. Pure. */
export function handCellLookupsFrom(cells: () => readonly Row[]): HandCellLookups {
  return {
    claimedCellOf: (seat) => { try { return claimedCellOf(seat, cells()) ?? null; } catch { return null; } },
    cellOwnerOf: (cell) => { try { return cells().find((c) => c.id.toUpperCase() === cell.trim().toUpperCase())?.owner ?? null; } catch { return null; } },
  };
}

const CACHE_MS = 60_000;

export interface WorkingBoardHandCellOptions {
  readonly now?: () => number;
  readonly cacheMs?: number;
  readonly readVersion?: () => string;
  readonly list?: (version: string) => readonly Row[];
}

/**
 * WORK-NEXT-AFTER-CUT-READERS: lookups backed by the working-version resolver (`workingBoardVersion()` — after a cut,
 * the next scheduled board). The per-minute cache is keyed by version so a cut transition invalidates immediately.
 */
export function workingBoardHandCellLookups(opts: WorkingBoardHandCellOptions = {}): HandCellLookups {
  let cached: { at: number; version: string; rows: readonly Row[] } | null = null;
  const now = opts.now ?? Date.now;
  const cacheMs = opts.cacheMs ?? CACHE_MS;
  const readVersion = opts.readVersion ?? (() => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const { workingBoardVersion } = require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js');
    return workingBoardVersion();
  });
  const list = opts.list ?? ((version: string): readonly Row[] => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    return listChecklist(version).items;
  });
  return handCellLookupsFrom(() => {
    const version = readVersion();
    const at = now();
    if (cached && cached.version === version && at - cached.at < cacheMs) return cached.rows;
    let rows: readonly Row[] = [];
    try { rows = list(version); } catch { rows = []; }
    cached = { at, version, rows };
    return rows;
  });
}

let liveLookupsSingleton: HandCellLookups | null = null;

/** The live lookups (null under bun test). Read failures answer «unknown», never throw. */
export function liveHandCellLookups(): HandCellLookups | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  return (liveLookupsSingleton ??= workingBoardHandCellLookups());
}

let ladderCached: { at: number; parentOf: (seat: string) => string } | null = null;

/**
 * HAND-ROUTE-GUARDIAN-MISROUTE — the hand's own coordinator for hand-routes.yaml `defaultOwner: coordinator`: the live
 * federation ladder (els journal ⊕ federation.yaml ⊕ org map), re-read at most every hand-routes.yaml `ladderCacheMinutes`. Null under bun test; an
 * unreadable ladder answers null (the ✋ keeps its address).
 */
export function liveHandParentOf(): ((seat: string) => string | null) | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  return (seat) => {
    try {
      if (!ladderCached || Date.now() - ladderCached.at > readHandRoutes().ladderCacheMs) {
        /* eslint-disable-next-line @typescript-eslint/no-require-imports */
        const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
        const ladder = loadFederationLadder();
        ladderCached = { at: Date.now(), parentOf: (s) => ladder.parentOf(s) };
      }
      return ladderCached.parentOf(seat);
    } catch { return null; }
  };
}
