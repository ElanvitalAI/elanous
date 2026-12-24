// Child process fixture: real sweep and checklist, synthetic merged-PR and brain boundaries.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadAutoCellPolicy } from '../../../land-graph/auto-cell.js';
import { sweepMainCellLinks, type MergedPr } from '../../../land-graph/main-cell-link.js';
import { liveSweepDeps } from '../../../land-steward/cell-link-live.js';
import { listChecklist } from '../../../release-loop/checklist.js';

const [root, mode] = process.argv.slice(2);
if (!root || !mode) throw new Error('missing fixture root or mode');
setElanousConfigDir(join(root, 'config'));
const live = liveSweepDeps(root);
const pr: MergedPr = { number: 72501, title: 'Public pregate rejects missing imports', body: '', head: 'a'.repeat(40), headRef: 'op/retry-case', author: 'OP', base: 'main', draft: false, state: 'MERGED', files: ['scripts/ci-public-export-import-gate.ts'], mergedAt: '2026-12-23T10:00:00Z' };
const report = await sweepMainCellLinks({
  stateRoot: root, now: () => new Date('2026-12-23T10:10:00Z'), lookbackMin: 60,
  ...(mode === 'timeout' ? { budgetMs: 1000 } : {}),
  listMerged: () => [pr], checklist: () => ({ version: '0.4.27', items: listChecklist('0.4.27').items }),
  register: live.register, attach: live.attach, saveRows: live.saveRows, post: () => {}, autoCellPolicy: loadAutoCellPolicy,
  generatorCaps: () => ({ perDay: 12, mergeSameShape: false }),
  async writeRows() { writeFileSync(join(root, `asked-${mode}`), 'asked'); return mode === 'hold' || mode === 'timeout' ? new Promise(() => {}) : null; },
});
writeFileSync(join(root, `result-${mode}`), JSON.stringify(report));
