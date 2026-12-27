// The sweep after a merge writes the number of the pull request on its cell; nothing can measure a cell without it. The judge's facts cost
// more than the whole time of a sweep, so a judge asked after the first link left every later merge without its number, sweep after sweep.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runCellSweepProcess } from '../../../land-graph/cell-link-worker.js';
import { readSweepRows, sweepMainCellLinks, type MergedPr } from '../../../land-graph/main-cell-link.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELLS = ['FIRST-CELL', 'SECOND-CELL', 'THIRD-CELL', 'FOURTH-CELL'];
const items = CELLS.map((id): ChecklistItem => ({ id, title: id, status: 'yellow', owner: 'TC', evidence: '', updatedAt: '2026-12-25T00:00:00Z', updatedBy: 'OP' }) as ChecklistItem);
const merged = CELLS.map((id, i): MergedPr => ({ number: 45001 + i, head: `${i}`.repeat(40), base: 'main', draft: false, state: 'MERGED', title: `fix: ${id}`, author: 'x', files: [`src/f${i}.ts`], body: '', mergedAt: `2026-12-25T01:0${i}:00Z` }));

const run: SimWorldScenario['run'] = async ctx => {
  const root = join(ctx.universeRoot, 'linked-first'), attached = join(ctx.universeRoot, 'attached.txt'), worker = join(ctx.universeRoot, 'sweep-worker.ts');
  // The real sweep process under its real deadline; only the judge is fake: it never answers.
  writeFileSync(worker, `import { appendFileSync } from 'node:fs';
import { sweepMainCellLinks } from ${JSON.stringify(resolve(import.meta.dir, '../../../land-graph/main-cell-link.ts'))};
const report = await sweepMainCellLinks({ now: () => new Date('2026-12-25T02:00:00Z'), stateRoot: ${JSON.stringify(root)}, lookbackMin: 180,
  checklist: () => ({ version: '9.9.9', items: ${JSON.stringify(items)} }), listMerged: () => ${JSON.stringify(merged)},
  attach: (v, cell, pr) => appendFileSync(${JSON.stringify(attached)}, cell + ' #' + pr + '\\n'), doneWhen() { for (;;) {} }, post() {} });
process.send(report, () => process.disconnect());
`);
  const stopped = await runCellSweepProcess([worker], 8_000);
  const lines = existsSync(attached) ? readFileSync(attached, 'utf8').trim().split('\n') : [];
  if (JSON.stringify(lines) !== JSON.stringify(['FIRST-CELL #45001', 'SECOND-CELL #45002', 'THIRD-CELL #45003', 'FOURTH-CELL #45004'])) return simWorldFailure(`every merge is linked although the judge never answers: observed ${JSON.stringify(lines)} · ${stopped.error}`);
  if (JSON.stringify(readSweepRows(root).map(r => r.pr)) !== '[45001,45002,45003,45004]') return simWorldFailure(`one durable row for each merge: observed ${JSON.stringify(readSweepRows(root).map(r => r.pr))}`);
  // The next sweep links nothing twice. A judge that answers is still heard: the owner reads what is missing, once for each new link.
  const again: string[] = [], posts: string[] = [];
  const five: MergedPr = { ...merged[0]!, number: 45005, title: 'fix: FIFTH-CELL', files: ['src/five.ts'], mergedAt: '2026-12-25T01:09:00Z' };
  await sweepMainCellLinks({ now: () => new Date('2026-12-25T02:05:00Z'), stateRoot: root, listMerged: () => [...merged, five],
    checklist: () => ({ version: '9.9.9', items: [...items, { ...items[0]!, id: 'FIFTH-CELL', title: 'FIFTH-CELL' }] }),
    attach: (_v, cell, pr) => { again.push(`${cell} #${pr}`); }, doneWhen: () => ({ kind: 'missing', missing: ['the scene receipt'] }), post: (to, body) => { posts.push(`${to} ${body}`); } });
  if (JSON.stringify(again) !== '["FIFTH-CELL #45005"]') return simWorldFailure(`only the new merge is linked: observed ${JSON.stringify(again)}`);
  if (posts.length !== 1 || !posts[0]!.startsWith('TC ') || !posts[0]!.includes('#45005 merged → FIFTH-CELL') || !posts[0]!.includes('the scene receipt')) return simWorldFailure(`the owner reads what is missing once: observed ${JSON.stringify(posts)}`);
  return { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LANDED-CELLS-LINKED-FIRST', title: 'Every merge reaches its cell although the judge takes longer than the sweep', run },
];
