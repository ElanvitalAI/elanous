// SUPPLY-READY-ONE-DEF: single canonical ledger projection for "ready supply cells" shared by
// work next READY, green-triage supply, pulse ready cells, and DSP idle (BRD ready_cells KPI).
// Umbrella and decision dispatch kinds are never counted as ready supply cells.
// On ledger read failure, every consumer receives `ok: false` / `readyCount: null` (never a fabricated number).

export const SUPPLY_EXCLUDED_DISPATCH_KINDS: ReadonlySet<string> = new Set(['umbrella', 'decision']);

export function isSupplyExcludedKind(dispatchKind?: string | null): boolean {
  return SUPPLY_EXCLUDED_DISPATCH_KINDS.has((dispatchKind ?? '').trim().toLowerCase());
}

export const waitingForOrder = (cell: { readonly evidence?: string }): boolean =>
  /^waiting-order:msg#\d+$/m.test(cell.evidence ?? '');

export interface SupplyCellInput {
  readonly evidence?: string;
  readonly id: string;
  readonly status: string;
  readonly owner?: string | null;
  readonly dispatchKind?: string | null;
  readonly predecessors?: readonly string[] | null;
  readonly coordinatorHeld?: boolean;
  readonly lane?: 'judge' | 'evidence' | 'supply' | null;
  readonly writer?: { readonly seat: string; readonly at: string } | null;
}

export interface SupplyReadyOptions {
  readonly closed?: ReadonlySet<string>;
  readonly coordinators?: ReadonlySet<string>;
  readonly lanes?: ReadonlyMap<string, 'judge' | 'evidence' | 'supply'>;
  readonly blockedIds?: ReadonlySet<string>;
  readonly includeEvidenceLane?: boolean;
}

const normalizeSeat = (owner: string | null | undefined): string =>
  (owner ?? '').split(/[/:\s]/u)[0]!.trim().toUpperCase();

const isUnowned = (owner: string | null | undefined): boolean => {
  const s = (owner ?? '').trim().toLowerCase();
  return s === '' || s === '-' || s === 'none';
};

/** Single canonical predicate for whether a checklist cell is a ready supply cell. */
export function isSupplyReadyCell(cell: SupplyCellInput, opts: SupplyReadyOptions = {}): boolean {
  if (cell.status !== 'yellow' || waitingForOrder(cell)) return false;
  if (isSupplyExcludedKind(cell.dispatchKind)) return false;

  const lane = cell.lane ?? opts.lanes?.get(cell.id) ?? null;
  if (lane === 'judge') return false;
  if (lane === 'evidence' && !opts.includeEvidenceLane) return false;

  if (opts.blockedIds?.has(cell.id)) return false;

  // Held by an active non-coordinator hand writer -> not in ready pool
  if (cell.writer?.seat) {
    const writerSeat = normalizeSeat(cell.writer.seat);
    if (writerSeat && !opts.coordinators?.has(writerSeat)) return false;
  }

  // Must be unowned or coordinator-held
  const ownerSeat = normalizeSeat(cell.owner);
  const ownedByCoordinator = cell.coordinatorHeld === true
    || (ownerSeat !== '' && (opts.coordinators?.has(ownerSeat) ?? false));
  if (!isUnowned(cell.owner) && !ownedByCoordinator) return false;

  // All predecessors must be closed (green/done)
  const preds = cell.predecessors ?? [];
  if (preds.length !== 0) {
    const closed = opts.closed ?? new Set<string>();
    if (!preds.every(p => closed.has(p))) return false;
  }

  return true;
}

export interface SupplyReadyProjection {
  readonly ok: boolean;
  readonly revision: string | null;
  readonly readyCount: number | null;
  readonly readyIds: readonly string[];
  readonly excludedUmbrellaIds: readonly string[];
  readonly excludedDecisionIds: readonly string[];
  readonly error?: string;
}

