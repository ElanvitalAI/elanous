// Synthetic feature pairs reproduce the cell's starting heat and exercise the production receipt judge.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { TSC_RADIUS_POLICY_PATH } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-TSC-RADIUS-F290FE';
const FILE = 'graphs/policies/tsc-radius.yaml';
const DAY = 86_400_000;
const SECTIONS = ['radius', 'slots', 'compiler', 'dts', 'slots', 'compiler'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'TSC radius policy split reduces seven-day overlap on the original file',
  async run(ctx) {
    const manifest = parse(readFileSync(TSC_RADIUS_POLICY_PATH, 'utf8')) as Record<string, unknown>;
    const rows: HotSplitRow[] = [];
    let edges: OverlapEdge[] = [];
    let landed = false;
    let registered: string | undefined;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => [...rows],
      append: row => { rows.push(row); },
      addCell: cell => { registered = cell.id; },
      cellDone: cell => landed && cell === CELL,
      log: (event, data) => ctx.recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const policy = loadOverlapPolicy().hotFileSplit;
    const tick = (day: number) => hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1) + day * DAY));
    const pairs: OverlapEdge[] = Array.from({ length: 16 }, (_, i) => ({
      a: `feature:${i}:a`, b: `feature:${i}:b`, kind: 'file', level: 'medium',
      weight: i === 15 ? 1.19 : 0.8, files: [FILE], symbols: [], concepts: [],
      conflict: null, clash: false, next: 'record-only', basis: 'Synthetic policy edits',
    }));
    const days = [pairs.slice(0, 5), pairs.slice(5, 10), pairs.slice(10)];
    days.forEach((group, day) => { edges = group; tick(day); });
    const registration = rows.find(row => row.kind === 'registered');
    if (registered !== CELL || registration?.weight !== 13.19 || registration.days !== 3 || registration.pairs.length !== 16) {
      return { ok: false, reason: 'Starting overlap differs from the cell', diff: JSON.stringify(registration) };
    }

    edges = [];
    landed = true;
    tick(3);
    // Replay the same pair weights. Section owners now edit their own files.
    const paths = SECTIONS.map(key => typeof manifest[key] === 'string' ? `graphs/policies/${manifest[key]}` : FILE);
    days.forEach((group, day) => {
      edges = group.map((edge, i) => ({ ...edge, files: [paths[i]!] }));
      tick(4 + day);
    });
    edges = [];
    if (tick(9).some(receipt => receipt.event === 'measured')) {
      return { ok: false, reason: 'Overlap was measured before the window closed', diff: JSON.stringify(rows) };
    }
    const measured = tick(10).find(receipt => receipt.event === 'measured');
    if (measured?.cell !== CELL || measured.file !== FILE || measured.before !== 13.19 || measured.after !== 2.4 || !measured.decreased) {
      return { ok: false, reason: 'Expected a seven-day measurement of 13.19 to 2.40', diff: JSON.stringify(measured ?? null) };
    }
    return { ok: true };
  },
}];
