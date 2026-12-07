import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-TSC-DTS-OVERLAY-7C434C';
const OVERLAY = 'scripts/land/tsc-dts-overlay.ts';
const CACHE = 'scripts/land/tsc-dts-cache.ts';
const DAY = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');

// Synthetic overlap map input: each pair contributes 0.83 when both features touch a shared path.
function pair(a: string, b: string, left: string, right: string): OverlapEdge[] {
  if (left !== right) return [];
  return [{
    a, b, kind: 'file', level: 'medium', weight: 0.83, files: [left],
    symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'synthetic feature touches',
  }];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'The declaration cache split lowers the overlay’s seven-day overlap weight',
  async run({ recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let green = false;
    let edges: OverlapEdge[] = [];
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => [...rows],
      append: row => { rows.push(row); },
      addCell: cell => { recorder.event('board.registered', { cell: cell.id }); },
      cellDone: cell => green && cell === CELL,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number, touches: OverlapEdge[] = []) => {
      edges = touches;
      return hotSplitTick(io, policy, new Date(START + day * DAY));
    };

    const cacheAndOverlay = pair('cache', 'overlay', OVERLAY, OVERLAY);
    const overlayPair = pair('overlay', 'pwa', OVERLAY, OVERLAY);
    tick(0, cacheAndOverlay);
    tick(1, cacheAndOverlay);
    const registration = tick(2, overlayPair).find(receipt => receipt.event === 'registered');
    if (registration?.cell !== CELL || registration.weight !== 2.49 || registration.days !== 3 || registration.pairs?.length !== 2) {
      return { ok: false, diff: 'Expected this cell to register at weight 2.49 across three days and two pairs.' };
    }

    green = true;
    const split = tick(3).find(receipt => receipt.event === 'split');
    if (split?.cell !== CELL || split.before !== 2.49) {
      return { ok: false, diff: 'Expected a split event with baseline 2.49 when the cell turns green.' };
    }

    const separated = pair('cache', 'overlay', CACHE, OVERLAY);
    tick(4, separated);
    tick(5, separated);
    const early = tick(9, overlayPair);
    if (early.some(receipt => receipt.event === 'measured')) {
      return { ok: false, diff: 'The measurement arrived before seven days elapsed.' };
    }
    const measured = tick(10).find(receipt => receipt.event === 'measured');
    if (measured?.cell !== CELL || measured.before !== 2.49 || measured.after !== 0.83 || measured.decreased !== true) {
      return { ok: false, diff: 'Expected the measured receipt to show a decrease from 2.49 to 0.83.' };
    }
    return { ok: true };
  },
}];
