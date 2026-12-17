import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pwaReachableSrcFiles, reverseImportAffectedRoots } from './pwa-import-graph.js';

const reverseFixture = (files: Record<string, string>) => ({
  listFiles: () => Object.keys(files),
  readFile: (path: string) => files[path.slice('/fixture/'.length)] ?? (() => { throw new Error(`missing ${path}`); })(),
});

test('reverseImportAffectedRoots: changed files plus their direct importers only (one step)', () => {
  const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
    'src/a.ts': 'export const a = 1;',
    'src/b.ts': "import { a } from './a.js';\nexport const b = a;",
    'scripts/c.ts': "export { a } from '../src/a.js';",
    'src/r.ts': "const a = require('./a.js');",
    'src/d.ts': "import { b } from './b.js';\nexport const d = b;",
    'src/e.ts': "const lazy = () => import('./sub/index.js');",
    'src/sub/index.ts': "export { a } from '../a.js';",
    'src/z.ts': 'export const z = 1;',
  }));
  expect(result.failure).toBeUndefined();
  expect([...(result.roots ?? [])].sort()).toEqual(['scripts/c.ts', 'src/a.ts', 'src/b.ts', 'src/e.ts', 'src/r.ts', 'src/sub/index.ts']);
});

for (const [name, importer, roots] of [
  ['comment-bearing dynamic import', "import(/* comment */ './a.js')", ['src/a.ts', 'src/importer.ts']],
  ['literal template import', 'import(`./a.js`)', ['src/a.ts', 'src/importer.ts']],
  ['template-string dynamic import', 'import(`./${name}.js`)', ['src/a.ts']],
  ['variable require', 'require(pathVar)', ['src/a.ts']],
] as const) {
  test(`reverseImportAffectedRoots: ${name} follows TypeScript literal edges`, () => {
    const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
      'src/a.ts': 'export const a = 1;',
      'src/importer.ts': `${importer}\nexport {};`,
    }));
    expect(result.failure).toBeUndefined();
    expect([...(result.roots ?? [])].sort()).toEqual([...roots]);
  });
}

test('reverseImportAffectedRoots: outside gate sources and asset literals do not force full mode', () => {
  const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
    'src/a.ts': 'export const a = 1;',
    'src/other.ts': "import '../../apps/pwa/src/entry.js';\nimport './theme.css';\nimport './fixture.yaml';",
  }));
  expect(result.failure).toBeUndefined();
  expect([...(result.roots ?? [])]).toEqual(['src/a.ts']);
});

