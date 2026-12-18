import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { loadHostTagSchema, selectFrom } from '../../../kit/resource-facts/host-tags.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-HOST-REGISTRY-C0E1CF';
const DIR = 'graphs/policies';
const ROOT = 'host-registry.yaml';

// Replay identical concurrent edits, changing only which physical file owns each section.
const edits = [
  [['writers', 'health'], ['topics', 'axes'], ['capacity_knobs', 'health']],
  [['topics', 'capacity_knobs'], ['reconcile', 'axes']],
  [['topics', 'topics'], ['capacity_knobs', 'capacity_knobs']],
] as const;

function overlaps(day: number, owners: Record<string, string>): OverlapEdge[] {
  return edits[day]!.flatMap(([a, b], i): OverlapEdge[] => owners[a] !== owners[b] ? [] : [{
    a: `${day}-${i}-a`, b: `${day}-${i}-b`, files: [`${DIR}/${owners[a]}`],
    kind: 'file', level: 'strong', weight: day === 0 && i === 1 ? 0.7 : 1,
    symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: `${a} and ${b} policy edits`,
  }]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day host registry overlap after separating capacity and topic policies',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, DIR);
    mkdirSync(dir, { recursive: true });
    const owners: Record<string, string> = {};
    for (const file of [ROOT, 'host-registry-capacity.yaml', 'host-registry-topics.yaml']) {
      copyFileSync(join(import.meta.dir, '../../../../', DIR, file), join(dir, file));
      for (const key of Object.keys(parse(readFileSync(join(dir, file), 'utf8')))) owners[key] = file;
    }
    const schema = loadHostTagSchema(join(dir, ROOT));
    const hosts = ['ready', 'down'].map(registryHealth => ({
      host: registryHealth, registryHealth, state: 'active', tags: ['role:hand'],
    }));
    const selected = selectFrom(hosts, schema.topics['codex-mirror']!.select, schema);
    if (selected.length !== 1 || selected[0]?.host !== 'ready' || schema.capacityKnobs?.load_line?.max !== 1.5 ||
        schema.healthToRoute.down !== 'unhealthy') return { ok: false, diff: 'Registry selection, capacity or health changed' };

    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let done = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: id => done && id === CELL,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number, changes: OverlapEdge[] = []) => {
      edges = changes;
      return hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1 + day)));
    };
    const before = Object.fromEntries(edits.flat(2).map(key => [key, ROOT]));
    for (let i = 0; i < 3; i++) tick(i, overlaps(i, before));
    const registration = io.readRows().find(r => r.kind === 'registered' && r.cell === CELL);
    done = true;
    const split = tick(3).find(r => r.event === 'split' && r.cell === CELL);
    for (let i = 0; i < 3; i++) tick(i + 4, overlaps(i, owners));
    tick(9);
    const early = io.readRows().some(r => r.kind === 'measured');
    const receipt = tick(10).find(r => r.event === 'measured' && r.cell === CELL);
    tick(11);
    const count = io.readRows().filter(r => r.kind === 'measured' && r.cell === CELL).length;
    const ok = registration?.kind === 'registered' && registration.days === 3 && registration.pairs.length === 7 &&
      split?.before === 6.7 && !early && count === 1 && receipt?.ok === true &&
      receipt.file === 'graphs/policies/host-registry.yaml' && receipt.before === 6.7 && receipt.after === 2 && receipt.decreased === true;
    recorder.event('done-when', { synthetic: true, receipt, early, count, ok });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ registration, split, early, receipt, count }) };
  },
}];
