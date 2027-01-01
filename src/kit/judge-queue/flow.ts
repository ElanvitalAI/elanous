import { runTick, type ButlerPorts, type ButlerView } from '../../judge-butler/body.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { undoStoreRoot } from '../undo-records/store.js';
import { readProofRecords } from '../cell-proof/index.js';
import { shardCount, shardPolicy } from './shards.js';

export type Wake = { kind: 'opened' | 'head' | 'ledger' | 'facts' | 'evidence'; pr?: number; cell?: string };
export type Request = { cell: string; demand: number; event: Wake };

/** One receipt is written per run, one for each scene of the contract. */
const LINES_MAX = 8; // not-policy: a guard against a row that somebody else keeps changing

const readByScene = (cell: string, ports: ButlerPorts): boolean => {
  try { return readProofRecords((ports.cellReviewContext?.undoRoot ?? undoStoreRoot)()).some(r => r.kind === 'reading' && r.cell === cell); } catch { return false; }
};
// Events are hints only. Join against authoritative inputs, including every referenced
// PR, after dequeue. No receipt payload can supply a verdict or a checklist writer.
export async function decideReady({ cell, demand }: Request, view: ButlerView, ports: ButlerPorts) {
  const row = view.cells.find(c => c.id === cell && c.status === 'yellow');
  if (!row) return;
  // The full round keeps only merged pull requests (live.ts · triage.merged). A mail number or a closed,
  // unmerged pull request is never known, so asking for this cell by name used to return no decision at all.
  const refs = evidencePrRefs(row.evidence ?? '').filter(pr => ports.merged?.has(pr) === true);
  const known = (pr: number) => { const f = view.prFacts.get(pr); return !!f?.merged && !!f.landedHead && !ports.pendingFacts?.(pr); };
  const receipt = (pr: number) => { const f = view.prFacts.get(pr); return f?.receipt?.head === f?.landedHead; };
  if (!refs.length || !refs.every(known)) return;
  // A cell that was read by scene needs no receipt of its pull request; runTick decides whether that reading holds.
  if (!refs.every(receipt) && !readByScene(cell, ports)) return;
  // Only the backfill owns the global desk acknowledgement cursor and reports.
  const desk = ports.desk && { ...ports.desk, collect: () => [] };
  // PROOF-IN-HAND-FIRST (12-28): a run that found the receipt of a finished scene wrote it on the cell and left the signature to «the next tick». A run for
  // one cell has no next tick: 44 cells in eight hours lost their turn that way. The changed row is judged at once, by a run of its own on fresh reads.
  let current = row, result = await runTick({ ...view, cells: [current] }, { ...ports, desk }, { signOnly: cell, eventDemand: demand });
  for (let i = 0; i < LINES_MAX; i++) {
    if ([result.signed, result.signRefused, result.notSigned].some(rows => rows.length)) break; // it was judged
    const now = ports.readCell(cell);
    if (now?.status !== 'yellow' || now.evidence === current.evidence) break;
    current = now;
    result = await runTick({ ...view, cells: [current] }, { ...ports, desk }, { signOnly: cell, eventDemand: demand });
  }
  return result;
}

// One dirty bit per cell even during assessment. Completion immediately pulls the
// next cell, without awaiting a slow sibling. runTick owns the cross-process fence.
export function decisionFlow(resolve: (event: Wake) => string[],
  pull: (request: Request, slot: number) => Promise<unknown>, error: (e: unknown) => void) {
  const dirty = new Map<string, Wake>();
  const active = new Map<number, string>();
  const idle = new Set<() => void>();
  let scheduled = false, peak = 0;
  function drain() {
    scheduled = false;
    const demand = active.size + dirty.size;
    if (!demand) { peak = 0; for (const done of idle) done(); idle.clear(); return; }
    // Keep the burst width until drained so a stalled low slot cannot block the tail.
    peak = Math.max(peak, demand);
    const policy = shardPolicy();
    const k = shardCount(peak, policy);
    const busy = new Set(active.values());
    for (let i = 0; i < k && dirty.size; i++) {
      if (active.has(i)) continue;
      const entry = [...dirty].find(([id]) => !busy.has(id));
      if (!entry) break;
      const [cell, event] = entry;
      dirty.delete(cell);
      active.set(i, cell);
      const slot = i;
      void Promise.resolve().then(() => pull({ cell, event, demand: peak }, slot)).catch(error).finally(() => {
        active.delete(slot);
        schedule();
      });
    }
  }
  function schedule() {
    if (!scheduled) queueMicrotask(drain);
    scheduled = true;
  }
  return {
    push(event: Wake) {
      for (const id of resolve(event)) dirty.set(id, event);
      schedule();
    },
    idle: () => new Promise<void>(done => { idle.add(done); schedule(); }),
  };
}
