// SIM: a reused .d.ts cache's extra roots shadow stale declarations when imported, but never become program entries on their own.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadTscRadiusPolicy } from '../../src/kit/tsc-radius/live.js';
import * as overlay from './tsc-dts-overlay.js';

const { buildOverlay } = overlay;

const REPO = resolve(import.meta.dir, '../..');

function write(root: string, files: Record<string, string>): void {
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), body);
  }
}

test('overlay assembly exposes only its own runtime entry point', () => {
  expect(Object.keys(overlay)).toEqual(['buildOverlay']);
});

describe('buildOverlay — reuse extra roots', () => {
  test('PWA new exports and package-local dependencies resolve without adding PWA files as roots', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-pwa-'));
    try {
      const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache');
      write(tree, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, types: [], noEmit: true }, include: ['src/**/*.ts'] }),
        'src/a.test.ts': "import { added } from '../apps/pwa/src/dep.js';\nexport const s: string = added;\n",
        'apps/pwa/src/dep.ts': "import { value } from 'pwa-package';\nexport const added = value;\n",
        'apps/pwa/src/unimported.ts': "const n: number = 'not a root';\nexport {};\n",
        'apps/pwa/node_modules/pwa-package/index.d.ts': 'export declare const value: string;\n',
      });
      mkdirSync(cache, { recursive: true });
      spawnSync('git', ['init', '-q'], { cwd: tree });
      spawnSync('git', ['add', 'tsconfig.json', 'src', 'apps/pwa/src'], { cwd: tree });
      mkdirSync(join(tree, 'node_modules'));
      const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
      const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 }, ['src/a.test.ts'], policy);
      const config = JSON.parse(readFileSync(join(ov.dir, ov.config), 'utf8')) as { files: string[] };
      expect(config.files).toEqual(['src/a.test.ts']);
      const tsc = join(REPO, 'node_modules/typescript/bin/tsc');
      const run = () => spawnSync(process.execPath, [tsc, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
      const good = run();
      expect([good.status, good.stdout.trim()]).toEqual([0, '']);
      writeFileSync(join(tree, 'apps/pwa/src/dep.ts'), 'export const added: number = 42;\n');
      const bad = run();
      expect(bad.status).toBe(2);
      expect(bad.stdout).toContain('TS2322');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
  test('desktop imports and package-local dependencies resolve without adding desktop files as roots', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-desktop-'));
    try {
      const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache');
      write(tree, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, types: [], noEmit: true }, include: ['src/**/*.ts'] }),
        'src/a.ts': "import { x } from '../apps/desktop/src/dep.js';\nexport const s: string = x;\n",
        'apps/desktop/src/dep.ts': "import { value } from 'desktop-package';\nexport const x = value;\n",
        'apps/desktop/src/unimported.ts': "const n: number = 'not a root';\nexport {};\n",
      });
      write(tree, { 'apps/desktop/node_modules/desktop-package/index.d.ts': 'export declare const value: string;\n' });
      mkdirSync(cache, { recursive: true });
      spawnSync('git', ['init', '-q'], { cwd: tree });
      spawnSync('git', ['add', 'tsconfig.json', 'src', 'apps/desktop/src'], { cwd: tree });
      mkdirSync(join(tree, 'node_modules'));
      const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
      const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 }, ['src/a.ts'], policy);
      const config = JSON.parse(readFileSync(join(ov.dir, ov.config), 'utf8')) as { files: string[] };
      expect(config.files).toEqual(['src/a.ts']);
      const tsc = join(REPO, 'node_modules/typescript/bin/tsc');
      const run = () => spawnSync(process.execPath, [tsc, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
      const good = run();
      expect([good.status, good.stdout.trim()]).toEqual([0, '']);
      // The imported source must actually be typechecked, not replaced by a stub or omitted.
      writeFileSync(join(tree, 'apps/desktop/src/dep.ts'), 'export const x: number = 42;\n');
      const bad = run();
      expect(bad.status).toBe(2);
      expect(bad.stdout).toContain('TS2322');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
  test('an unimported changed test file is placed but not checked; an imported changed module shadows its stale .d.ts', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-sim-'));
    try {
      const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache', 'main0'); const dtsRoot = join(scratch, 'dts');
      write(tree, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, types: [], noEmit: true }, include: ['src/**/*.ts'] }),
        'src/a.ts': "import { x } from './dep.js';\nexport const s: string = x;\n",
        'src/dep.ts': "export const x: string = 'now a string';\n",
        'src/bad.test.ts': "const n: number = 'not checked unless imported';\nexport {};\n",
        // authored declarations: one inside the extended config's program, one that belongs to another config only
        'src/vendor.d.ts': 'declare const VENDOR: string;\n',
        'types/mirror.d.ts': 'declare namespace NodeJS { interface ProcessEnv { readonly NODE_ENV: string } }\n',
      });
      // the cache was emitted at an older main: dep was a number then
      write(cache, { 'src/dep.d.ts': 'export declare const x: number;\n', 'src/bad.test.d.ts': 'export {};\n' });
      spawnSync('git', ['init', '-q'], { cwd: tree });
      spawnSync('git', ['add', '.'], { cwd: tree });
      mkdirSync(join(tree, 'node_modules'));
      const policy = loadTscRadiusPolicy();
      policy.dts.dir = dtsRoot;
      const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: ['src/dep.ts', 'src/bad.test.ts'], ms: 0 }, ['src/a.ts'], policy);
      const config = JSON.parse(readFileSync(join(ov.dir, ov.config), 'utf8')) as { files: string[]; include: string[] };
      expect(config.files).toEqual(['src/a.ts']);
      expect(config.include).toEqual(['src/vendor.d.ts']);
      expect(existsSync(join(ov.dir, 'src/bad.test.ts'))).toBe(true);
      expect(existsSync(join(ov.dir, 'src/dep.d.ts'))).toBe(false);
      const tsc = join(REPO, 'node_modules/typescript/bin/tsc');
      const r = spawnSync(process.execPath, [tsc, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
      expect([r.status, r.stdout.trim()]).toEqual([0, '']);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  // PREGATE-OVERLAY-TS2307 (#43730 minim5 12-07): tsgo writes no .d.ts for a module with a declaration-emit error (TS4058 in
  // src/definitions/bundle-simulation.ts), the cache still lands, and every root importing that module saw TS2307.
  test('a land module the declaration emit skipped resolves as source and is still checked', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-skipped-'));
    try {
      const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache', 'main0');
      write(tree, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, types: [], noEmit: true }, include: ['src/**/*.ts'] }),
        'src/cli.ts': "import { simulate } from './skipped.js';\nimport { emitted } from './emitted.js';\nexport const s: string = simulate();\nexport const e: string = emitted;\n",
        'src/skipped.ts': "export function simulate(): string { return 'ok'; }\n",
        'src/emitted.ts': "export const emitted: string = 'x';\n",
      });
      // the cache has emitted.d.ts but no skipped.d.ts (declaration-emit error at that main)
      write(cache, { 'src/emitted.d.ts': 'export declare const emitted: string;\n' });
      spawnSync('git', ['init', '-q'], { cwd: tree });
      spawnSync('git', ['add', '.'], { cwd: tree });
      mkdirSync(join(tree, 'node_modules'));
      const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
      const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'emit', extraRoots: [], ms: 0 }, ['src/cli.ts'], policy);
      const config = JSON.parse(readFileSync(join(ov.dir, ov.config), 'utf8')) as { files: string[] };
      expect(config.files).toEqual(['src/cli.ts']);
      expect(existsSync(join(ov.dir, 'src/emitted.ts'))).toBe(false);
      const tsc = join(REPO, 'node_modules/typescript/bin/tsc');
      const run = () => spawnSync(process.execPath, [tsc, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
      const good = run();
      expect([good.status, good.stdout.trim()]).toEqual([0, '']);
      // the placed source is the real file: a type change in it still reaches the root
      writeFileSync(join(tree, 'src/skipped.ts'), 'export function simulate(): number { return 1; }\n');
      const bad = run();
      expect(bad.status).toBe(2);
      expect(bad.stdout).toContain('TS2322');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });

  test('graph and plugin imports resolve as source without adding unrelated files as roots', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tsc-overlay-graphs-'));
    try {
      const tree = join(scratch, 'tree'); const cache = join(scratch, 'cache');
      write(tree, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, types: [], noEmit: true, resolveJsonModule: true }, include: ['src/**/*.ts'] }),
        'tsconfig.gate.json': JSON.stringify({ extends: './tsconfig.json', include: ['src/**/*.ts', 'scripts/**/*.ts', 'test/**/*.ts'] }),
        'src/shared.ts': 'export const shared: string = "ok";\n',
        'src/a.test.ts': "import { x } from '../plugins/view/handlers/render.js';\nimport policy from '../graphs/policies/sample.json';\nexport const s: string = x;\nexport const kind: string = policy.kind;\n",
        'plugins/view/handlers/render.ts': "export { x } from '../../../graphs/nodes/mirror.js';\n",
        'plugins/unimported.ts': "const n: number = 'not a root';\nexport {};\n",
        'graphs/nodes/mirror.ts': "import { shared } from '../../src/shared.js';\nexport const x: string = shared;\n",
        'graphs/policies/sample.json': '{"kind":"mirror"}\n',
        'graphs/unimported.ts': "const n: number = 'not a root';\nexport {};\n",
      });
      write(cache, { 'src/shared.d.ts': 'export declare const shared: string;\n' });
      spawnSync('git', ['init', '-q'], { cwd: tree });
      spawnSync('git', ['add', 'tsconfig.json', 'tsconfig.gate.json', 'src', 'graphs', 'plugins'], { cwd: tree });
      mkdirSync(join(tree, 'node_modules'));
      const policy = loadTscRadiusPolicy(); policy.dts.dir = join(scratch, 'dts');
      const ov = buildOverlay(tree, { dir: cache, main: 'main0', kind: 'reuse', extraRoots: [], ms: 0 }, ['src/a.test.ts'], policy, { extendsConfig: 'tsconfig.gate.json', sourcePrefixes: ['test/'] });
      const config = JSON.parse(readFileSync(join(ov.dir, ov.config), 'utf8')) as { files: string[] };
      expect(config.files).toEqual(['src/a.test.ts']);
      expect(existsSync(join(ov.dir, 'graphs/nodes/mirror.ts'))).toBe(true);
      expect(existsSync(join(ov.dir, 'graphs/policies/sample.json'))).toBe(true);
      const tsc = join(REPO, 'node_modules/typescript/bin/tsc');
      const run = () => spawnSync(process.execPath, [tsc, '--noEmit', '-p', ov.config], { cwd: ov.dir, encoding: 'utf8' });
      const good = run();
      expect([good.status, good.stdout.trim()]).toEqual([0, '']);
      // The imported graphs/ source must actually be typechecked, not replaced by a stub or omitted.
      writeFileSync(join(tree, 'graphs/nodes/mirror.ts'), 'export const x: number = 42;\n');
      const bad = run();
      expect(bad.status).toBe(2);
      expect(bad.stdout).toContain('TS2322');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
});
