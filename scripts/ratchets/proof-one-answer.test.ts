// PROOF-ONE-ANSWER — a seal, a scene's green run and the judge ask `src/kit/receipt-carry/proof.ts` whether a proof still holds. A second place that
// compares hashes or file texts by itself said «no» to 535 of 645 seals on 2026-12-24. The places that still do are named with their number: it only falls.
import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const HOLDERS = ['src/kit/undo-records', 'src/kit/requirement-judge', 'src/judge-butler', 'src/kit/grid'];
/** Two texts or hashes of a scene or of its product files compared in place. */
const COMPARES = /hashesEqual\(|sameFiles\(|\b(?:scene|product)(?:Files|Hash|Text)\b[\w.?!\[\]]*\s*(?:===|!==)|(?:===|!==)\s*[\w.]*\b(?:scene|product)(?:Files|Hash|Text)\b|sourceAt[^\n;]*(?:===|!==)\s*current/;
const LEFT: Record<string, number> = {
  'src/kit/grid/green-measure.ts': 1,
  'src/kit/requirement-judge/sim-evidence-assessment.ts': 1,
  'src/kit/undo-records/assessment.ts': 2,
};

export function comparisons(text: string): number {
  return text.split('\n').filter(l => !/^\s*(?:\/\/|\*|\/\*)/.test(l) && COMPARES.test(l)).length;
}

test('whether a proof still holds is asked at one door', () => {
  const found: Record<string, number> = {};
  for (const dir of HOLDERS) for (const f of new Glob('**/*.ts').scanSync(join(ROOT, dir))) {
    if (/\.(?:test|spec)\.ts$/.test(f)) continue;
    const n = comparisons(readFileSync(join(ROOT, dir, f), 'utf8'));
    if (n) found[`${dir}/${f}`] = n;
  }
  const more = Object.entries(found).filter(([f, n]) => n > (LEFT[f] ?? 0)).map(([f, n]) => `${f}: ${n} (allowed ${LEFT[f] ?? 0}). Ask proofStands of src/kit/receipt-carry/proof.ts instead`);
  expect(more).toEqual([]);
  expect(Object.entries(LEFT).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: ${found[f] ?? 0} of ${n} are left, lower the number here`)).toEqual([]);
});

test('a new comparison is seen, a comment and a call of the door are not', () => {
  expect(comparisons('if (r.sceneFiles !== now.sceneFiles) fail();')).toBe(1);
  expect(comparisons('if (!hashesEqual(a, b)) fail();')).toBe(1);
  expect(comparisons('rows.filter(r => r.scene === row.scene && eligible(Object.keys(r.productFiles)))')).toBe(0);
  expect(comparisons('// sceneFiles === the old rule\nconst a = proofStands(ask);')).toBe(0);
});
