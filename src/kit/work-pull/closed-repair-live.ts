// LAND-REPAIR-CLOSED-PR-CLAIMABLE — the `work next` wiring for obsolete repair cells, kept in the kit (PLUGIN-FIRST-RATCHET:
// no new exported logic on the supervisor paths · src/steward/space/work-next-cli.ts calls it).
import { setItem } from '../../release-loop/checklist.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import type { WorkNextDeps } from '../../steward/space/work-next.js';
import { closedPrReader, type ClosedPrReader } from './closed-pr.js';

// LAND-REPAIR-CLOSED-PR-CLAIMABLE — one reader per pull (keyed by the pull's context): every board the pull walks shares its
// read budget, and the next pull starts fresh (its own open snapshot · its own memo).
const closedPrReaders = new WeakMap<object, ClosedPrReader>();

/** LAND-REPAIR-CLOSED-PR-CLAIMABLE — the `work next` deps for obsolete repair cells, as the CLI wires them (exported for the
 *  wired scenes): one reader per `pullKey` · `openPrs` = that pull's open snapshot (throws = unreadable → nothing closed) ·
 *  a closed cell is settled only on a live CLOSED read of this pull. A pull stays inside the tool's 30 s: ≤ 4 reads · ≤ 6 s in
 *  all · ≤ 3 s each; a CLOSED answer is trusted from the cache for 15 min. */
export function closedRepairDeps(input: {
  readonly pullKey: object; readonly version: string; readonly seat: string; readonly now: number; readonly cachePath: string;
  readonly openPrs: () => readonly { readonly number: number; readonly title: string; readonly branch: string }[];
  readonly stateOf: (pr: number, timeoutMs: number) => string | null;
  readonly clock?: () => number; readonly budget?: number;
}): Required<Pick<WorkNextDeps, 'prClosed' | 'successorPrOf' | 'closeObsoleteRepair'>> {
  let open: ReadonlySet<number> | null | undefined;
  const openSet = (): ReadonlySet<number> | null => {
    if (open !== undefined) return open;
    try { open = new Set(input.openPrs().map((pr) => pr.number)); } catch { open = null; }
    return open;
  };
  let reader = closedPrReaders.get(input.pullKey);
  if (!reader) {
    reader = closedPrReader({
      cachePath: input.cachePath,
      isOpen: (pr) => openSet()?.has(pr) === true,
      openKnown: () => openSet() !== null,
      stateOf: input.stateOf,
      budget: input.budget ?? 4, totalMs: 6_000, perReadMs: 3_000, closedTtlMs: 15 * 60_000, now: input.clock ?? (() => Date.now()),
    });
    closedPrReaders.set(input.pullKey, reader);
  }
  const prClosed = reader;
  return {
    prClosed,
    successorPrOf: (cell, pr) => { try { return input.openPrs().find((o) => o.number !== pr && prNamesCell(o, cell.id))?.number; } catch { return undefined; } },
    closeObsoleteRepair: (cell, pr, state) => {
      // A CLOSED PR can be reopened: the write happens only on a live CLOSED read in this pull (never the cache).
      if (state === 'closed' && !prClosed.confirm(pr)) return false;
      const line = `[work next · LAND-REPAIR-CLOSED-PR-CLAIMABLE ${new Date(input.now).toISOString()}] PR #${pr} ${state.toUpperCase()} · no open PR names ${cell.id} → obsolete-${state} (done)`;
      setItem(input.version, cell.id, { status: 'done', evidence: cell.evidence ? `${line}\n${cell.evidence}` : line, reason: `PR #${pr} ${state}` }, input.seat);
      return true;
    },
  };
}
