import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const { scenarios: [{ id }], fixture } = parse(readFileSync(
  new URL('../../worlds/packs/self-implement/orchestrator-hot-split.yaml', import.meta.url), 'utf8',
)) as {
  scenarios: [{ id: string }];
  fixture: {
    orchestrator: string;
    concerns: { symbol: string; file: string }[];
    snapshots: { pairs: number; weight: number }[];
    before: number;
    after: number;
    seeds: number[];
  };
};

export const orchestratorHotSplitSeeds = fixture.seeds;

function ownerOf(symbol: string, paths: readonly string[]): string {
  const declaration = new RegExp(`^export (?:async )?function ${symbol}\\(`, 'm');
  const owners = paths.filter(path => {
    const absolute = resolve(ROOT, path);
    return existsSync(absolute) && declaration.test(readFileSync(absolute, 'utf8'));
  });
  if (owners.length !== 1) throw new Error(`Expected one definition of ${symbol}, got ${owners.join(', ')}`);
  return owners[0]!;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Measure seven-day orchestrator overlap after separating feature ownership',
  async run({ universeRoot, recorder, random }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    const paths = [...new Set(fixture.concerns.map(concern => concern.file))];
    const owners = fixture.concerns.map(concern => ownerOf(concern.symbol, paths));
    const [routing, ...features] = owners;
    let edges: OverlapEdge[] = [];
    let green = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: cell => green && cell === id,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const date = new Date('2000-01-01T00:00:00Z');
    const tick = () => {
      const receipts = hotSplitTick(io, policy, date);
      date.setUTCDate(date.getUTCDate() + 1);
      return receipts;
    };
    const sample = (split: boolean) => {
      for (const [day, snapshot] of fixture.snapshots.entries()) {
        edges = Array.from({ length: snapshot.pairs }, (_, pair): OverlapEdge => ({
          a: `synthetic:${day}:${pair}:a`,
          b: `synthetic:${day}:${pair}:b`,
          kind: 'file', level: 'medium', weight: snapshot.weight / snapshot.pairs,
          // One routing-only pair per day is the unaffected control.
          files: [split ? (pair === 0 ? routing! : features[Math.floor(random() * features.length)]!) : fixture.orchestrator],
          symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only',
          basis: 'Synthetic concurrent edits attributed to source definitions',
        }));
        tick();
      }
      edges = [];
    };

    sample(false);
    const registered = io.readRows().find(row => row.kind === 'registered' && row.cell === id);
    green = true;
    const split = tick().find(row => row.event === 'split' && row.cell === id);
    sample(true);
    date.setUTCDate(date.getUTCDate() - fixture.snapshots.length + policy.windowDays - 2);
    const early = tick().some(row => row.event === 'measured');
    const measured = tick().find(row => row.event === 'measured' && row.cell === id);
    tick();
    const count = io.readRows().filter(row => row.kind === 'measured' && row.cell === id).length;
    const pass = registered?.kind === 'registered' && registered.weight === fixture.before
      && registered.pairs.length === fixture.snapshots.reduce((sum, snapshot) => sum + snapshot.pairs, 0)
      && split?.before === fixture.before && measured?.ok === true && measured.decreased === true
      && measured.before === fixture.before && measured.after === fixture.after && !early && count === 1
      && owners.every((owner, index) => owner === fixture.concerns[index]!.file);
    recorder.event('done-when', { cell: id, synthetic: true, pass, owners, early, count, measured });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ owners, early, count, measured }) };
  },
}];
