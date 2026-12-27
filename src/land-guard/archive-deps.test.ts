// LAND-GUARD-ARCHIVE-DEPS (12-18 18:59 → 19:2x: #47849 gave the stale-base-revert guard an `import '../git-fs/origin-url.js'`; the
// direct-land graph's fetch-main node unpacks only a fixed `git archive` pathspec list from main and runs the guard from there →
// «Cannot find module» rc 1 → every land «STOP stale-base-revert rc=1» · 0 lands for 20+ min).
// The ratchet: every module a `main-src/…` entry in graphs/ops/direct-land.yaml reaches through relative imports (static · side-effect
// only · re-export · dynamic — Bun's own import scanner) must sit under a path that node archives, and every relative import must resolve
// to a file. A guard that grows an import outside the list (or one that does not resolve) fails here (pregate), not at the merge.
import { expect, test } from 'bun:test';
import { oldFormText } from '../graph-v2/graph-document.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archivedPaths, mainSrcEntries, relativeClosure, outside, type Files } from './archive-deps.js';

const ROOT = resolve(import.meta.dir, '../..');
const graph = oldFormText(readFileSync(join(ROOT, 'graphs/ops/direct-land.yaml'), 'utf8'), join(ROOT, 'graphs/ops/direct-land.yaml'));
const disk: Files = { exists: p => existsSync(join(ROOT, p)), read: p => readFileSync(join(ROOT, p), 'utf8') };

test('direct-land fetch-main archives every module its main-src guards import · every relative import resolves (LAND-GUARD-ARCHIVE-DEPS)', () => {
  const paths = archivedPaths(graph);
  const entries = mainSrcEntries(graph);
  expect(paths.length).toBeGreaterThan(0);
  expect(entries.length).toBeGreaterThan(0);
  const closures = entries.map(e => ({ e, ...relativeClosure(disk, e) }));
  expect(closures.flatMap(c => c.unresolved)).toEqual([]);
  expect(closures.flatMap(c => outside(paths, c.files).map(f => `${c.e} → ${f}`))).toEqual([]);
});

test('the ratchet catches the 12-18 shape (the guard importing src/git-fs with the old list)', () => {
  const old = ['src/land-guard', 'src/kit/smart-merge', 'src/kit/customer-name-guard'];
  expect(outside(old, relativeClosure(disk, 'src/land-guard/stale-base-revert.ts').files)).toContain('src/git-fs/origin-url.ts');
});

test('every relative import kind is followed and an unresolved one is named (fixed literals)', () => {
  const src: Record<string, string> = {
    'src/land-guard/guard.ts': [
      "import '../outside/setup.js';",                       // side-effect only
      "export { x } from '../outside/reexport.js';",          // re-export
      "import type { T } from '../outside/types.js';",        // type-only (erased at run time — not required)
      "const m = await import('../outside/dynamic.js');",     // dynamic
      "import { y } from './missing.js';",                    // does not resolve
      "import { z } from 'yaml';",                            // package — not a repo file
      'export const g = [m, y, z];',
    ].join('\n'),
    'src/outside/setup.ts': '', 'src/outside/reexport.ts': 'export const x = 1;', 'src/outside/dynamic.ts': '', 'src/outside/types.ts': '',
  };
  const files: Files = { exists: p => p in src, read: p => src[p]! };
  const r = relativeClosure(files, 'src/land-guard/guard.ts');
  expect(outside(['src/land-guard'], r.files)).toEqual(['src/outside/dynamic.ts', 'src/outside/reexport.ts', 'src/outside/setup.ts']);
  expect(r.unresolved).toEqual(['src/land-guard/guard.ts → ./missing.js']);
});
