// PREGATE-TSC-OVERLAY-JSON-IMPORT proof: the changed-tsc declaration overlay resolves a relative JSON import like the full tsc.
// C1 — a cached .d.ts that keeps `import rules from '../plugins/…/rules.json'` (JSON outside the placed prefixes) typechecks its
// importer root clean in the overlay · E1 — a real type error in the root is still reported · U1 — the #45383 shape (s2 declaration
// rules: JSON catalog under plugins/ · `keyof typeof rules.failureRoutes` · a test root iterating routes) replayed: RED before
// (the JSON missing from the overlay → TS18046 'route' is of type 'unknown') → PASS after.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildOverlay } from '../../../scripts/land/tsc-dts-overlay.js';
import { loadTscRadiusPolicy } from './live.js';
import { jsonImportSpecifiers, overlayJsonImports, relativeJsonTargets } from './overlay-json-import.js';

const REPO = resolve(import.meta.dir, '../../..');
const TSC = join(REPO, 'node_modules/typescript/bin/tsc');
const COMPILER = { module: 'ESNext', moduleResolution: 'bundler', target: 'ES2022', strict: true, skipLibCheck: true, types: [] as string[], noEmit: true };

describe('pure: which JSON files a source imports', () => {
  test('import · export · dynamic import · require — relative ones resolve to tree paths, bare ones do not', () => {
    const text = `import rules from '../../../plugins/app/graph/rules.json' with { type: 'json' };
export { default as more } from "./more.json";
const lazy = await import('./lazy.json');
const req = require('../req.json');
import pkg from 'some-package/package.json';
import '../side/config.json';
const notAnImport = 'x.json';`;
    expect(jsonImportSpecifiers(text).sort()).toEqual(['../../../plugins/app/graph/rules.json', '../req.json', '../side/config.json', './lazy.json', './more.json', 'some-package/package.json']);
    expect(relativeJsonTargets('src/graph-runner/app-build/s2.ts', jsonImportSpecifiers(text)).sort())
      .toEqual(['plugins/app/graph/rules.json', 'src/graph-runner/app-build/lazy.json', 'src/graph-runner/app-build/more.json', 'src/graph-runner/req.json', 'src/graph-runner/side/config.json']);
    expect(relativeJsonTargets('src/a.ts', ['../../outside.json'])).toEqual([]); // never outside the tree
    expect(overlayJsonImports(['src/a.ts', 'src/b.ts', 'src/gone.ts'], (f) => (f === 'src/gone.ts' ? null : `import r from '../plugins/x/r.json';`)))
      .toEqual(['plugins/x/r.json']);
  });
});

// ── the overlay scenes (a real git tree · a real declaration emit · the real buildOverlay · the real tsc) ─────────────────────
/** The #45383 shape of plugins/elanous-app-build/graph/s2-declaration-rules.json (a fixture — routes · a catalog). */
const RULES_JSON = readFileSync(join(import.meta.dir, '__fixtures__', 's2-declaration-rules.json'), 'utf8');
const RULES_TS = `import rules from '../../../plugins/app-build/graph/s2-declaration-rules.json';
export const S2_DECLARATION_RULES = rules;
export type S2ReasonCode = keyof typeof rules.failureRoutes;
export function targetOf(reason: S2ReasonCode): string { return rules.failureRoutes[reason].target; }
`;
/** The #45383-shaped root: iterates the routes and reads route fields (unknown → TS18046 when the JSON does not resolve). */
const ROOT_TS = (bad = false) => `import { S2_DECLARATION_RULES as policy, targetOf, type S2ReasonCode } from './s2-declaration-rules.js';
for (const [reason, route] of Object.entries(policy.failureRoutes)) {
  const first: string = route.nodes[0]!;
  const target: ${bad ? 'number' : 'string'} = route.target;
  const same: string = targetOf(reason as S2ReasonCode);
  void first; void target; void same;
}
const max: number = policy.catalog['file-plan'].maxVisits;
void max;
`;

/** `asSource`: the module's .d.ts is absent from the cache (an emit-skipped module · a reused cache's changed file) → the overlay
 *  serves it as SOURCE, and its own `import rules from '…json'` must resolve (the #45383 case: 10 diagnostics in the module · 16 in
 *  its test root). */
