// The web page (apps/pwa) is built for a browser: one Node module anywhere below a page stops the whole page build, and with it
// the release (12-23, #53253: DesignCheckPanel → frame-check → contrast → color → debug/log → fs). This walks what every page
// reaches, on the changed tree, without building. Type-only imports are fine: the transpiler drops them.
import { expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const PAGE_SRC = join(ROOT, 'apps/pwa/src');
const NODE = new Set(builtinModules);
const transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) };

function resolveSource(from: string, path: string): string | null {
  const base = path.startsWith('@/') ? join(PAGE_SRC, path.slice(2)) : path.startsWith('.') ? join(dirname(from), path) : null;
  if (!base) return null;
  const stem = base.replace(/\.jsx?$/, '');
  return [`${stem}.ts`, `${stem}.tsx`, base, join(base, 'index.ts'), join(base, 'index.tsx')]
    .find((file) => /\.tsx?$/.test(file) && existsSync(file) && statSync(file).isFile()) ?? null;
}

/** Each Node module a page reaches, with the way to it. */
export function nodeModulesReached(entries: readonly string[], read = (file: string) => readFileSync(file, 'utf8')): { files: number; found: string[] } {
  const cameFrom = new Map<string, string | null>(entries.map((file) => [file, null]));
  const found: string[] = [];
  for (const file of cameFrom.keys()) {
    for (const { path } of transpilers[file.endsWith('x') ? 'tsx' : 'ts'].scanImports(read(file))) {
      if (path.startsWith('node:') || NODE.has(path)) {
        const way = [path];
        for (let at: string | null | undefined = file; at; at = cameFrom.get(at)) way.unshift(relative(ROOT, at));
        found.push(way.join(' → '));
        continue;
      }
      const next = resolveSource(file, path);
      if (next && !cameFrom.has(next)) cameFrom.set(next, file);
    }
  }
  return { files: cameFrom.size, found };
}

test('no page of the web app reaches a Node module', () => {
  const pages = [...new Bun.Glob('app/**/{page,layout,template,error,not-found,loading,global-error}.tsx').scanSync(PAGE_SRC)].map((file) => join(PAGE_SRC, file));
  expect(pages.length).toBeGreaterThan(10);
  const { files, found } = nodeModulesReached(pages);
  expect(files).toBeGreaterThan(200);
  // One server file brings dozens of these lines; the first ones name the way in.
  expect(found.slice(0, 5), 'Move the shared part into a file with no server imports (example: src/expression/hex.ts)').toEqual([]);
});
