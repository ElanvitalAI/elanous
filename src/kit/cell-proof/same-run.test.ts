import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { isSceneCode, onlyTypesDiffer, sameRunningCode } from './same-run.js';

const F = 'src/ux-sim/sim-world/types.ts', was = "import { a } from './a.js';\nexport const n = 1;\nexport enum E { x = 1 }\n";
describe('only types and comments differ', () => {
  const same = (now: string): boolean => onlyTypesDiffer(F, was, now);
  test('a comment, a type and an optional field are no change', () => expect(same(`${was}/** what it needs */\nexport interface N { readonly needs?: readonly string[] }\ntype T = N;\n`)).toBe(true));
  test.each([['a constant', was.replace('n = 1', 'n = 2')], ['an enum', was.replace('x = 1', 'x = 2')], ['a decorator', `${was}@seen class K {}\n`], ['an import with an effect', `import './b.js';\n${was}`],
    ['an import that goes', was.replace("import { a } from './a.js';\n", '')], ['a file that does not compile', `${was}export interface {\n`],
    ['a source mark', `${was}// source: #123\n`], ['a policy mark', `${was}// not-policy: fixed\n`], ['a compiler mark', `${was}// @ts-expect-error\n`], ['a reference', `/// <reference types="x" />\n${was}`]])('%s is a change', (_name, now) => expect(same(now)).toBe(false));
  test('packs, fixtures and the product are not compared this way', () => expect(['src/ux-sim/worlds/packs/a/b.yaml', 'src/ux-sim/worlds/x.json', 'src/kit/a.ts', 'src/ux-sim/x.d.ts'].filter(isSceneCode)).toEqual([]));
});
describe('over a repository', () => {
  const repo = mkdtempSync(join(tmpdir(), 'same-run-')); afterAll(() => rmSync(repo, { recursive: true, force: true }));
  let starts = 0; const real = gitAt(repo), git: GitRun = (args, o) => { starts++; return real(args, o); };
  const commit = (files: Record<string, string>): string => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), t); } real([...SMART_MERGE_IDENTITY, 'add', '.']); real([...SMART_MERGE_IDENTITY, 'commit', '-qm', 'x']); return real(['rev-parse', 'HEAD']).stdout.trim(); };
  real(['init', '-q']);
  const plain = 'src/ux-sim/sim-world/plain.ts', reader = 'src/ux-sim/sim-world/reader.ts', checker = 'src/ux-sim/sim-world/checker.ts', finder = 'src/ux-sim/sim-world/finder.ts', lister = 'src/ux-sim/sim-world/lister.ts';
  const from = commit({ [F]: was, [plain]: "import type { N } from './types.js';\n", [reader]: "readFileSync('src/ux-sim/sim-world/types.ts');\n", [checker]: "spawnSync('bunx', ['tsc']);\n", [finder]: "for (const f of readdirSync(dir))\n  readFileSync(f);\n", [lister]: "readdirSync(dir);\n" }), main = commit({ [F]: `${was}type T = 1;\n` });
  const pair = (scene: string, print?: string) => ({ file: F, a: { commit: from, print }, b: { commit: main }, scene: [scene, F] });
  test('300 questions are three starts of git', () => { starts = 0; const ask = sameRunningCode(git, main, () => [pair(plain)]); expect(Array.from({ length: 300 }, () => ask(pair(plain))).every(Boolean)).toBe(true); expect(starts).toBe(3); });
  test('a scene that reads the file as text, or finds and reads files, or checks types, is changed', () => { const ask = sameRunningCode(git, main, () => [pair(plain)]); expect([reader, checker, finder, lister].map(s => ask(pair(s)))).toEqual([false, false, false, true]); });
  test('the file that moved is judged by its running code, not by its comments', () => {
    const at = (before: string, after: string) => { const a = commit({ [F]: before }), b = commit({ [F]: after }), p = { file: F, a: { commit: a }, b: { commit: b }, scene: [plain, F] }; return sameRunningCode(git, b, () => [p])(p); };
    const field = 'export interface More { readonly typeCheck?: boolean }\n';
    expect(at(was, `${was}/** It takes a type-check place first. */\n${field}`)).toBe(true);
    expect(at(`${was}export const run = ['tsc'];\n`, `${was}export const run = ['tsc'];\n${field}`)).toBe(false);
  });
  test('a version that is not the recorded one is changed', () => expect(sameRunningCode(git, main, () => [pair(plain, 'f'.repeat(64))])(pair(plain, 'f'.repeat(64)))).toBe(false));
  test('a git that does not answer is changed', () => expect(sameRunningCode(() => ({ status: 1, stdout: '', stderr: 'x' }), main, () => [pair(plain)])(pair(plain))).toBe(false));
});
