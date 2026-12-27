import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clashFaults } from './clash-faults.js';

const patch = (a: string, b: string): string => {
  const d = mkdtempSync(join(tmpdir(), 'faults-'));
  try { writeFileSync(join(d, 'a'), a); writeFileSync(join(d, 'b'), b); return spawnSync('git', ['diff', '-U0', '--no-index', '--no-color', 'a', 'b'], { cwd: d, encoding: 'utf8' }).stdout; } finally { rmSync(d, { recursive: true, force: true }); }
};
const faults = (base: string, own: string, main: string, out: string) => clashFaults(base, { text: own, patch: patch(base, own) }, { text: main, patch: patch(base, main) }, out);

test('an account name main began to hide does not come back', () => {
  const base = 'run({ onUsage: add, onResolved: name => { account = name; } });\nend();\n';
  const main = 'run({ onUsage: add, onResolved: name => { account = mark(name); } });\nend();\n';
  const own = 'run({ onUsage: add, onAccount: name => { account = name; }, onResolved: name => { account = name; } });\nend();\n';
  expect(faults(base, own, main, 'run({ onUsage: add, onAccount: name => { account = name; }, onResolved: name => { account = mark(name); } });\nend();\n').join()).toContain('word for word');
  expect(faults(base, own, main, base).join()).toContain('brings it back');
  expect(faults(base, own, main, `${main}more(own);\n`)).toEqual([]);
});

test('a line main took out stays out, unless the branch itself wrote it once more', () => {
  const base = 'keep one\nold rule here\nkeep two\n', main = 'keep one\nkeep two\n';
  expect(faults(base, `${base}mine too\n`, main, `${base}mine too\n`)).toHaveLength(1);
  expect(faults(base, `${base}old rule here\n`, main, `${main}old rule here\n`)).toEqual([]);
});

test('two versions of one check are not both kept; two new neighbours are', () => {
  const base = 'expect(tick()).toMatchObject({ placed: 3, left: 1 });\n';
  const main = 'expect(tick()).toMatchObject({ placed: cap, left: 1 });\n', own = 'expect(tick()).toMatchObject({ placed: 10, left: 1 });\n';
  expect(faults(base, own, main, main + own).join()).toContain('two versions of one line');
  expect(faults(base, own, main, main)).toEqual([]);
  const list = "ids: [\n  'one row',\n];\n";
  expect(faults(list, "ids: [\n  'one row',\n  'row of mine',\n];\n", "ids: [\n  'one row',\n  'row of main',\n];\n", "ids: [\n  'one row',\n  'row of main',\n  'row of mine',\n];\n")).toEqual([]);
  expect(faults(list, "ids: [\n  'one row',\n  'the same row',\n];\n", "ids: [\n  'one row',\n  'the same row',\n];\n", "ids: [\n  'one row',\n  'the same row',\n  'the same row',\n];\n").join()).toContain('stands twice');
});

test('lines too long to compare go to a reader, at once', () => {
  const page = (word: string) => Array.from({ length: 12_000 }, (_, i) => `${word}${i}`).join(' '); // not-policy: a page of text in one line
  const [base, own, main] = [page('a'), page('b'), page('c')], patch = (to: string) => `@@ -1 +1 @@\n-${base}\n+${to}\n`, t = Date.now();
  expect(clashFaults(base, { text: own, patch: patch(own) }, { text: main, patch: patch(main) }, main)[0]).toMatch(/^needs a reader, .* too long to compare/u);
  expect(Date.now() - t).toBeLessThan(2_000);
});

test('two lines that name two things are both kept', () => {
  const [base, own, main] = ['export const slot = 0;', 'export const own = 1;', 'export const upstream = 2;'], patch = (to: string) => `@@ -1 +1 @@\n-${base}\n+${to}\n`;
  expect(clashFaults(base, { text: own, patch: patch(own) }, { text: main, patch: patch(main) }, `${own}\n${main}`)).toEqual([]);
  const [b2, o2, m2] = ['const left = 1;', 'const left = 2;', 'const left = 3;'], p2 = (to: string) => `@@ -1 +1 @@\n-${b2}\n+${to}\n`;
  expect(clashFaults(b2, { text: o2, patch: p2(o2) }, { text: m2, patch: p2(m2) }, `${o2}\n${m2}`)[0]).toMatch(/^two versions of one line/u);
});