test('reverseImportAffectedRoots: implicit TypeScript declarations are mandatory roots', () => {
  const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
    'src/a.ts': 'export const a = 1;',
    'src/globals.ts': 'export {}; declare global { var shared: number; }',
    'src/script.ts': 'var scriptGlobal = 1;',
    'src/augment.ts': "export {}; declare module './a.js' { interface Added { ok: true } }",
    'src/types.d.ts': 'declare const declaredValue: number;',
  }));
  expect(result.failure).toBeUndefined();
  expect([...(result.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/augment.ts', 'src/globals.ts', 'src/script.ts', 'src/types.d.ts']);
});

test('reverseImportAffectedRoots: a relative augmentation is a root only when the program loads the module it augments (TSC-RADIUS)', () => {
  const files = {
    'src/a.ts': "import { h } from './helper.js';\nexport const a = h;",
    'src/helper.ts': 'export const h = 1;',
    'src/b.ts': "import { a } from './a.js';\nexport const b = a;",
    'src/far/hand.ts': 'export interface Hand { id: string }',
    'src/far/moves.ts': "import './hand.js';\nexport {};\ndeclare module './hand.js' { interface Hand { moves: number } }",
    'src/helper-aug.ts': "export {};\ndeclare module './helper.js' { export const extra: number; }",
  };
  const near = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture(files));
  expect(near.failure).toBeUndefined();
  // a → helper is loaded, so helper's augmentation enters · far/moves augments a module this program never loads → not a root.
  expect([...(near.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/helper-aug.ts']);
  // A changed augmentation reaches the augmented module's importers.
  const changedAug = reverseImportAffectedRoots('/fixture', new Set(['src/helper-aug.ts']), reverseFixture(files));
  expect([...(changedAug.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/helper-aug.ts', 'src/helper.ts']);
});

test('reverseImportAffectedRoots: the per-host scan cache gives the cold answer; a corrupt cache file is a cold scan (TSC-RADIUS)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-cache-'));
  const cache = join(dir, 'cache', 'v1.json');
  const prev = process.env.ELANOUS_IMPORT_SCAN_CACHE;
  process.env.ELANOUS_IMPORT_SCAN_CACHE = cache;
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'src/b.ts'), "import { a } from './a.js';\nexport const b = a;\n");
    writeFileSync(join(dir, 'src/g.ts'), 'export {};\ndeclare global { var g: number; }\n');
    const cold = reverseImportAffectedRoots(dir, new Set(['src/a.ts']));
    expect([...(cold.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/g.ts']);
    expect(Object.keys(JSON.parse(readFileSync(cache, 'utf8'))).length).toBe(3);
    const warm = reverseImportAffectedRoots(dir, new Set(['src/a.ts']));
    expect([...(warm.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/g.ts']);
    writeFileSync(cache, '{broken');
    expect([...(reverseImportAffectedRoots(dir, new Set(['src/a.ts'])).roots ?? [])].sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/g.ts']);
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_IMPORT_SCAN_CACHE; else process.env.ELANOUS_IMPORT_SCAN_CACHE = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [name, importer, reason] of [
  ['AST parse error', "import { x from './a.js';", 'AST 파싱 실패'],
  ['unresolved relative literal', "import './missing.js';", '리터럴 import ./missing.js 해석 실패'],
] as const) {
  test(`reverseImportAffectedRoots: ${name} falls back`, () => {
    const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
      'src/a.ts': 'export const a = 1;',
      'src/importer.ts': importer,
    }));
    expect(result.roots).toBeUndefined();
    expect(result.failure).toContain(reason);
  });
}

test('reverseImportAffectedRoots: static re-export barrels reach importers through a cycle', () => {
  const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
    'src/a.ts': 'export interface Model { a: string }',
    'src/barrel.ts': "export * from './a.js';\nexport * from './barrel2.js';",
    'src/barrel2.ts': "export { Model } from './barrel.js';",
    'src/consumer.ts': "import type { Model } from './barrel2.js';\nconst m: Model = { a: '' };",
    'src/far.ts': "import './consumer.js';",
  }));
  expect(result.failure).toBeUndefined();
  expect([...(result.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/barrel.ts', 'src/barrel2.ts', 'src/consumer.ts']);
});

test('reverseImportAffectedRoots: imported local re-export reaches barrel consumers', () => {
  const result = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), reverseFixture({
    'src/a.ts': 'export const x = 1;',
    'src/barrel.ts': "import { x as local } from './a.js';\nexport { local as x };",
    'src/consumer.ts': "import { x } from './barrel.js';\nconsole.log(x);",
    'src/far.ts': "import './consumer.js';",
  }));
  expect(result.failure).toBeUndefined();
  expect([...(result.roots ?? [])].sort()).toEqual(['src/a.ts', 'src/barrel.ts', 'src/consumer.ts']);
});

test('reverseImportAffectedRoots: an unreadable changed file or listed source is a failure, not a smaller set', () => {
  const files = { 'src/a.ts': 'export const a = 1;', 'src/b.ts': "import './a.js';" };
  const missingChanged = reverseImportAffectedRoots('/fixture', new Set(['src/gone.ts']), reverseFixture(files));
  expect(missingChanged.roots).toBeUndefined();
  expect(missingChanged.failure).toContain('src/gone.ts');
  const unreadableListed = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), {
    listFiles: () => Object.keys(files),
    readFile: (path) => { if (path.endsWith('src/b.ts')) throw new Error('EACCES'); return 'export {}'; },
  });
  expect(unreadableListed.failure).toContain('src/b.ts');
  const unlistable = reverseImportAffectedRoots('/fixture', new Set(['src/a.ts']), { listFiles: () => { throw new Error('boom'); }, readFile: () => '' });
  expect(unlistable.failure).toContain('boom');
});

test('PWA relative imports traverse src transitively without including unrelated files', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/a.tsx': "import type { X } from '../../../src/llm/x.js';\n",
    'src/llm/x.ts': "export { Y } from './y.js';\n",
    'src/llm/y.ts': "export { X } from './x.js';\n",
    'src/other/z.ts': 'export const z = true;',
  };
  const graph = pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)] ?? (() => { throw new Error(`missing ${path}`); })(),
  });
  expect(graph).toEqual(new Set(['src/llm/x.ts', 'src/llm/y.ts']));
  expect(graph.has('src/other/z.ts')).toBe(false);
});

test('actual JS source is reachable and its relative imports continue into TS', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/entry.tsx': "import '../../../src/bridge.js';",
    'src/bridge.js': "export { x } from './x.js';",
    'src/x.ts': 'export const x = 1;',
    'src/unrelated.js': 'export const unrelated = true;',
  };
  const graph = pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)]!,
  });
  expect(graph).toEqual(new Set(['src/bridge.js', 'src/x.ts']));
});

test('deleted imported src files remain reachable so a removal triggers validation', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/entry.tsx': "import '../../../src/llm/removed.js';",
    'src/other/z.ts': 'export const z = true;',
  };
  const graph = pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)]!,
  });
  expect(graph.has('src/llm/removed.ts')).toBe(true);
  expect(graph.has('src/other/z.ts')).toBe(false);
});

