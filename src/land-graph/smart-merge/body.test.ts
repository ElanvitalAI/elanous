import { expect, test } from 'bun:test';
import { droppedMainLines } from './body.js';

const base = ['// header', 'const a = 1;', 'const need = old;', ''].join('\n');
const ours = ['// header', 'const a = 1;', 'const need = pr;', ''].join('\n');
const theirs = ['// header', '// main note', 'const a = 1;', 'const need = main;', 'const extra = main;', ''].join('\n');

test('a resolution that keeps both sides drops nothing of main', () => {
  const out = ['// header', '// main note', 'const a = 1;', 'const need = pr;', 'const need2 = main;', 'const need = main;', 'const extra = main;', ''].join('\n');
  expect(droppedMainLines(base, ours, theirs, out)).toEqual([]);
});

test('main lines missing from the resolution are reported (live #42378 shape: header comment and body lines dropped)', () => {
  const out = ['// header', 'const a = 1;', 'const need = pr;', ''].join('\n');
  expect(droppedMainLines(base, ours, theirs, out).sort()).toEqual(['// main note', 'const extra = main;', 'const need = main;'].sort());
});

test('a line the PR itself removed from base may be gone', () => {
  const b2 = ['x();', 'y();', ''].join('\n'); const o2 = ['y();', ''].join('\n'); const t2 = ['x();', 'y();', 'z();', ''].join('\n');
  expect(droppedMainLines(b2, o2, t2, ['y();', 'z();', ''].join('\n'))).toEqual([]);
});
