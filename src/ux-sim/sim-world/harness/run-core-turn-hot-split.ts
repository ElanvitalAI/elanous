import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-RUN-CORE-TURN-DE3CE9';
const DRIVER = 'src/core-turn/run-core-turn.ts';
const COMPLETION = 'src/core-turn/research-turn-completion.ts';
const DAY = 86_400_000;
const SPLIT_AT = Date.parse('2026-12-07T00:00:00Z');

function overlap(pair: string, file: string, weight: number): OverlapEdge {
  return {
    a: `${pair}:a`, b: `${pair}:b`, files: [file], weight,
    kind: 'file', level: 'strong', symbols: [], concepts: [],
    conflict: null, clash: false, next: 'record-only', basis: 'Synthetic feature overlap',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Extracting research completion lowers seven-day core turn overlap',
  async run({ recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let registeredCell: string | undefined;
    let cellGreen = false;
    let edges: OverlapEdge[] = [];
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => rows.slice(),
      append: row => { rows.push(row); },
      addCell: candidate => { registeredCell = candidate.id; },
      cellDone: id => cellGreen && id === registeredCell,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (offset: number, input: OverlapEdge[] = []) => {
      edges = input;
      return hotSplitTick(io, policy, new Date(SPLIT_AT + offset * DAY));
    };

    // Each day combines one orchestration pair and one research completion pair.
    const samples = [
      [overlap('route', DRIVER, 1.2), overlap('staging', DRIVER, 2.1)],
      [overlap('delegation', DRIVER, 1.25), overlap('citations', DRIVER, 2.15)],
      [overlap('tool-dispatch', DRIVER, 1.3), overlap('final-text', DRIVER, 2.3)],
    ];
    const registration = samples.flatMap((sample, day) => tick(day - 3, sample))
      .find(receipt => receipt.event === 'registered');
    cellGreen = true;
    const split = tick(0).find(receipt => receipt.event === 'split');
    for (const [day, [orchestration, completion]] of samples.entries()) {
      tick(day + 1, [orchestration!, { ...completion!, files: [COMPLETION] }]);
    }

    const early = tick(6).some(receipt => receipt.event === 'measured');
    const measured = tick(7).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const repeated = tick(8).some(receipt => receipt.event === 'measured');
    if (registration?.cell === CELL && registration.weight === 10.3
      && registration.days === 3 && registration.pairs?.length === 6
      && split?.cell === CELL && split.before === 10.3
      && measured?.ok && measured.before === 10.3 && measured.after === 3.75
      && measured.decreased && !early && !repeated) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: 'Expected one core turn overlap decrease after seven days',
      diff: JSON.stringify({ registration, split, early, measured, repeated }),
    };
  },
}];