/** Does a source text import a runtime builtin (`node:` or `bun:` — bun:sqlite · bun:ffi …) — `from` · bare `import` · `import()` · `require()`? */
const importsNodeBuiltin = (text: string): boolean => /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\(\s*)['"](?:node|bun):/u.test(text);

test('importsNodeBuiltin catches every import form (r1 m2)', () => {
  for (const form of ["import { a } from 'node:fs';", "export { a } from \"node:fs\";", "import 'node:fs';", "const m = await import('node:fs');", "const fs = require('node:fs');", "import type { X } from 'node:fs';", "import { Database } from 'bun:sqlite';", "const ffi = await import('bun:ffi');"]) {
    expect(importsNodeBuiltin(form)).toBe(true);
  }
  for (const clean of ["import { a } from './fs';", "const s = 'node: is a word';", "// see node:fs docs"]) expect(importsNodeBuiltin(clean)).toBe(false);
});

// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): the PWA type program reaches browser-safe src only. The old «≤ 300 files» ceiling
// is gone (대표 12-04 «단순 상한 래칫 금지 · 측정은 정보 줄») — the size is reported in the failure message; the assertions are structural:
// no test-only root · no orchestration runtime (graph runner · loops · loop agents · budget) · none of the runner modules whose types
// the PWA reads through their browser-safe *-types leaves.
test('real PWA sources resolve root imports from this checkout', () => {
  const cwd = resolve(import.meta.dir, '../..');
  const files = pwaReachableSrcFiles(cwd);
  const info = `PWA type program reaches ${files.size} src files`;
  expect(files.has('src/tool-runtime/mcp-wire-name.ts')).toBe(true);
  // Test-only roots no longer participate in the PWA TypeScript build.
  expect([...files].filter((f) => f === 'src/agent-mission/driver.ts'), info).toEqual([]);
  // r1 m1: the named budget module stays out whatever it imports (kept from main · not folded into the runtime filter)
  expect(files.has('src/budget/unified-usage.ts'), info).toBe(false);
  // an orchestration module that touches the node runtime (a pure helper there — a verdict table · a YAML draft — is browser-safe)
  const runtime = [...files].filter((f) => /^src\/(?:graph-runner|loops|loop-agent|budget)\//u.test(f)
    && importsNodeBuiltin(readFileSync(join(cwd, f), 'utf8')));
  expect(runtime, info).toEqual([]);
  const runners = ['src/graph-v2/author/weave-freeze.ts', 'src/graph-v2/author/alternatives.ts', 'src/graph-v2/author/chat-weave.ts',
    'src/domains/chat-schedule.ts', 'src/els/mission-workbench.ts', 'src/ux-sim/simkit/ab.ts'].filter((f) => files.has(f));
  expect(runners, info).toEqual([]);
});

test('dynamic imports and index resolution stay within repository src', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/entry.ts': "const m = import('../../../src/feature.js');\nimport '../../../outside.js';",
    'src/feature/index.ts': "import '../leaf.js';",
    'src/leaf.tsx': 'export const leaf = true;',
  };
  expect(pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)] ?? '',
  })).toEqual(new Set(['src/feature/index.ts', 'src/leaf.tsx']));
});

test('when a real .js and a same-named .ts coexist, the .js wins and its imports stay reachable', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/entry.tsx': "import '../../../src/dual.js';",
    'src/dual.js': "export { only } from './only-from-js.js';",
    'src/dual.ts': 'export const other = 1;',
    'src/only-from-js.ts': 'export const only = 1;',
  };
  const graph = pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)] ?? (() => { throw new Error(`missing ${path}`); })(),
  });
  expect(graph.has('src/dual.js')).toBe(true);
  expect(graph.has('src/only-from-js.ts')).toBe(true);
});

test('PWA test-only files are not Next type-check entrypoints', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/lib/chain.test.ts': "import { x } from '../../../../src/nexus/api/meta-api';",
    'src/nexus/api/meta-api.ts': "export { y } from '../../budget/unified-usage.js';",
    'src/budget/unified-usage.ts': 'export const y = 1;',
  };
  const graph = pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)] ?? (() => { throw new Error(`missing ${path}`); })(),
  });
  expect(graph.has('src/budget/unified-usage.ts')).toBe(false);
});


test('excluded PWA test files imported by a production root remain reachable', () => {
  const cwd = '/fixture';
  const files: Record<string, string> = {
    'apps/pwa/src/entry.ts': "import './helper.test';",
    'apps/pwa/src/helper.test.ts': "import '../../../src/dependency';",
    'src/dependency.ts': 'export const value = 1;',
  };
  const graph = pwaReachableSrcFiles(cwd, {
    listFiles: () => Object.keys(files),
    readFile: (path) => files[path.slice(cwd.length + 1)] ?? '',
  });
  expect(graph.has('src/dependency.ts')).toBe(true);
});
