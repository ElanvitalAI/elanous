import {
  appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { CLI_ROOT_GRADES } from '../../../maturity/cli-root-grades.js';
import { FEATURE_MATURITY } from '../../../maturity/feature-maturity.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-FEATURE-MATURITY-54023C';
const HOT_FILE = 'src/maturity/feature-maturity.ts';
const CLI_FILE = 'src/maturity/cli-root-grades.ts';
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1);

function edgesFor(day: number, split: boolean): OverlapEdge[] {
  // Model 32 CLI pairs and one retained PWA pair across three sampled days.
  return Array.from({ length: 11 }, (_, offset) => {
    const pair = day * 11 + offset;
    const isPwa = pair === 32;
    return {
      a: `feature:${pair}:a`, b: `feature:${pair}:b`, kind: 'file', level: 'medium',
      weight: isPwa ? 0.94 : 0.93, files: [split && !isPwa ? CLI_FILE : HOT_FILE],
      concepts: [], symbols: [], conflict: null, clash: false, next: 'record-only',
      basis: 'Synthetic maturity catalog edits',
    };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Feature maturity split reduces seven-day overlap and records the measurement',
  async run(ctx) {
    if (FEATURE_MATURITY.cliRoot !== CLI_ROOT_GRADES) {
      return {
        ok: false, reason: 'The compatibility registry must use the extracted CLI catalog',
        diff: 'FEATURE_MATURITY.cliRoot and CLI_ROOT_GRADES are different objects',
      };
    }

    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let green = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(ctx.universeRoot),
      append: row => appendHotSplitRow(ctx.universeRoot, row),
      addCell: cell => ctx.recorder.event('cell-registered', { id: cell.id }),
      cellDone: cell => cell === CELL && green,
      log: (event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY_MS));

    for (let day = 0; day < 3; day++) {
      edges = edgesFor(day, false);
      tick(day);
    }
    const registration = io.readRows().find(row => row.kind === 'registered' && row.cell === CELL);
    if (registration?.kind !== 'registered' || registration.weight !== 30.7 ||
        registration.days !== 3 || registration.pairs.length !== 33) {
      return { ok: false, reason: 'The synthetic edits must reproduce the board baseline', diff: JSON.stringify({ registration: registration ?? null }) };
    }

    edges = [];
    green = true;
    const split = tick(3).find(receipt => receipt.event === 'split' && receipt.cell === CELL);
    for (let day = 0; day < 3; day++) {
      edges = edgesFor(day, true);
      tick(day + 4);
    }
    edges = [];
    const premature = tick(9).some(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    if (split?.before !== 30.7 || premature || measured?.file !== HOT_FILE || !measured.ok ||
        measured.before !== 30.7 || measured.after !== 0.94 || !measured.decreased) {
      return { ok: false, reason: 'Expected a seven-day decrease receipt', diff: JSON.stringify({ split, premature, measured }) };
    }
    return { ok: true };
  },
}];
