import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-INDEX-F491F6';
const INDEX = 'src/nexus/index.ts';
const POLLERS = 'src/nexus/boot/telegram-pollers.ts';
const DAY = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Nexus index overlap drops after Telegram poller boot moves to its own module',
  async run(ctx) {
    const rows: HotSplitRow[] = [];
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let splitLanded = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => rows.slice(),
      append: row => { rows.push(row); },
      addCell: () => {},
      cellDone: id => id === CELL && splitLanded,
      log: (event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));
    const sample = (start: number, telegramFile: string) => {
      // Synthetic feature pairs for three independent boot concerns.
      const pairs = [
        ['telegram-poll-lock', 'telegram-test-transport', telegramFile],
        ['slack-connect', 'slack-shutdown', INDEX],
        ['worker-registry', 'worker-status', INDEX],
      ] as const;
      return pairs.flatMap(([a, b, file], day) => {
        edges = [{ a, b, kind: 'file', level: 'strong', weight: 3, files: [file],
          symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic feature overlap' }];
        return tick(start + day);
      });
    };
    const registered = sample(0, INDEX).find(r => r.event === 'registered');
    edges = [];
    splitLanded = true;
    const split = tick(3).find(r => r.event === 'split');
    sample(4, POLLERS);
    edges = [];
    const early = tick(9).some(r => r.event === 'measured');
    const measured = tick(10).find(r => r.event === 'measured');
    const repeat = tick(11).some(r => r.event === 'measured');

    const ok = policy.windowDays === 7 && registered?.cell === CELL && registered.weight === 9
      && registered.days === 3 && registered.pairs?.length === 3 && split?.cell === CELL && split.before === 9
      && measured?.cell === CELL && measured.file === INDEX && measured.before === 9 && measured.after === 6
      && measured.ok && measured.decreased && !early && !repeat;
    return ok ? { ok: true } : {
      ok: false,
      reason: 'Expected one measured decrease after a full seven-day window',
      diff: JSON.stringify({ registered, split, measured, early, repeat }),
    };
  },
}];
