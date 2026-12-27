// ONE-JUDGE-ACROSS-MAIN — «does this proof, review, check or receipt still stand after main or the head moved» has one judge, src/kit/receipt-carry.
// On 12-26 eight places measured the overlap with main by themselves. A new place that does so, or that compares a proof's file hashes by itself,
// is red here. The lists below only shrink: a place that moved to the judge is taken out of its list in the same change.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dir, '../..');
const files = ['src', 'scripts'].flatMap(dir => [...new Bun.Glob(`${dir}/**/*.{ts,tsx,mts,mjs}`).scanSync({ cwd: repo })])
  .filter(f => !/\.test\.tsx?$|^src\/ux-sim\/|\/node_modules\/|^scripts\/ratchets\/one-judge-across-main/.test(f)).sort();
const using = (word: RegExp, home: RegExp) => files.filter(f => !home.test(f) && word.test(readFileSync(join(repo, f), 'utf8')));

test('only the judge reads how a head overlaps main', () => {
  expect(files.length).toBeGreaterThan(3000);   // a walk that stopped early would find nothing and look green
  // judge-butler/live.ts: a scene receipt of an older head (the green-proof work moves it to proof.ts)
  expect(using(/\bmainOverlap\b/, /^src\/kit\/(land-overlap|receipt-carry)\//)).toEqual(['src/judge-butler/live.ts']);
});

test('land-overlap is imported by the judge and by the places that compare two pull requests, by nobody else', () => {
  expect(using(/land-overlap\/index\.js/, /^src\/kit\/(land-overlap|receipt-carry)\//)).toEqual([
    'src/judge-butler/live.ts',                 // see above
    'src/kit/smart-merge/v2.ts',                // two pull requests of one batch
    'src/land-graph/no-spin/verdict-carry.ts',  // left: a verdict carried by its own reading of the shared files
    'src/land-graph/train/live.ts',             // left: GREEN-KEEPS reads the files of main that import both
    'src/land-graph/train/queue.ts',            // two cars of the train
    'src/self-implement/merge-train.ts',        // two candidates of a merge train
  ]);
});

test('no new place compares the file hashes of a proof by itself', () => {
  // left for the green-proof work: these ask src/kit/receipt-carry/proof.ts instead, and the list ends empty
  expect(using(/\bcurrentHashes\(/, /^src\/kit\/undo-records\/store\.ts$/)).toEqual([
    'src/kit/cell-proof/index.ts', 'src/kit/grid/green-chunk.ts', 'src/kit/requirement-judge/undo-row-review.ts',
    'src/kit/undo-records/measure.ts', 'src/kit/undo-records/remeasure.ts',
  ]);
});
