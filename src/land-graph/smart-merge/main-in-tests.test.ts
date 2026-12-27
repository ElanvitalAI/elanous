import { expect, test } from 'bun:test';
import { failedNames } from './tests-here.js';
import { declaredNames, goneLines, isTestOrScene } from './main-in-tests.js';

test('only tests and scenes', () => {
  expect(['src/a.test.ts', 'test/b.ts', 'src/ux-sim/sim-world/x/y.ts'].map(isTestOrScene)).toEqual([true, true, true]);
  expect(['src/a.ts', 'src/ux-sim/worlds/packs/a.yaml', 'src/ux-sim/run.ts'].map(isTestOrScene)).toEqual([false, false, false]);
});

test('names of tests and scenes are read', () => {
  expect(declaredNames("test('a', f); it.skip(\"b\", f); describe(`c`, f); test.each([1])('d %s', f);\nconst s = { id: 'MY-SCENE' };")).toEqual(['a', 'b', 'c', 'd %s', 'MY-SCENE']);
});

test('a line inside a check is a check; a line of preparation is not', () => {
  const own = ['const w = world(12);', "import { x } from './x.js';", 'test("a", () => {', '  expect(w).toMatchObject({', '    placed: 10,', '  });', '  const n = 3;', '});'].join('\n');
  expect(goneLines('', own, 'test("a", () => {')).toEqual([
    { line: 'const w = world(12);', check: false }, { line: "import { x } from './x.js';", check: false },
    { line: 'expect(w).toMatchObject({', check: true }, { line: 'placed: 10,', check: true }, { line: 'const n = 3;', check: false }]);
});

test('the names of what failed, without their times', () => {
  expect(failedNames('(pass) a [1.00ms]\n(fail) world > b [12.30ms]\n(fail) world > b [12.30ms]\n(fail) c\n 1 pass')).toEqual(['world > b', 'c']);
});
