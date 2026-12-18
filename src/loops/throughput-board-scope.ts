import { branchCellIds, cellRefs } from '../land-graph/cell-link.js';
import type { SweepRow } from '../land-graph/main-cell-link.js';

export interface CellLinkChecklistRef {
  readonly id: string;
  readonly evidence?: string;
  readonly source?: string;
  readonly body?: string;
}

export interface CellLinkBoardInput {
  readonly version: string;
  readonly items: readonly CellLinkChecklistRef[] | null;
  readonly readError?: string;
}

export interface CellLinkSweepRecord {
  readonly pr: number;
  readonly version?: string;
  readonly action: SweepRow['action'] | string;
  readonly cells: readonly string[];
  readonly basis?: string;
  readonly unknown?: readonly string[];
}

export interface CellLinkPrMeta {
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly headRef?: string | null;
}

export interface CellLinkSourceError {
  readonly pr?: number;
  readonly source: string;
  readonly error: string;
}

export interface CellLinkOtherBoardEntry {
  readonly pr: number;
  readonly version: string;
  readonly cell?: string;
  readonly basis: 'checklist-cite' | 'sweep-ledger' | 'pr-ref';
}

export interface CellLinkBoardScopeInput {
  readonly currentVersion: string | null;
  readonly landedPrs: readonly number[] | null;
  readonly landedReadError?: string;
  readonly currentBoardItems: readonly CellLinkChecklistRef[] | null;
  readonly currentBoardReadError?: string;
  readonly otherBoards?: readonly CellLinkBoardInput[];
  readonly sweepRows?: readonly CellLinkSweepRecord[];
  readonly sweepReadError?: string;
  readonly prMetaByNumber?: ReadonlyMap<number, CellLinkPrMeta>;
  readonly prReadErrors?: readonly CellLinkSourceError[];
}

export interface CellLinkBoardScope {
  readonly currentVersion: string | null;
  readonly comparedBoards: readonly string[];
  readonly missingBoards: readonly { readonly version: string; readonly error: string }[];
  readonly currentBoardLinked: readonly number[];
  readonly otherBoardLinked: readonly CellLinkOtherBoardEntry[];
  readonly unattributed: readonly number[];
  readonly sourceReadFailed: readonly CellLinkSourceError[];
  readonly boardUnknown: readonly number[];
  readonly currentBoardDenominator: number | null;
  readonly currentBoardUnlinked: number | null;
}

export const normalizeVersion = (v: string | null | undefined): string => (v ?? '').trim().replace(/-.*$/u, '').toLowerCase();

const SWEEP_LINKED_ACTIONS = new Set(['linked', 'attach', 'already-green', 'auto-cell']);

