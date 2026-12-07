import { join } from 'node:path';
import {
  HOT_SPLIT_LOG, appendHotSplitRow, hotSplitTick, readHotSplitRows,
  type HotSplitCell, type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-SELF-REVIEW-CLI-6B9813';
const CLI = 'src/agent-substrate/self-review-cli.ts';
const CONTEXT = 'src/agent-substrate/self-review-context.ts';
const DAY_MS = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');
const at = (day: number) => new Date(START + day * DAY_MS);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A split produces a lower seven-day overlap weight for the self-review CLI',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'self-review-cli-hot-split');
    const policy = loadOverlapPolicy().hotFileSplit;
    const cells: HotSplitCell[] = [];
    let green = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges: [] }),
      readRows: () => readHotSplitRows(root),
      append: (row) => appendHotSplitRow(root, row),
      addCell: (cell) => { cells.push(cell); },
      cellDone: (id) => green && id === CELL,
      log: (event, data) =>
        ctx.recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };

    // Three synthetic daily overlap observations from independent feature pairs.
    io.append({ kind: 'heat', at: at(0).toISOString(), file: CLI, weight: 1.43, pairs: ['review context × landing'] });
    io.append({ kind: 'heat', at: at(1).toISOString(), file: CLI, weight: 1.38, pairs: ['review context × delta review'] });
    io.append({ kind: 'heat', at: at(2).toISOString(), file: CLI, weight: 1.38, pairs: ['landing × delta review'] });
    const [registration] = hotSplitTick(io, policy, at(2));
    if (cells[0]?.id !== CELL || registration?.weight !== 4.19 || registration.days !== 3 || registration.pairs?.length !== 3) {
      return { ok: false, diff: 'Expected the named cell to register at 4.19 across three days and three feature pairs' };
    }

    green = true;
    const splitDay = 3;
    hotSplitTick(io, policy, at(splitDay));
    io.append({ kind: 'heat', at: at(4).toISOString(), file: CONTEXT, weight: 1.38, pairs: ['review context × context budget'] });
    io.append({ kind: 'heat', at: at(5).toISOString(), file: CLI, weight: 0.49, pairs: ['landing × delta review'] });

    const early = hotSplitTick(io, policy, at(splitDay + 6));
    const receipts = hotSplitTick(io, policy, at(splitDay + 7));
    const measured = receipts.find(receipt => receipt.event === 'measured');
    const replay = hotSplitTick(io, policy, at(splitDay + 8));
    const ok = !early.some(receipt => receipt.event === 'measured')
      && measured?.ok === true && measured.file === CLI && measured.cell === CELL
      && measured.before === 4.19 && measured.after === 0.49 && measured.decreased === true
      && !replay.some(receipt => receipt.event === 'measured');
    return ok ? { ok: true } : { ok: false, diff: 'Expected one measurement of 4.19 → 0.49 after seven days' };
  },
}];
