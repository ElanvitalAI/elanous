// The command line runs on servers and in installs that have no web packages. 12-26: src/plugins/core/studio.ts took its parser from a React file of the
// web page (#57764), and every command that reads the graph stopped at its start with «Cannot find module 'react/jsx-runtime'». The checks had the web
// packages beside them, so all were green. This follows what src loads at its start, into apps/ and back, and refuses a screen file and a package that only
// the web page has.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) };
const sourceOf = (base: string): string | null => [`${base.replace(/\.jsx?$/, '')}.ts`, `${base.replace(/\.jsx?$/, '')}.tsx`, base, join(base, 'index.ts'), join(base, 'index.tsx')]
  .find(file => /\.tsx?$/.test(file) && existsSync(file) && statSync(file).isFile()) ?? null;

/** Each screen file or web package that `entries` load at their start, with the way to it. `own` = the packages of the command line,
 *  `web` = those only the web page has. A file of apps/ may name nothing but `own`: a package neither side declares is missing too. */
export function webPackagesReached(root: string, entries: readonly string[], own: ReadonlySet<string>, web: ReadonlySet<string>): string[] {
  const found = new Set<string>(), cameFrom = new Map<string, string | null>();
  const way = (file: string, last: string) => { const steps = [last]; for (let at: string | null | undefined = file; at; at = cameFrom.get(at)) steps.unshift(relative(root, at)); return steps.join(' → '); };
  const inApps = (file: string) => relative(root, file).startsWith('apps/');
  for (const entry of entries) cameFrom.set(entry, null);
  for (const file of cameFrom.keys()) {
    const tsx = file.endsWith('x'), text = readFileSync(file, 'utf8').replace(/^#!.*/, '');
    // A screen file needs the runtime of its tags even when it names no package.
    if (inApps(file) && tsx) found.add(way(file, 'a screen file'));
    for (const { path, kind } of transpilers[tsx ? 'tsx' : 'ts'].scanImports(text)) {
      if (kind !== 'import-statement') continue;   // what is loaded later stops one command, not all
      if (path.startsWith('.') || path.startsWith('@/')) {
        const next = sourceOf(path.startsWith('@/') ? join(root, 'apps/pwa/src', path.slice(2)) : join(dirname(file), path));
        if (next && !cameFrom.has(next)) cameFrom.set(next, file);
      } else {
        const name = path.split('/').slice(0, path.startsWith('@') ? 2 : 1).join('/');
        const missing = inApps(file) && !own.has(name) && !/^(node:|bun(:|$))/.test(path) && !builtinModules.includes(name);
        if (web.has(name) || missing) found.add(way(file, name));
      }
    }
  }
  return [...found].sort();
}

type Pack = { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
const packages = (file: string) => { const p = JSON.parse(readFileSync(join(ROOT, file), 'utf8')) as Pack; return Object.keys({ ...p.dependencies, ...p.optionalDependencies }); };

test('the command line loads no screen of the web page and no package only the web page has', () => {
  const all = [...new Bun.Glob('src/**/*.{ts,tsx}').scanSync(ROOT)].filter(file => !/^src\/ux-sim\/|^src\/dashboard\/|\.test\.tsx?$|\.d\.ts$/.test(file));
  expect(all.length).toBeGreaterThan(1000);
  const own = new Set(packages('package.json')), web = new Set(packages('apps/pwa/package.json').filter(name => !own.has(name)));
  expect(web.has('react')).toBe(true);
  expect(webPackagesReached(ROOT, all.map(file => join(ROOT, file)), own, web),
    'Keep the shared part in src and let the web page import it from there (example: src/plugins/core/studio.ts)').toEqual([]);
});

test('a web package, an undeclared package of apps/ and a screen reached through apps and src again are found, a later load is not', () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-screen-'));
  const file = (name: string, text: string) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); return join(root, name); };
  try {
    file('apps/pwa/src/page.tsx', 'export const Page = () => null;\n');
    file('apps/pwa/src/model.ts', "export { again } from '../../../src/again.js';\n");
    file('src/again.ts', "import { Page } from '../apps/pwa/src/page.js';\nexport const again = Page;\n");
    const chain = file('src/chain.ts', "import { again } from '../apps/pwa/src/model.js';\nconsole.log(again);\n");
    const direct = file('src/direct.ts', "import React from 'react';\nconsole.log(React);\n");
    file('apps/pwa/src/odd.ts', "import { readFileSync } from 'fs';\nimport yaml from 'yaml';\nimport odd from 'declared-nowhere';\nexport const x = [odd, yaml, readFileSync];\n");
    const undeclared = file('src/undeclared.ts', "import { x } from '../apps/pwa/src/odd.js';\nconsole.log(x);\n");
    const later = file('src/later.ts', "import type { X } from 'react';\nexport const f = async (): Promise<X> => (await import('../apps/pwa/src/page.js')) as never;\n");
    expect(webPackagesReached(root, [chain, direct, undeclared, later], new Set(['yaml']), new Set(['react']))).toEqual([
      'src/chain.ts → apps/pwa/src/model.ts → src/again.ts → apps/pwa/src/page.tsx → a screen file', 'src/direct.ts → react',
      'src/undeclared.ts → apps/pwa/src/odd.ts → declared-nowhere']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
