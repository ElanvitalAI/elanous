import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import * as ledger from '../../../resource-ledger/resource-ledger.js';
import * as measurement from '../../../resource-ledger/resource-lease-measurement.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-RESOURCE-LEDGER-95A4A4';
const LEDGER = 'src/resource-ledger/resource-ledger.ts';
const MEASUREMENT = 'src/resource-ledger/resource-lease-measurement.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Resource lease measurement split reduces seven-day ledger overlap',
  async run(ctx) {
    if (ledger.reconcileResourceLeases !== measurement.reconcileResourceLeases ||
        ledger.resourceMatrix !== measurement.resourceMatrix) {
      return { ok: false, diff: 'The ledger must re-export the extracted measurement functions' };
    }
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let edges: OverlapEdge[] = [];
    let landed = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => [...rows],
      append: row => { rows.push(row); },
      addCell: () => {},
      cellDone: id => landed && id === CELL,
      log: (event, data) => ctx.recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1 + day)));

    // Synthetic feature pairs preserve the cell's baseline. Only measurement-only pairs move.
    const pairs: OverlapEdge[] = Array.from({ length: 25 }, (_, i) => ({
      a: `feature:${i}:a`, b: `feature:${i}:b`, kind: 'file', level: 'medium',
      weight: i === 24 ? 0.78 : 0.8, files: [LEDGER], symbols: [], concepts: [],
      conflict: null, clash: false, next: 'record-only',
      basis: i < 8 ? 'Synthetic lease measurement edits' : 'Synthetic ledger edits',
    }));
    for (let day = 0; day < 3; day++) {
      edges = pairs.filter((_, i) => i % 3 === day);
      tick(day);
    }
    const registration = rows.find(row => row.kind === 'registered');
    if (registration?.cell !== CELL || registration.weight !== 19.98 ||
        registration.days !== 3 || registration.pairs.length !== 25) {
      return { ok: false, reason: 'Starting overlap differs from the board cell', diff: JSON.stringify(registration ?? null) };
    }

    landed = true;
    edges = [];
    tick(3);
    const replay = pairs.map((edge, i) => i < 8 ? { ...edge, files: [MEASUREMENT] } : edge);
    for (let day = 0; day < 3; day++) {
      edges = replay.filter((_, i) => i % 3 === day);
      tick(4 + day);
    }
    edges = [];
    if (tick(9).some(receipt => receipt.event === 'measured')) {
      return { ok: false, diff: 'Measurement arrived before the seven-day window closed' };
    }
    const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    if (measured?.before !== 19.98 || measured.after !== 13.58 || !measured.decreased) {
      return { ok: false, reason: 'Expected a synthetic measurement of 19.98 to 13.58', diff: JSON.stringify(measured ?? null) };
    }
    return { ok: true };
  },
}];