test('a line main took out does not stay in the branch\'s rewritten form; one both rewrote may (#52011)', () => {
  const base = "start();\nif (!['red', 'stale'].includes(line)) return null;\nend();\n", own = "start();\nif (!['new', 'red', 'stale'].includes(line)) return null;\nend();\n";
  const main = 'start();\nconst unread = READS[line];\nend();\n';
  expect(faults(base, own, main, own.replace('end();', 'const unread = READS[line];\nend();')).join()).toContain('rewritten form');
  expect(faults(base, own, main, main)).toEqual([]);
  const both = "start();\nif (!['red', 'stale'].includes(line)) return undefined;\nend();\n";
  expect(faults(base, own, both, "start();\nif (!['new', 'red', 'stale'].includes(line)) return undefined;\nend();\n")).toEqual([]);
});

test('a line rewritten beyond likeness is known by its place; a line added beside it is not (CLASH-REMOVED-LINE-FAR-REWRITE)', () => {
  const base = 'start();\nconst names = [red, stale, slow];\nend();\n', main = 'start();\nuse(TABLE);\nend();\n';
  const far = 'const picked = await everyFaultThatStillHasARow(state, clock);';
  expect(faults(base, base.replace('const names = [red, stale, slow];', far), main, `start();\n${far}\nuse(TABLE);\nend();\n`).join()).toContain(`rewritten form of it: ${far}`);
  const beside = base.replace('end();', 'count(picked, now);\nend();');
  expect(faults(base, beside, main, 'start();\nuse(TABLE);\ncount(picked, now);\nend();\n')).toEqual([]);
});

test('a line that only declares may carry the words of both sides; a value, a check or a list of rights may not (CLASH-NAMES-ONLY-DECLARED)', () => {
  const word = (base: string, own: string, main: string, out: string) => faults(...([base, own, main, out].map(l => `start();\n${l}\nend();\n`) as [string, string, string, string])).filter(f => f.includes('word for word'));
  const from = "from './handles.js';", imp = (...n: string[]) => `import { ${n.join(', ')} } ${from}`;
  expect(word(imp('tabs'), imp('origin', 'tabs'), imp('tabs', 'redactDetails'), imp('origin', 'tabs', 'redactDetails'))).toEqual([]);
  expect(word(imp('tabs'), imp('origin', 'tabs'), imp('tabs', 'redactDetails'), `${imp('origin')}\n${imp('redactDetails', 'tabs')}`)).toEqual([]);
  expect(word(imp('tabs'), imp('origin', 'tabs'), imp('tabs', 'redactDetails'), imp('origin', 'tabs'))).toHaveLength(1);
  expect(word('graph: string; mark: string;', 'graph: string; mark: string; late: number;', 'graph: string; budget: number; mark: string;', 'graph: string; budget: number; mark: string; late: number;')).toEqual([]);
  expect(word("export type Ask = 'load' | 'copy';", "export type Ask = 'load' | 'copy' | 'hq';", "export type Ask = 'load' | 'secret' | 'copy';", "export type Ask = 'load' | 'secret' | 'copy' | 'hq';")).toEqual([]);
  expect(word("const PARAMS = ['a', 'b'];", "const PARAMS = ['a', 'b', 'c'];", "const PARAMS = ['account', 'a', 'b'];", "const PARAMS = ['account', 'a', 'b', 'c'];")).toEqual([]);
  expect(word(imp('tabs'), imp('origin', 'tabs'), imp('tabs', 'redactDetails'), `${imp('origin', 'tabs')}\nimport type { redactDetails } ${from}`)).toHaveLength(1);
  // what decides at run time stays word for word
  expect(word("type A = 'a'; go(own);", "type A = 'a'; go(own, late);", "type A = 'a'; go(allowed, own);", "type A = 'a'; go(allowed, own, late);")).toHaveLength(1);
  expect(word("const ALLOWED = ['a', 'b'];", "const ALLOWED = ['a', 'b', 'c'];", "const ALLOWED = ['x', 'a', 'b'];", "const ALLOWED = ['x', 'a', 'b', 'c'];")).toHaveLength(1);
  expect(word('const may = own && here;', 'const may = own && here && late;', 'const may = allowed && own && here;', 'const may = allowed && own && here && late;')).toHaveLength(1);
  expect(word('run(own, here, x);', 'run(own, here, x, late);', 'run(secretOf(own), here, x);', 'run(secretOf(own), here, x, late);')).toHaveLength(1);
});
