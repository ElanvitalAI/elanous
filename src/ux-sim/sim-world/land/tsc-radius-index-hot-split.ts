import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { acquireSlot, releaseSlot } from '../../../kit/tsc-radius/index.js';
import * as slotLedger from '../../../kit/tsc-radius/slot-ledger.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-INDEX-7BB4D4';
const INDEX = 'src/kit/tsc-radius/index.ts';
const SLOT_LEDGER = 'src/kit/tsc-radius/slot-ledger.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Extracting the TSC host slot ledger reduces seven-day overlap on the original file',
  async run(ctx) {
    const rows: HotSplitRow[] = [];
    let edges: OverlapEdge[] = [];
    let landed = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => [...rows],
      append: row => { rows.push(row); },
      addCell: () => {},
      cellDone: cell => landed && cell === CELL,
      log: (event, data) => ctx.recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const policy = loadOverlapPolicy().hotFileSplit;
    const tick = (day: number) => hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1 + day)));
    const pairs: OverlapEdge[] = Array.from({ length: 11 }, (_, i) => ({
      a: `feature:${i}:a`, b: `feature:${i}:b`, kind: 'file', level: 'medium',
      weight: 1.18, files: [INDEX], symbols: [], concepts: [], conflict: null,
      clash: false, next: 'record-only', basis: 'Synthetic TSC radius edits',
    }));
    const days = [pairs.slice(0, 4), pairs.slice(4, 8), pairs.slice(8)];
    days.forEach((group, day) => { edges = group; tick(day); });
    const registration = rows.find(row => row.kind === 'registered');
    if (registration?.cell !== CELL || registration.weight !== 12.98 || registration.days !== 3 || registration.pairs.length !== 11) {
      return { ok: false, reason: 'Expected the original cell baseline', diff: JSON.stringify(registration ?? null) };
    }

    edges = [];
    landed = acquireSlot === slotLedger.acquireSlot && releaseSlot === slotLedger.releaseSlot;
    if (!landed) return { ok: false, diff: 'The public slot API must delegate to the extracted ledger' };
    tick(3);

    // Replay every pair. Slot edits move together, and the policy edit still touches index.ts.
    days.forEach((group, day) => {
      edges = group.map(edge => ({ ...edge, files: [edge === pairs[0] ? INDEX : SLOT_LEDGER] }));
      tick(4 + day);
    });
    edges = [];
    if (tick(9).some(receipt => receipt.event === 'measured')) {
      return { ok: false, diff: 'Measurement arrived before the seven-day window closed' };
    }
    const measured = tick(10).find(receipt => receipt.event === 'measured');
    if (measured?.cell !== CELL || measured.file !== INDEX || measured.before !== 12.98 || measured.after !== 1.18 || !measured.decreased) {
      return { ok: false, reason: 'Expected a seven-day overlap reduction from 12.98 to 1.18', diff: JSON.stringify(measured ?? null) };
    }
    return { ok: true };
  },
}];