function scene(asSource = false, bad = false) {
  const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-json-'));
  const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache');
  const files: Record<string, string> = {
    'tsconfig.json': JSON.stringify({ compilerOptions: COMPILER, include: ['src/**/*.ts'] }),
    'plugins/app-build/graph/s2-declaration-rules.json': RULES_JSON,
    'src/graph-runner/app-build/s2-declaration-rules.ts': RULES_TS,
    'src/graph-runner/app-build/s2-declaration-rules.test.ts': ROOT_TS(bad),
  };
  for (const [file, body] of Object.entries(files)) { mkdirSync(join(tree, file, '..'), { recursive: true }); writeFileSync(join(tree, file), body); }
  spawnSync('git', ['init', '-q'], { cwd: tree });
  spawnSync('git', ['add', '.'], { cwd: tree });
  mkdirSync(join(tree, 'node_modules'));
  // the cache = a real declaration emit of the non-root module (it keeps the JSON import, as tsc/tsgo emit it)
  const emitConfig = join(scratch, 'tsconfig.emit.json');
  writeFileSync(emitConfig, JSON.stringify({ compilerOptions: { ...COMPILER, noEmit: false, declaration: true, emitDeclarationOnly: true, rootDir: tree, outDir: cache },
    files: [join(tree, 'src/graph-runner/app-build/s2-declaration-rules.ts')] }));
  const emit = spawnSync(process.execPath, [TSC, '-p', emitConfig], { encoding: 'utf8' });
  if (emit.status !== 0) throw new Error(`declaration emit failed: ${emit.stdout}${emit.stderr}`);
  const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
  if (asSource) rmSync(join(cache, 'src/graph-runner/app-build/s2-declaration-rules.d.ts'));
  const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 } as never, ['src/graph-runner/app-build/s2-declaration-rules.test.ts'], policy);
  const run = () => spawnSync(process.execPath, [TSC, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
  return { scratch, tree, cache, ov, run };
}

test('the cached .d.ts keeps the JSON import (why the overlay must place the JSON)', () => {
  const s = scene();
  try {
    const dts = readFileSync(join(s.cache, 'src/graph-runner/app-build/s2-declaration-rules.d.ts'), 'utf8');
    expect(dts).toContain("from '../../../plugins/app-build/graph/s2-declaration-rules.json'");
  } finally { rmSync(s.scratch, { recursive: true, force: true }); }
});

for (const asSource of [false, true]) {
  const how = asSource ? 'served as source (emit-skipped)' : 'served from the .d.ts cache';
  test(`C1 · U1 (#45383 replay) — module ${how}: the overlay places plugins/…/s2-declaration-rules.json → the root typechecks clean`, () => {
    const s = scene(asSource);
    try {
      expect(readFileSync(join(s.ov.dir, 'plugins/app-build/graph/s2-declaration-rules.json'), 'utf8')).toBe(RULES_JSON);
      const r = s.run();
      expect([r.status, r.stdout.trim()]).toEqual([0, '']);
    } finally { rmSync(s.scratch, { recursive: true, force: true }); }
  });

  test(`E1 — module ${how}: a real type error in the root is still RED, and only that one`, () => {
    const s = scene(asSource, true);
    try {
      const r = s.run();
      expect(r.status).toBe(2);
      expect(r.stdout).toContain('TS2322');
      expect(r.stdout).not.toMatch(/TS18046|TS2307|TS7006|TS2339/u); // not the unresolved-JSON noise
    } finally { rmSync(s.scratch, { recursive: true, force: true }); }
  });
}

test('U1 before the fix: the same overlay without the JSON (nothing under plugins/) fails the #45383 way', () => {
  const s = scene(true);
  try {
    rmSync(join(s.ov.dir, 'plugins'), { recursive: true, force: true }); // the overlay as it was before this fix
    const r = s.run();
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("Cannot find module '../../../plugins/app-build/graph/s2-declaration-rules.json'");
  } finally { rmSync(s.scratch, { recursive: true, force: true }); }
});

test('a root outside the scanned prefixes importing a JSON outside them (bare side-effect import too) resolves in the overlay', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-rootjson-'));
  try {
    const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache');
    const files: Record<string, string> = {
      'tsconfig.json': JSON.stringify({ compilerOptions: { ...COMPILER, noUncheckedSideEffectImports: true }, include: ['test/**/*.ts'] }),
      'test/outside-root.test.ts': "import cfg from '../fixtures/outside/config.json';\nimport '../fixtures/outside/side.json';\nconst n: number = cfg.limits.max;\nvoid n;\n",
      'fixtures/outside/config.json': JSON.stringify({ limits: { max: 3 } }),
      'fixtures/outside/side.json': '{}',
    };
    for (const [file, body] of Object.entries(files)) { mkdirSync(join(tree, file, '..'), { recursive: true }); writeFileSync(join(tree, file), body); }
    mkdirSync(cache, { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: tree }); spawnSync('git', ['add', '.'], { cwd: tree });
    mkdirSync(join(tree, 'node_modules'));
    const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
    const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 } as never, ['test/outside-root.test.ts'], policy);
    const r = spawnSync(process.execPath, [TSC, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
    expect([r.status, r.stdout.trim()]).toEqual([0, '']);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('a JSON copy that came with an older cache is replaced by the tree\'s current JSON (a real error against the new shape is RED)', () => {
  const s = scene(true);
  try {
    // the cache carried an old copy (an older main), the tree now has the new shape: catalog maxVisits became a string
    const jsonPath = 'plugins/app-build/graph/s2-declaration-rules.json';
    const next = JSON.parse(RULES_JSON) as { catalog: Record<string, { maxVisits: unknown }> };
    next.catalog['file-plan']!.maxVisits = 'two';
    writeFileSync(join(s.tree, jsonPath), JSON.stringify(next));
    mkdirSync(join(s.cache, 'plugins/app-build/graph'), { recursive: true });
    writeFileSync(join(s.cache, jsonPath), RULES_JSON); // the stale copy in the cache
    const policy = loadTscRadiusPolicy(); policy.dts.dir = join(s.scratch, 'dts2');
    const ov = buildOverlay(s.tree, { dir: s.cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 } as never, ['src/graph-runner/app-build/s2-declaration-rules.test.ts'], policy);
    expect(readFileSync(join(ov.dir, jsonPath), 'utf8')).toBe(JSON.stringify(next));
    const r = spawnSync(process.execPath, [TSC, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('TS2322'); // `const max: number = …maxVisits` against the tree's new string
  } finally { rmSync(s.scratch, { recursive: true, force: true }); }
});

test('a tree with no JSON imports builds the same overlay (git grep with no match is not a failure)', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-nojson-'));
  try {
    const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache');
    mkdirSync(join(tree, 'src'), { recursive: true }); mkdirSync(cache, { recursive: true });
    writeFileSync(join(tree, 'tsconfig.json'), JSON.stringify({ compilerOptions: COMPILER, include: ['src/**/*.ts'] }));
    writeFileSync(join(tree, 'src/a.ts'), 'export const a: string = "x";\n');
    spawnSync('git', ['init', '-q'], { cwd: tree }); spawnSync('git', ['add', '.'], { cwd: tree });
    mkdirSync(join(tree, 'node_modules'));
    const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
    const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 } as never, ['src/a.ts'], policy);
    const r = spawnSync(process.execPath, [TSC, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
    expect([r.status, r.stdout.trim()]).toEqual([0, '']);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('an imported tsconfig resolves in the overlay and remains independent of the source tree', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-config-import-'));
  try {
    const tree = join(scratch, 'tree');
    const cache = join(scratch, 'cache');
    const config = JSON.stringify({ compilerOptions: COMPILER, include: ['src/**/*.ts'] });
    const sharedConfig = '{"compilerOptions":{"strict":true}}';
    mkdirSync(join(tree, 'src'), { recursive: true });
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(tree, 'tsconfig.json'), config);
    writeFileSync(join(tree, 'tsconfig.shared.json'), sharedConfig);
    writeFileSync(join(tree, 'src/a.ts'), "import config from '../tsconfig.shared.json';\nexport const strict: boolean = config.compilerOptions.strict;\n");
    expect(spawnSync('git', ['init', '-q'], { cwd: tree }).status).toBe(0);
    expect(spawnSync('git', ['add', '.'], { cwd: tree }).status).toBe(0);
    mkdirSync(join(tree, 'node_modules'));
    const policy = loadTscRadiusPolicy();
    policy.dts.dir = join(scratch, 'dts');
    const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 }, ['src/a.ts'], policy);
    const result = spawnSync(process.execPath, [TSC, '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
    expect([result.status, result.stdout.trim()]).toEqual([0, '']);
    writeFileSync(join(ov.dir, 'tsconfig.shared.json'), '{}');
    expect(readFileSync(join(tree, 'tsconfig.shared.json'), 'utf8')).toBe('{"compilerOptions":{"strict":true}}');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
