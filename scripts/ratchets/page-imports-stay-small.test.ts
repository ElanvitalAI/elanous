// The page's type check reads every file the page imports, types too. 12-29: one type taken from src/kit/quality/index (#61356) brought 6,348 files of the
// server with it; the check ran out of memory, the page build stopped and with it every install. This follows the page's imports into src/ without a type
// check and refuses a door (a file outside apps/pwa that a page file names) with too much behind it.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import * as ts from 'typescript';

const ROOT = join(import.meta.dir, '../..');
const MOST = 100; // not-policy: files behind one door. The largest on 12-29 had 45, the one that stopped the build 6,348

export interface Door { readonly door: string; readonly behind: number; readonly from: string; readonly line: number }

/** Every door of the page and how many files stand behind it, the largest first. */
export function pageDoors(root: string): Door[] {
  const fileOf = (base: string): string | null => [`${base.replace(/\.jsx?$/, '')}.ts`, `${base.replace(/\.jsx?$/, '')}.tsx`, base, join(base, 'index.ts'), join(base, 'index.tsx')]
    .find((file) => /\.tsx?$/.test(file) && existsSync(file) && statSync(file).isFile()) ?? null;
  const read = new Map<string, Map<string, number>>();
  /** The files `file` names, each with the place where it does. preProcessFile sees `import type` and `import('…').Type` as well. */
  const named = (file: string): Map<string, number> => {
    const known = read.get(file);
    if (known) return known;
    const found = new Map<string, number>();
    read.set(file, found);
    for (const { fileName, pos } of ts.preProcessFile(readFileSync(file, 'utf8'), true, false).importedFiles) {
      const next = fileName.startsWith('.') ? fileOf(join(dirname(file), fileName)) : fileName.startsWith('@/') ? fileOf(join(root, 'apps/pwa/src', fileName.slice(2))) : null;
      if (next && !found.has(next)) found.set(next, pos);
    }
    return found;
  };
  const page = join(root, 'apps/pwa'), doors = new Map<string, Door>();
  for (const name of new Bun.Glob('src/**/*.{ts,tsx}').scanSync({ cwd: page })) {
    if (/\.(test|spec)\.tsx?$/.test(name) || name.startsWith('src/test-devices/')) continue;
    const file = join(page, name);
    for (const [door, pos] of named(file)) {
      if (door.startsWith(`${page}/`) || doors.has(door)) continue;
      const all = new Set([door]);
      for (const one of all) for (const next of named(one).keys()) all.add(next);
      doors.set(door, { door: relative(root, door), behind: all.size, from: relative(root, file), line: readFileSync(file, 'utf8').slice(0, pos).split('\n').length });
    }
  }
  return [...doors.values()].sort((a, b) => b.behind - a.behind || a.door.localeCompare(b.door));
}

/** What to tell the person whose import it is. */
export const tooLarge = (doors: readonly Door[], most = MOST): string[] => doors.filter((one) => one.behind > most)
  .map((one) => `${one.from}:${one.line} imports ${one.door}, and ${one.behind} files come with it (at most ${most}). The page's type check reads all of them, for a type too. Move what the page needs into a small file that imports little, and import that.`);

test('no import of the page brings a large part of the server with it', () => {
  const doors = pageDoors(ROOT);
  expect(doors).not.toEqual([]); // it did look
  expect(tooLarge(doors)).toEqual([]);
});

test('a type taken from a large file is seen, however it is written', () => {
  const root = mkdtempSync(join(tmpdir(), 'page-doors-'));
  const put = (name: string, text: string): void => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); };
  try {
    put('src/kit/index.ts', "import type { A } from './a.js';\nexport type { A };\n");
    put('src/kit/a.ts', "export * from './b';\nexport interface A { n: number }\n");
    put('src/kit/b.ts', "import { join } from 'node:path';\nimport './index.js';\nexport const b = join;\n"); // a circle ends
    put('src/leaf.ts', 'export type Leaf = 1;\n');
    put('apps/pwa/src/client.ts', "// first line\nexport interface Wire { a: import('../../../src/kit/index').A }\n");
    put('apps/pwa/src/View.tsx', "import type { Wire } from '@/client';\nimport type { Leaf } from '../../../src/leaf';\nexport type V = Wire | Leaf;\n");
    put('apps/pwa/src/client.test.ts', "import '../../../src/only-a-test';\n");
    put('src/only-a-test.ts', '');
    expect(pageDoors(root)).toEqual([
      { door: 'src/kit/index.ts', behind: 3, from: 'apps/pwa/src/client.ts', line: 2 },
      { door: 'src/leaf.ts', behind: 1, from: 'apps/pwa/src/View.tsx', line: 2 },
    ]);
    expect(tooLarge(pageDoors(root), 3)).toEqual([]);
    expect(tooLarge(pageDoors(root), 2)).toEqual([expect.stringContaining('apps/pwa/src/client.ts:2 imports src/kit/index.ts, and 3 files come with it')]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
