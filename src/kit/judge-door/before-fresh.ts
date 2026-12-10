import { doorFingerprint, doorHolds, type DoorBlock } from './index.js';

export interface DoorCellSnapshot {
  readonly status: string;
  readonly title?: string | null;
  readonly evidence?: string | null;
  readonly doneCriterion?: string | null;
  readonly contract?: unknown;
}

export interface DoorBeforeFreshInput<TCell extends DoorCellSnapshot = DoorCellSnapshot, TFact = unknown> {
  readonly cell: TCell;
  readonly viewPrFacts: ReadonlyMap<number, TFact>;
  readonly held: DoorBlock | undefined;
  readonly build: string | null;
  readonly nowMs: number;
  readonly doorHoldMs: number;
}

export type DoorBeforeFreshResult<TFact = unknown> =
  | {
      readonly skippedFresh: true;
      readonly held: DoorBlock;
      readonly doorFp: string;
      readonly facts: ReadonlyMap<number, TFact>;
    }
  | {
      readonly skippedFresh: false;
      readonly held: DoorBlock | undefined;
      readonly preFp: string | null;
    };

/** Extract PR facts already present in viewPrFacts that are referenced by this cell's evidence text. */
export function viewFactsForCell<TFact>(
  cell: Pick<DoorCellSnapshot, 'evidence'>,
  viewPrFacts: ReadonlyMap<number, TFact>,
): Map<number, TFact> {
  const out = new Map<number, TFact>();
  const evidence = cell.evidence ?? '';
  if (!evidence) return out;
  for (const [pr, fact] of viewPrFacts.entries()) {
    if (evidence.includes(`#${pr}`)) out.set(pr, fact);
  }
  return out;
}

/**
 * Pure pre-check before calling expensive freshFacts(cell):
 * if the cell is yellow and already has an active, matching door block using current cell + view facts,
 * short-circuit at the door with 0 freshFacts calls. Otherwise proceed cleanly.
 */
export function checkDoorBeforeFresh<TCell extends DoorCellSnapshot, TFact>(
  input: DoorBeforeFreshInput<TCell, TFact>,
): DoorBeforeFreshResult<TFact> {
  const { cell, viewPrFacts, held, build, nowMs, doorHoldMs } = input;
  if (cell.status !== 'yellow') {
    return { skippedFresh: false, held, preFp: null };
  }
  const facts = viewFactsForCell(cell, viewPrFacts);
  const preFp = doorFingerprint({ ...cell, facts: facts.entries(), build });
  if (doorHolds(held, preFp, nowMs, doorHoldMs)) {
    return { skippedFresh: true, held, doorFp: preFp, facts };
  }
  return { skippedFresh: false, held, preFp };
}

/**
 * Resolve facts & door state for signing: checks the door BEFORE invoking fetchFresh.
 * For non-door cells or expired/changed inputs, invokes fetchFresh identically to existing behavior.
 */
export function resolveFactsWithDoorPrecheck<TCell extends DoorCellSnapshot, TFact>(
  input: DoorBeforeFreshInput<TCell, TFact>,
  fetchFresh: (cell: TCell) => ReadonlyMap<number, TFact>,
): {
  readonly facts: ReadonlyMap<number, TFact>;
  readonly doorFp: string | null;
  readonly doorHeld: DoorBlock | null;
  readonly freshCalled: boolean;
} {
  const pre = checkDoorBeforeFresh(input);
  if (pre.skippedFresh) {
    return {
      facts: pre.facts,
      doorFp: pre.doorFp,
      doorHeld: pre.held,
      freshCalled: false,
    };
  }
  const { cell, held, build, nowMs, doorHoldMs } = input;
  const facts = cell.status === 'yellow' ? fetchFresh(cell) : new Map<number, TFact>();
  const doorFp =
    cell.status === 'yellow'
      ? doorFingerprint({ ...cell, facts: facts.entries(), build })
      : null;
  const doorHeld = doorFp && doorHolds(held, doorFp, nowMs, doorHoldMs) ? held : null;
  return {
    facts,
    doorFp,
    doorHeld,
    freshCalled: cell.status === 'yellow',
  };
}