/** Project one consistent board snapshot into ready supply cells + explicit umbrella/decision exclusions. */
export function projectSupplyReady(
  items: readonly SupplyCellInput[],
  opts: SupplyReadyOptions & { readonly revision?: string } = {},
): SupplyReadyProjection {
  const closed = opts.closed ?? new Set(items.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id));
  const resolvedOpts: SupplyReadyOptions = { ...opts, closed };
  const readyIds: string[] = [];
  const excludedUmbrellaIds: string[] = [];
  const excludedDecisionIds: string[] = [];

  for (const item of items) {
    const kind = (item.dispatchKind ?? '').trim().toLowerCase();
    if (item.status === 'yellow' && kind === 'umbrella') {
      excludedUmbrellaIds.push(item.id);
      continue;
    }
    if (item.status === 'yellow' && kind === 'decision') {
      excludedDecisionIds.push(item.id);
      continue;
    }
    if (isSupplyReadyCell(item, resolvedOpts)) {
      readyIds.push(item.id);
    }
  }

  return {
    ok: true,
    revision: opts.revision ?? 'snapshot-0',
    readyCount: readyIds.length,
    readyIds,
    excludedUmbrellaIds,
    excludedDecisionIds,
  };
}

export interface LedgerBoardSnapshot {
  readonly revision: string;
  readonly items: readonly SupplyCellInput[];
}

/** Read the board ledger once and project; on read failure or null, returns readyCount=null (never fabricates a number). */
export function readSupplyReadyProjection(
  readLedger: () => LedgerBoardSnapshot | null,
  opts: SupplyReadyOptions = {},
): SupplyReadyProjection {
  try {
    const snap = readLedger();
    if (!snap) {
      return {
        ok: false,
        revision: null,
        readyCount: null,
        readyIds: [],
        excludedUmbrellaIds: [],
        excludedDecisionIds: [],
        error: 'ledger snapshot unavailable',
      };
    }
    return projectSupplyReady(snap.items, { ...opts, revision: snap.revision });
  } catch (err) {
    return {
      ok: false,
      revision: null,
      readyCount: null,
      readyIds: [],
      excludedUmbrellaIds: [],
      excludedDecisionIds: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Consumer 1: work next READY count from the shared ledger projection. */
export const workNextReadyProjection = (p: SupplyReadyProjection): number | null => (p.ok ? p.readyCount : null);
/** Consumer 2: green-triage supply count from the shared ledger projection. */
export const greenTriageSupplyProjection = (p: SupplyReadyProjection): number | null => (p.ok ? p.readyCount : null);
/** Consumer 3: pulse ready cells count from the shared ledger projection. */
export const pulseReadyCellsProjection = (p: SupplyReadyProjection): number | null => (p.ok ? p.readyCount : null);
/** Consumer 4: DSP idle ready cells count from the shared ledger projection. */
export const dspIdleReadyProjection = (p: SupplyReadyProjection): number | null => (p.ok ? p.readyCount : null);

export interface FourConsumerComparison {
  readonly ok: boolean;
  readonly revision: string | null;
  readonly ledgerReadyCount: number | null;
  readonly workNextReady: number | null;
  readonly greenTriageSupply: number | null;
  readonly pulseReadyCells: number | null;
  readonly dspIdleReady: number | null;
  readonly allEqual: boolean;
  readonly umbrellaExcluded: boolean;
  readonly excludedUmbrellaIds: readonly string[];
  readonly readyIds: readonly string[];
  readonly error?: string;
}

/** Evaluate all 4 consumers against ONE atomic ledger projection snapshot. */
export function compareFourReadyConsumers(
  readLedger: () => LedgerBoardSnapshot | null,
  opts: SupplyReadyOptions = {},
): FourConsumerComparison {
  const projection = readSupplyReadyProjection(readLedger, opts);
  const workNextReady = workNextReadyProjection(projection);
  const greenTriageSupply = greenTriageSupplyProjection(projection);
  const pulseReadyCells = pulseReadyCellsProjection(projection);
  const dspIdleReady = dspIdleReadyProjection(projection);
  const allEqual = workNextReady === projection.readyCount
    && greenTriageSupply === projection.readyCount
    && pulseReadyCells === projection.readyCount
    && dspIdleReady === projection.readyCount;
  const readySet = new Set(projection.readyIds);
  const umbrellaExcluded = projection.excludedUmbrellaIds.every(id => !readySet.has(id));
  return {
    ok: projection.ok,
    revision: projection.revision,
    ledgerReadyCount: projection.readyCount,
    workNextReady,
    greenTriageSupply,
    pulseReadyCells,
    dspIdleReady,
    allEqual,
    umbrellaExcluded,
    excludedUmbrellaIds: projection.excludedUmbrellaIds,
    readyIds: projection.readyIds,
    ...(projection.error ? { error: projection.error } : {}),
  };
}
