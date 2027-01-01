// HOT-FILE-MAKES-NO-CELL (lead 12-31 «HOT-FILE: REMOVE»): a file that many features change at once, three days in a row. The train's own overlap round on a
// real board and a real ledger file writes the file down once, with its weight and its pairs, and makes no cell. A cell made before still ends a split.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { appendHotSplitRow, hotSplitCellId, readHotSplitRows } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge, type OverlapMap } from '../../../kit/feature-overlap/index.js';
import { hotSplit } from '../../../kit/feature-overlap/train-overlap.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.9', HOT = 'src/hot.ts', OLD = 'src/old.ts', DAY = 86_400_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-MAKES-NO-CELL',
  title: 'A file that many features change is written down in the overlap ledger, and no cell is made of it',
  async run({ universeRoot, recorder }) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(universeRoot, 'flag');
    try {
      const start = Date.now() - 4 * DAY, at = new Date(start).toISOString(), dir = join(universeRoot, 'release', V), oldCell = hotSplitCellId(OLD);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'checklist.json'), JSON.stringify({ schema: 'release-checklist/1', version: V, items: [{ id: oldCell, title: 'Split the old file', status: 'green', updatedAt: at, updatedBy: 'OP' }], history: [] }));
      setBoard({ to: V, by: 'OP', cause: 'sim' });
      appendHotSplitRow(universeRoot, { kind: 'registered', at, file: OLD, cell: oldCell, owner: 'TC', weight: 3, days: 3, pairs: ['a × b', 'c × d'] });
      const edge = (n: number): OverlapEdge => ({ a: `pr:${n}`, b: `pr:${n + 1}`, kind: 'file', level: 'medium', weight: 1, files: [HOT], symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'sim' });
      for (const day of [0, 1, 2, 3]) {
        const map: OverlapMap = { at: '', nodes: [], edges: [edge(day * 10 + 1), edge(day * 10 + 3)], suspects: [], ended: [] };
        hotSplit(universeRoot, loadOverlapPolicy(), map, V, start + day * DAY + 1000);
      }
      const rows = readHotSplitRows(universeRoot);
      const seen = {
        cells: listChecklist(V).items.map(i => i.id),
        hot: rows.flatMap(r => (r.kind === 'registered' && r.file === HOT ? [{ weight: r.weight, days: r.days, pairs: r.pairs.length }] : [])),
        oldSplit: rows.some(r => r.kind === 'split' && r.cell === oldCell),
      };
      recorder.event('hot-file-makes-no-cell', seen);
      const want = { cells: [oldCell], hot: [{ weight: 6, days: 3, pairs: 6 }], oldSplit: true };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a cell was made, or the hot file is not told once', diff: JSON.stringify({ want, seen }) };
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
