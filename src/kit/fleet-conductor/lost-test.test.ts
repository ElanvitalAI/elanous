// TWIN-ON-MAIN-IS-NOT-A-LOST-TEST: the name that differs only in case, and the comparison with it. Expectations are literals.
import { expect, test } from 'bun:test';
import { askedStatements, lostTest, twinOf, twinPath } from './lost-test.js';

test('a twin differs only in upper and lower case, and is never the path itself', () => {
  expect(twinOf(['src/a/Scene.ts', 'src/a/other.ts'], 'src/a/scene.ts')).toBe('src/a/Scene.ts');
  expect(twinOf(['src/a/scene.ts'], 'src/a/scene.ts')).toBeNull();
  expect(twinOf(['src/b/SCENE.ts'], 'src/a/scene.ts')).toBeNull();
  expect(twinOf([], 'src/a/scene.ts')).toBeNull();
});

test('a gone test with a twin on main: not lost when the twin asks the same, lost with the line when it asks less', () => {
  const f = 'src/ux-sim/x/scene.ts', twin = 'src/ux-sim/x/SCENE.ts', asks = "expect(a).toBe(1);\nexpect(b).toEqual(['x']);";
  const world = (onMain: string | null, onHead: string | null): Record<string, Record<string, string>> => ({ from: { [f]: asks }, head: onHead === null ? {} : { [twin]: onHead }, base: {}, main: onMain === null ? {} : { [twin]: onMain } });
  const ask = (onMain: string | null, list = true, onHead: string | null = onMain) => { const w = world(onMain, onHead); return lostTest((rev, path) => w[rev]?.[path] ?? null, { from: 'from', head: 'head', main: 'main', base: 'base' }, [f],
    list ? (rev, dir) => [...new Set(Object.keys(w[rev] ?? {}).filter(p => !dir || p.startsWith(`${dir}/`)).map(p => (dir ? `${dir}/` : '') + p.slice(dir ? dir.length + 1 : 0).split('/')[0]!))] : undefined); };
  expect(ask(asks)).toBeNull();
  expect(ask(`${asks}\nexpect(c).toBe(2);`)).toBeNull();
  expect(ask("expect(a).toBe(1);\nexpect(b).toBeTruthy();")).toBe(`a test that is gone: ${f} (main has ${twin}, and it does not ask: expect(b).toEqual(['x']);)`);
  expect(ask('expect(a).toBe(1);', true, asks)).toBeNull();
  expect(ask('expect(a).toBe(1);', true, 'expect(a).toBe(1);')).toContain("expect(b).toEqual(['x']);");
  expect(ask(asks, true, 'expect(a).toBe(1);')).toContain("expect(b).toEqual(['x']);");
  expect(ask(asks, true, null)).toContain('head is missing');
  expect(ask(null)).toBe(`a test that is gone: ${f}`);
  expect(ask(asks, false)).toBe(`a test that is gone: ${f}`);
});

test('statements, not lines: a chain is one statement to the end of its calls, and an end that cannot be found is no answer', () => {
  expect(askedStatements("test('a', () => {\n  expect(result)\n    .toBe(1);\n  expect(x).toEqual([\n    'a',\n  ]);\n  expect(() => {\n    run();\n  }).toThrow();\n});\n"))
    .toEqual(["test('a', () => {", 'expect(result).toBe(1);', "expect(x).toEqual(['a',]);", 'expect(()=>{run();}).toThrow();']);
  expect(askedStatements('expect(result)\n\n  .toBe(1);')).toEqual(['expect(result).toBe(1);']);
  expect(askedStatements('expect(result).toBe(1);')).toEqual(askedStatements('expect( result )\n  .toBe( 1 );'));
  expect(askedStatements('expect(result)\n  .toBeTruthy();')).not.toEqual(askedStatements('expect(result)\n  .toBe(1);'));
  expect(askedStatements("expect(text).toBe('a ) b'); // not ( a bracket")).toEqual(["expect(text).toBe('a ) b');"]);
  expect(askedStatements("expect(text).toBe('a ) b');")).not.toEqual(askedStatements("expect(text).toBe('a)b');"));   // inside a string nothing is folded
  expect(askedStatements('expect(`open')).toBeNull();
  expect(askedStatements('expect(run(')).toBeNull();
  expect(askedStatements(null)).toEqual([]);
});

test('the twin is looked for folder by folder without case', () => {
  const tree: Record<string, string[]> = { '': ['src'], src: ['src/land'], 'src/land': ['src/land/X.ts'] };
  const names = (_rev: string, dir: string) => tree[dir] ?? [];
  expect(twinPath(names, 'm', 'src/Land/x.ts')).toBe('src/land/X.ts');
  expect(twinPath(names, 'm', 'src/land/x.ts')).toBe('src/land/X.ts');
  expect(twinPath(names, 'm', 'src/land/X.ts')).toBeNull();
  expect(twinPath(names, 'm', 'src/sea/x.ts')).toBeNull();
});
