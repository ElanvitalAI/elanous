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
  /** The judging rules version (RULES_VERSION) — not the butler's install commit (JUDGE-DOOR-BLOCK-REPEAT). */
  readonly rules: string | null;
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
  const { cell, viewPrFacts, held, rules, nowMs, doorHoldMs } = input;
  if (cell.status !== 'yellow') {
    return { skippedFresh: false, held, preFp: null };
  }
  const facts = viewFactsForCell(cell, viewPrFacts);
  // JUDGE-DOOR-BLOCK-REPEAT: a fact carried from an earlier pass cannot prove the inputs still stand — read fresh, then compare.
  if ([...facts.values()].some(f => !!f && typeof f === 'object' && (f as { carried?: unknown }).carried === true)) {
    return { skippedFresh: false, held, preFp: null };
  }
  const preFp = doorFingerprint({ ...cell, facts: facts.entries(), rules });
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
  const { cell, held, rules, nowMs, doorHoldMs } = input;
  const facts = cell.status === 'yellow' ? fetchFresh(cell) : new Map<number, TFact>();
  const doorFp =
    cell.status === 'yellow'
      ? doorFingerprint({ ...cell, facts: facts.entries(), rules })
      : null;
  const doorHeld = doorFp && doorHolds(held, doorFp, nowMs, doorHoldMs) ? held : null;
  return {
    facts,
    doorFp,
    doorHeld,
    freshCalled: cell.status === 'yellow',
  };
}
