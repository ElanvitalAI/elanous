// LAND-REPAIR-CLOSED-PR-CLAIMABLE — the `work next` wiring for obsolete repair cells, kept in the kit (PLUGIN-FIRST-RATCHET:
// no new exported logic on the supervisor paths · src/steward/space/work-next-cli.ts calls it).
import { setItem } from '../../release-loop/checklist.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import type { WorkNextDeps } from '../../steward/space/work-next.js';
import { closedPrReader, type ClosedPrReader } from './closed-pr.js';

// LAND-REPAIR-CLOSED-PR-CLAIMABLE — one reader per pull (keyed by the pull's context): every board the pull walks shares its
// read budget, and the next pull starts fresh (its own open snapshot · its own memo).
const closedPrReaders = new WeakMap<object, {
  prClosed: ClosedPrReader;
  successorPrOf: NonNullable<WorkNextDeps['successorPrOf']>;
  /** `<version>:<cell>` settled under this context — a context shared by many seats keeps its old board view. */
  settled: Set<string>;
}>();

/** LAND-REPAIR-CLOSED-PR-CLAIMABLE — the `work next` deps for obsolete repair cells, as the CLI wires them (exported for the
 *  wired scenes): one reader per `pullKey` · `openPrs` = that pull's open snapshot (throws = unreadable → nothing closed) ·
 *  a closed cell is settled only on a live CLOSED read of this pull. A pull stays inside the tool's 30 s: ≤ 6 reads (check + confirm for three cold repairs) · ≤ 6 s in
 *  all · ≤ 3 s each; a CLOSED answer is trusted from the cache for 15 min. */
export function closedRepairDeps(input: {
  readonly pullKey: object; readonly version: string; readonly seat: string; readonly now: number; readonly cachePath: string;
  readonly openPrs: () => readonly { readonly number: number; readonly title: string; readonly branch: string }[];
  readonly stateOf: (pr: number, timeoutMs: number) => string | null;
  readonly clock?: () => number; readonly budget?: number;
}): Required<Pick<WorkNextDeps, 'successorPrOf' | 'closedConfirmed' | 'closeObsoleteRepair'>> & { readonly prClosed: ClosedPrReader } {
  let reader = closedPrReaders.get(input.pullKey);
  if (!reader) {
    let snapshot: { prs: ReturnType<typeof input.openPrs>; numbers: Set<number> } | null | undefined;
    const open = () => {
      if (snapshot !== undefined) return snapshot;
      try {
        const prs = input.openPrs();
        snapshot = { prs, numbers: new Set(prs.map((pr) => pr.number)) };
      } catch { snapshot = null; }
      return snapshot;
    };
    const prClosed = closedPrReader({
      cachePath: input.cachePath,
      isOpen: (pr) => open()?.numbers.has(pr) === true,
      openKnown: () => open() !== null,
      stateOf: input.stateOf,
      budget: input.budget ?? 6, totalMs: 6_000, perReadMs: 3_000, closedTtlMs: 15 * 60_000, now: input.clock ?? (() => Date.now()),
    });
    reader = {
      prClosed,
      successorPrOf: (cell, pr) => open()?.prs.find((o) => o.number !== pr && prNamesCell(o, cell.id))?.number,
      settled: new Set(),
    };
    closedPrReaders.set(input.pullKey, reader);
  }
  const { prClosed, successorPrOf, settled } = reader;
  return {
    prClosed, successorPrOf, closedConfirmed: prClosed.confirm,
    closeObsoleteRepair: (cell, pr, state) => {
      const key = `${input.version}:${cell.id}`;
      if (settled.has(key)) return true;
      // A CLOSED PR can be reopened: the write happens only on a live CLOSED read in this pull (never the cache).
      if (state === 'closed' && !prClosed.confirm(pr)) return false;
      const successorNote = state === 'closed' ? ` · no open PR names ${cell.id}` : '';
      const line = `[work next · LAND-REPAIR-CLOSED-PR-CLAIMABLE ${new Date(input.now).toISOString()}] PR #${pr} ${state.toUpperCase()}${successorNote} → obsolete-${state} (done)`;
      setItem(input.version, cell.id, { status: 'done', evidence: cell.evidence ? `${line}\n${cell.evidence}` : line, reason: `PR #${pr} ${state}` }, input.seat);
      settled.add(key);
      return true;
    },
  };
}
