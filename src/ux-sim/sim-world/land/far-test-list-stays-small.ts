import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteWideCheck, wideCheckDue } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const sha = (n: number): string => n.toString(16).padStart(40, '0');
const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `src/some/folder/of/tests/number-${i}.test.ts`);

/** A change to a hub file reaches 11,000 tests, and the check before the landing has time for a few. The list of what is left is read by every later check. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAR-TEST-LIST-STAYS-SMALL', title: 'The list of tests left for after the landing stays small, keeps every row and says how many tests were left',
  run: async ({ universeRoot, recorder }) => {
    const root = join(universeRoot, 'state'), dir = join(root, 'gate-desk'), file = join(dir, 'wide-check-due.jsonl');
    mkdirSync(dir, { recursive: true });
    // three rows as they lie there today, one of them already answered by the check of main
    writeFileSync(file, [1, 2, 3].map(pr => JSON.stringify({ pr, head: sha(pr), main: sha(9), tests: 34, of: 11_034, at: '2026-12-28T00:00:00.000Z', late: names(11_000), ...(pr === 2 ? { status: 'confirmed', checkedMain: sha(8) } : {}) })).join('\n') + '\n');
    const before = statSync(file).size, note = (pr: number, left: number): void => noteWideCheck(liveDeskStore(root), root, { params: { pr: String(pr), head: sha(pr), main: sha(9) } } as never,
      { selection: { tests: 34, of: 34 + left, cut: true, late: names(left) } }, Date.parse('2026-12-29T00:00:00Z'));
    note(3, 11_000); // the same head again: no second row
    note(4, 11_000); note(5, 2);
    const rows = wideCheckDue(root), size = statSync(file).size;
    const r = { rows: rows.map(x => [x.pr, x.of - x.tests, x.late?.[0] === names(1)[0], x.status ?? null]), few: rows.find(x => x.pr === 5)?.late?.length, lines: readFileSync(file, 'utf8').trim().split('\n').length, small: size < before / 20 };
    recorder.event('far-tests', { ...r, before, size });
    return { ok: JSON.stringify(r) === JSON.stringify({ rows: [[1, 11_000, true, null], [2, 11_000, true, 'confirmed'], [3, 11_000, true, null], [4, 11_000, true, null], [5, 2, true, null]], few: 2, lines: 5, small: true }), diff: JSON.stringify({ ...r, before, size }) };
  },
}];
