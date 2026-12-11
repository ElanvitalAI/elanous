import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { loadLlmPack } from '../../../kit/resource-facts/llm-pack.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-USES-881408';
const DIR = 'graphs/policies/llm';
const USES = `${DIR}/uses.yaml`;
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

function overlap(day: number, reviewFile: string): OverlapEdge[] {
  const pairs = [
    { files: [USES], weight: 0.5 }, // Two implementation changes still share uses.yaml.
    { files: reviewFile === USES ? [USES] : [], weight: 0.5 }, // One review change and one implementation change.
    { files: [reviewFile], weight: day === 2 ? 0.69 : 0.5 }, // Two review changes share their own policy.
  ];
  return pairs.flatMap(({ files, weight }, i): OverlapEdge[] => files.length ? [{
    a: `pr:${100 + day * 6 + i * 2}`, b: `pr:${101 + day * 6 + i * 2}`,
    kind: 'file', level: 'medium', files, weight, symbols: [], concepts: [],
    conflict: null, clash: false, next: 'record-only', basis: 'Synthetic concurrent policy changes',
  }] : []);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day LLM policy overlap after extracting review policy',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, DIR);
    cpSync(join(import.meta.dir, '../../../../', DIR), dir, { recursive: true });
    const onDisk = parse(readFileSync(join(dir, 'uses.yaml'), 'utf8'));
    const reviewFile = onDisk.uses.review.policy_file;
    const pack = loadLlmPack(dir);
    if (reviewFile !== 'review.yaml' || pack.errors.length) {
      return { ok: false, diff: `Expected a working split policy: ${JSON.stringify(pack.errors)}` };
    }

    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let done = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: cell => done && cell === CELL,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));

    for (let day = 0; day < 3; day++) {
      edges = overlap(day, USES);
      tick(day);
    }
    const registered = io.readRows().find(row => row.kind === 'registered' && row.cell === CELL);
    edges = [];
    done = true;
    const split = tick(3).find(row => row.event === 'split' && row.cell === CELL);
    for (let day = 0; day < 3; day++) {
      edges = overlap(day, `${DIR}/${reviewFile}`);
      tick(day + 4);
    }
    edges = [];
    const early = tick(9).some(row => row.event === 'measured');
    const receipt = tick(10).find(row => row.event === 'measured' && row.cell === CELL);
    tick(11);
    const count = io.readRows().filter(row => row.kind === 'measured' && row.cell === CELL).length;
    const pass = registered?.kind === 'registered' && registered.days === 3 && registered.pairs.length === 9 &&
      registered.weight === 4.69 && split?.before === 4.69 && !early && count === 1 &&
      receipt?.ok === true && receipt.file === USES && receipt.before === 4.69 &&
      receipt.after === 1.5 && receipt.decreased === true;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, early, count, receipt });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ registered, split, early, count, receipt }) };
  },
}];