function citedPrMap(items: readonly CellLinkChecklistRef[]): Map<number, string> {
  const byPr = new Map<number, string>();
  for (const item of items) {
    const text = `${item.evidence ?? ''} ${item.source ?? ''} ${item.body ?? ''}`;
    for (const m of text.matchAll(/(?:#|pr:|pull\/|PREGATE-GREEN\/)(\d{3,6})\b/giu)) {
      const pr = Number(m[1]);
      if (Number.isInteger(pr) && !byPr.has(pr)) byPr.set(pr, item.id);
    }
  }
  return byPr;
}

function matchPrMetaAgainstBoard(meta: CellLinkPrMeta, items: readonly CellLinkChecklistRef[]): string | null {
  if (!items.length) return null;
  const refs = cellRefs({ title: meta.title, body: meta.body ?? '' }, items);
  if (refs.found.length > 0) return refs.found[0]!.id;
  const br = branchCellIds(meta.headRef, items.map(i => i.id));
  return br.length > 0 ? br[0]! : null;
}

/**
 * THROUGHPUT-CELL-LINK-BOARD-SCOPE: separate recent landed PRs into
 * current-board linked · other-board linked · unattributed · source-read-failed / board-unknown,
 * reusing #40437 (cell-link.jsonl sweep rows) and #40350 (cellRefs/branchCellIds).
 * Other-board lands are excluded from the current-board L-CELL-LINK denominator.
 * Source read failures (including gh refusals) are never converted to 0 or counted as linked.
 */
export function classifyCellLinkBoardScope(input: CellLinkBoardScopeInput): CellLinkBoardScope {
  const curNorm = normalizeVersion(input.currentVersion);
  const comparedBoards: string[] = [];
  const missingBoards: Array<{ version: string; error: string }> = [];
  const sourceReadFailed: CellLinkSourceError[] = [];

  if (input.landedPrs === null) {
    sourceReadFailed.push({ source: 'git-log', error: input.landedReadError ?? 'git log read failed' });
  }
  if (input.currentBoardItems === null) {
    const err = input.currentBoardReadError ?? 'checklist read failed';
    if (input.currentVersion) missingBoards.push({ version: input.currentVersion, error: err });
    sourceReadFailed.push({ source: `checklist(${input.currentVersion ?? '?'})`, error: err });
  } else if (input.currentVersion) {
    comparedBoards.push(input.currentVersion);
  }

  const loadedOtherBoards: Array<{ version: string; norm: string; items: readonly CellLinkChecklistRef[]; cited: Map<number, string> }> = [];
  for (const board of input.otherBoards ?? []) {
    const norm = normalizeVersion(board.version);
    if (curNorm && norm && norm === curNorm) continue;
    if (board.items === null || board.readError) {
      const err = board.readError ?? 'checklist read failed';
      missingBoards.push({ version: board.version, error: err });
      sourceReadFailed.push({ source: `checklist(${board.version})`, error: err });
      continue;
    }
    comparedBoards.push(board.version);
    loadedOtherBoards.push({ version: board.version, norm, items: board.items, cited: citedPrMap(board.items) });
  }

  if (input.sweepReadError) {
    sourceReadFailed.push({ source: 'cell-link.jsonl', error: input.sweepReadError });
  }

  const sweepCurrent = new Map<number, string>();
  const sweepOther = new Map<number, { version: string; cell?: string }>();
  for (const row of input.sweepRows ?? []) {
    if (!SWEEP_LINKED_ACTIONS.has(row.action) || row.cells.length === 0) continue;
    const rowNorm = normalizeVersion(row.version);
    if (curNorm && rowNorm === curNorm) {
      if (!sweepCurrent.has(row.pr)) sweepCurrent.set(row.pr, row.cells[0]!);
    } else if (row.version && (!curNorm || rowNorm !== curNorm)) {
      if (!sweepOther.has(row.pr)) sweepOther.set(row.pr, { version: row.version, cell: row.cells[0] });
    }
  }

  const perPrErrors = new Map<number, CellLinkSourceError[]>();
  for (const err of input.prReadErrors ?? []) {
    if (typeof err.pr === 'number') {
      const list = perPrErrors.get(err.pr) ?? [];
      list.push(err);
      perPrErrors.set(err.pr, list);
    } else {
      sourceReadFailed.push(err);
    }
  }

  if (input.landedPrs === null || input.currentBoardItems === null) {
    for (const errs of perPrErrors.values()) sourceReadFailed.push(...errs);
    return {
      currentVersion: input.currentVersion,
      comparedBoards,
      missingBoards,
      currentBoardLinked: [],
      otherBoardLinked: [],
      unattributed: [],
      sourceReadFailed,
      boardUnknown: input.landedPrs ? [...new Set(input.landedPrs)] : [],
      currentBoardDenominator: null,
      currentBoardUnlinked: null,
    };
  }

  const currentCited = citedPrMap(input.currentBoardItems);
  const uniquePrs = [...new Set(input.landedPrs)];
  const currentBoardLinked: number[] = [];
  const otherBoardLinked: CellLinkOtherBoardEntry[] = [];
  const unattributed: number[] = [];
  const boardUnknown: number[] = [];
  const otherBoardIncomplete = missingBoards.length > 0 || Boolean(input.sweepReadError);

  for (const pr of uniquePrs) {
    const meta = input.prMetaByNumber?.get(pr);

    // 1) Current board linkage: checklist citation -> #40437 sweep ledger -> #40350 PR refs/branch
    if (currentCited.has(pr) || sweepCurrent.has(pr) || (meta && matchPrMetaAgainstBoard(meta, input.currentBoardItems) !== null)) {
      currentBoardLinked.push(pr);
      continue;
    }

    // 2) Other board linkage: checklist citation -> #40437 sweep ledger -> #40350 PR refs/branch
    let matchedOther: CellLinkOtherBoardEntry | null = null;
    for (const ob of loadedOtherBoards) {
      const cell = ob.cited.get(pr);
      if (cell) {
        matchedOther = { pr, version: ob.version, cell, basis: 'checklist-cite' };
        break;
      }
    }
    if (!matchedOther) {
      const sw = sweepOther.get(pr);
      if (sw) {
        matchedOther = { pr, version: sw.version, ...(sw.cell ? { cell: sw.cell } : {}), basis: 'sweep-ledger' };
      }
    }
    if (!matchedOther && meta) {
      for (const ob of loadedOtherBoards) {
        const cell = matchPrMetaAgainstBoard(meta, ob.items);
        if (cell) {
          matchedOther = { pr, version: ob.version, cell, basis: 'pr-ref' };
          break;
        }
      }
    }
    if (matchedOther) {
      otherBoardLinked.push(matchedOther);
      continue;
    }

    // 3) Source read failure for this PR (e.g. gh refusal) — never turn into 0 or linked
    const prErrs = perPrErrors.get(pr);
    if (prErrs && prErrs.length > 0) {
      sourceReadFailed.push(...prErrs);
      boardUnknown.push(pr);
      continue;
    }

    // 4) Other-board or sweep ledger unreadable → board unknown rather than falsely blaming current board
    if (otherBoardIncomplete) {
      boardUnknown.push(pr);
      continue;
    }

    // 5) Genuinely unattributed on current and all compared boards
    unattributed.push(pr);
  }

  // Keep any remaining per-PR read errors for PRs outside uniquePrs surfaced
  const seenPrs = new Set(uniquePrs);
  for (const [pr, errs] of perPrErrors) {
    if (!seenPrs.has(pr)) sourceReadFailed.push(...errs);
  }

  const measuredCurrentCount = currentBoardLinked.length + unattributed.length;
  const allUnmeasuredByFailure = measuredCurrentCount === 0 && (sourceReadFailed.length > 0 || boardUnknown.length > 0);
  const currentBoardDenominator = allUnmeasuredByFailure ? null : measuredCurrentCount;
  const currentBoardUnlinked = allUnmeasuredByFailure ? null : unattributed.length;

  return {
    currentVersion: input.currentVersion,
    comparedBoards,
    missingBoards,
    currentBoardLinked,
    otherBoardLinked,
    unattributed,
    sourceReadFailed,
    boardUnknown,
    currentBoardDenominator,
    currentBoardUnlinked,
  };
}
