import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const cell = 'HOT-FILE-SPLIT-BROWSER-PANE-A7FF45';
const pane = 'apps/desktop/src/browser-pane.ts';
const menu = 'apps/desktop/src/browser-pane-menu.ts';
const day = 86_400_000;
const splitAt = Date.parse('2026-12-07T12:00:00Z');

// Synthetic feature pairs reproduce the board baseline. In the replay after the split,
// menu pairs touch their own module and the other pairs still overlap in BrowserPane.
function featurePairs(dayIndex: number, split: boolean): OverlapEdge[] {
  const count = dayIndex === 2 ? 4 : 5;
  return Array.from({ length: count }, (_, i): OverlapEdge => ({
    a: `feature-${dayIndex}-${i}`,
    b: i % 2 === 0 ? 'native-menu' : 'pane-host',
    kind: 'file',
    level: 'medium',
    weight: dayIndex === 2 ? 0.635 : 0.65,
    files: [split && i % 2 === 0 ? menu : pane],
    symbols: [],
    concepts: [],
    conflict: null,
    clash: false,
    next: 'record-only',
    basis: 'Synthetic file overlap',
  }));
}

export const simWorldScenarios = [{
  id: cell,
  title: 'Browser pane split lowers seven-day file overlap in a synthetic replay',
  async run({ recorder }: { recorder: Pick<SimWorldScenarioContext['recorder'], 'event'> }) {
    const rows: HotSplitRow[] = [];
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let done = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => [...rows],
      append: (row) => { rows.push(row); },
      addCell: (item) => recorder.event('overlap.cell-registered', { cell: item.id }),
      cellDone: (id) => done && id === cell,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG, { ...data, synthetic: true, event }),
    };
    const tick = (offset: number) => hotSplitTick(io, policy, new Date(splitAt + offset * day));

    for (let i = 0; i < 3; i++) {
      edges = featurePairs(i, false);
      tick(i - 3);
    }
    const registered = rows.find((row) => row.kind === 'registered' && row.cell === cell);
    if (registered?.kind !== 'registered' || registered.weight !== 9.04 || registered.days !== 3 || registered.pairs.length !== 14) {
      return { ok: false, diff: `Expected 9.04 overlap, three days and 14 pairs for ${cell}; got ${JSON.stringify(registered)}` };
    }

    edges = [];
    done = true;
    const split = tick(0).find((receipt) => receipt.event === 'split' && receipt.cell === cell);
    if (!split?.ok || split.before !== 9.04) {
      return { ok: false, diff: `Expected a split receipt with 9.04 baseline; got ${JSON.stringify(split)}` };
    }
    for (let i = 0; i < 3; i++) {
      edges = featurePairs(i, true);
      tick(i + 1);
    }
    edges = [];
    if (tick(6).some((receipt) => receipt.event === 'measured')) {
      return { ok: false, diff: 'A measurement was emitted before the seven-day window closed' };
    }

    const measured = tick(7).find((receipt) => receipt.event === 'measured' && receipt.cell === cell);
    if (!measured?.ok || measured.before !== 9.04 || measured.after !== 3.87 || !measured.decreased) {
      return { ok: false, diff: `Expected measured overlap 9.04 → 3.87; got ${JSON.stringify(measured)}` };
    }
    return { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
