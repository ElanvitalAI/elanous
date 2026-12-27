import { expect, test } from 'bun:test';
import { applyEdits, changedLines, diffWithout, fixupFault, readEdits, shownForFixup, shownPart } from './fixup-edits.js';

const TEST = "import { expect, test } from 'bun:test';\nimport { twice } from './use';\n\ntest('it doubles', () => {\n  expect(twice()).toBe(8);\n});\n";

test('a follow-up edit of a source file is a few lines', () => {
  expect(fixupFault('src/use.ts', 'a\nb\n', 'a\nc\n', 2)).toBeNull();
  expect(fixupFault('src/use.ts', 'a\nb\nc\n', 'x\ny\nz\n', 2)).toMatch(/3 changed lines are more/u);
  expect(changedLines('a\nb\nb\n', 'b\nc\n')).toEqual({ gone: ['a', 'b'], came: ['c'] });
});

test('in a test only an import or an await may change', () => {
  expect(fixupFault('src/use.test.ts', TEST, TEST.replace("'./use'", "'./use-it'"), 9)).toBeNull();
  expect(fixupFault('src/use.test.ts', TEST, TEST.replace('() => {', 'async () => {').replace('expect(twice())', 'expect(await twice())'), 9)).toBeNull();
  expect(fixupFault('src/use.test.ts', TEST, TEST.replace('toBe(8)', 'toBe(NaN)'), 9)).toMatch(/may not change what a test expects/u);
  expect(fixupFault('src/use.test.ts', TEST, TEST.replace("test('it doubles'", "test.skip('it doubles'"), 9)).toMatch(/may not change what a test expects/u);
  expect(fixupFault('src/use.test.ts', TEST, TEST.replace('  expect(twice()).toBe(8);\n', ''), 9)).toMatch(/may not change what a test expects/u);
  expect(fixupFault('src/use.test.ts', TEST, TEST.replace('  expect(', '  return;\n  expect('), 9)).toMatch(/may add no line to a test but an import/u);
  const WAITS = TEST.replace('() => {', 'async () => {').replace('expect(twice()).toBe(8)', 'await expect(twice()).rejects.toThrow()');
  expect(fixupFault('src/use.test.ts', WAITS, WAITS.replace('  await expect', '  expect'), 9)).toMatch(/may not change what a test expects/u);
  expect(fixupFault('src/use.test.ts', WAITS, WAITS.replace('async () => {', '() => {'), 9)).toMatch(/may not change what a test expects/u);
  expect(fixupFault('src/ux-sim/worlds/expect/supervisors/x.json', '{"expect":"green"}\n', '{"expect":"red"}\n', 9)).toMatch(/never edited/u);
});

test('an edit is put in only where its text stands once', () => {
  expect(readEdits('here: {"edits":[{"path":"a.ts","find":"b","replace":"c"}]}')).toEqual([{ path: 'a.ts', find: 'b', replace: 'c' }]);
  expect(readEdits('{"edits":[{"path":"a.ts"}]}')).toBeNull();
  expect(readEdits('no edit')).toBeNull();
  expect(applyEdits({ 'a.ts': 'a b c' }, [{ path: 'a.ts', find: 'b', replace: 'x' }])).toEqual({ ok: true, files: { 'a.ts': 'a x c' } });
  expect(applyEdits({ 'a.ts': 'b b' }, [{ path: 'a.ts', find: 'b', replace: 'x' }])).toMatchObject({ ok: false, why: expect.stringMatching(/more than once/u) });
  expect(applyEdits({ 'a.ts': 'a' }, [{ path: 'b.ts', find: 'a', replace: 'x' }])).toMatchObject({ ok: false, why: expect.stringMatching(/outside the shown files/u) });
  expect(applyEdits({ 'a.ts': 'a' }, [])).toMatchObject({ ok: false });
});

test('the source a red test imports is shown before the test', () => {
  const files: Record<string, string> = { 'src/use.ts': 'x', 'src/use.test.ts': TEST, 'story.txt': 's', 'src/other.ts': 'o' };
  const read = (p: string) => files[p] ?? null;
  expect(shownForFixup(Object.keys(files), '(fail) it doubles', ['story.txt'], read, 3)).toEqual(['src/use.ts', 'src/use.test.ts', 'story.txt']);
  expect(shownForFixup(Object.keys(files), 'src/other.ts(1,1): error TS1', [], read, 3)).toEqual(['src/other.ts', 'src/use.ts', 'src/use.test.ts']);
});

test('a long file is shown where the red text points', () => {
  const long = Array.from({ length: 4000 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n'); // not-policy: a file longer than one part
  const part = shownPart('src/long.ts', long, 'src/long.ts(2000,5): error TS1');
  expect(part).toContain('const line2000 = 2000;');
  expect(part).not.toContain('const line1 = 1;');
  expect(part.length).toBeLessThan(10_000);
  expect(shownPart('src/long.ts', long, '(fail) a test')).toContain('the file goes on: 4000 lines');
  expect(shownPart('src/a.ts', 'short', 'x')).toBe('short');
  expect(shownPart('src/long.ts', long, '(fail) a test', [3000])).toContain('const line3000 = 3000;'); // not-policy: a line the branch changed
});

test('a part of a diff whose file cannot be read from its first line is left out', () => {
  const part = (head: string, line: string) => `diff --git ${head}\n@@ -1 +1 @@\n-old\n+${line}\n`;
  const diff = part('a/src/a.ts b/src/a.ts', 'plain') + part('"a/src/va ult/secrets.ts" "b/src/va ult/secrets.ts"', 'quoted') + part('a/src/b.ts b/src/b.ts', 'dropped');
  expect(diffWithout(diff, f => f === 'src/b.ts')).toBe(part('a/src/a.ts b/src/a.ts', 'plain'));
});
