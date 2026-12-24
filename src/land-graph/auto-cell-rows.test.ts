import { expect, test } from 'bun:test';
import { ownAutoRows } from './auto-cell-rows.js';
import type { MergedPr } from './main-cell-link.js';
import type { ChecklistItem } from '../release-loop/checklist.js';

const pr = { number: 7, title: 'Public pregate rejects missing imports' } as MergedPr;
const proof = { kind: 'sim', ref: 'land/PUBLIC-IMPORTS', status: 'new' } as const;
const rows = { contract: 'goal-contract@1', sim: { device: 'land', status: 'exists' }, core: [{ id: 'C1', claim: 'Public pregate rejects missing imports', security4: 'none', proof }], edges: [{ id: 'E1', case: 'Public pregate rejects a missing file', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Public pregate scans imports', proof }] };
test('rows reject empty, broken, template and copied answers', () => {
  expect(ownAutoRows(null, pr, 'NEW-CELL', [])).toBeNull();
  expect(ownAutoRows('{broken', pr, 'NEW-CELL', [])).toBeNull();
  expect(ownAutoRows({ ...rows, edges: [{ ...rows.edges[0], case: 'The change is taken out again: public pregate' }] }, pr, 'NEW-CELL', [])).toBeNull();
  expect(ownAutoRows(rows, pr, 'NEW-CELL', [{ id: 'OLD-CELL', contract: rows } as unknown as ChecklistItem])).toBeNull();
  expect(ownAutoRows({ ...rows, core: [{ ...rows.core[0], security4: 'unknown' }] }, pr, 'NEW-CELL', [])).toBeNull();
  expect(ownAutoRows(rows, pr, 'NEW-CELL', [])).not.toBeNull();
});
