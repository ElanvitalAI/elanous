// Scratch declaration overlay shared by land preflight and the changed-file typecheck gate.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import type { TscRadiusPolicy } from '../../src/kit/tsc-radius/index.js';
import { expandHome } from '../../src/kit/tsc-radius/live.js';
import { overlayJsonImports } from '../../src/kit/tsc-radius/overlay-json-import.js';
import type { Dts } from './tsc-dts-cache.js';
import { git } from './tsc-radius-process.js';

export interface OverlayOptions {
  extendsConfig?: string;
  sourcePrefixes?: readonly string[];
  extraInclude?: readonly string[];
}

export interface Overlay {
  dir: string;
  config: string;
}

/**
 * A scratch tree: the cached .d.ts (hardlinked), the tree's non-TS files and authored .d.ts (json/asset imports and ambient types still
 * resolve), the source of every root (its stale .d.ts removed), tsconfig*.json, node_modules → the tree's. Paths inside = tree paths.
 */
export function buildOverlay(tree: string, dts: Dts, roots: readonly string[], policy: TscRadiusPolicy,
  opts: OverlayOptions = {}): Overlay {
  const dir = join(expandHome(policy.dts.dir), `overlay-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const cp = spawnSync('cp', ['-al', `${dts.dir}/.`, dir]);
  if (cp.status !== 0) spawnSync('cp', ['-a', `${dts.dir}/.`, dir]);
  // Desktop, PWA, graphs, and plugins are outside the land declaration program, but gate roots (including tests) can import them.
  // Preserve their sources and package-local dependencies without making them extra program entries.
  const sourcePrefixes = [...(opts.sourcePrefixes ?? []), 'apps/desktop/', 'apps/pwa/', 'graphs/', 'plugins/'];
  const tracked = git(tree, ['ls-files', '--', ...policy.radius.landRootPrefixes, 'types', ...sourcePrefixes]).split('\n').filter(Boolean);
  const authored: string[] = [];
  const place = (file: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); rmSync(join(dir, file), { force: true }); try { linkSync(join(tree, file), join(dir, file)); } catch { copyFileSync(join(tree, file), join(dir, file)); } };
  for (const file of tracked) {
    if (!existsSync(join(tree, file))) continue;
    if (file.endsWith('.d.ts')) { authored.push(file); place(file); }
    // Outside the cached program (test/ for the gate): every file stays SOURCE, so imports from roots still resolve.
    else if (!/\.tsx?$/.test(file) || sourcePrefixes.some((x) => file.startsWith(x))) place(file);
    // A land module the declaration emit skipped (tsgo writes no .d.ts on a declaration-emit error such as TS4058) stays SOURCE:
    // without it every importing root failed TS2307 (PREGATE-OVERLAY-TS2307 · #43730 src/definitions/bundle-simulation.ts).
    else if (!existsSync(join(dts.dir, file.replace(/\.tsx?$/, '.d.ts')))) place(file);
  }
  // PREGATE-TSC-OVERLAY-JSON-IMPORT: a cached .d.ts keeps its relative JSON import (src/graph-runner/app-build/
  // s2-declaration-rules.d.ts → plugins/…/s2-declaration-rules.json). Place every JSON a placed or cached module imports, wherever
  // it lives, so `typeof <json>` resolves as in the full tsc (it was `any` → 16 false diagnostics on clean PRs · #45383).
  // git grep exits 1 when nothing matches — that is «no JSON imports», not a failure
  const sources = [...new Set([...roots, ...dts.extraRoots])].filter((f) => existsSync(join(tree, f)));
  const scanned = (() => { try { return git(tree, ['grep', '-l', '-E', '\\.json[\'"]', '--', ...policy.radius.landRootPrefixes, 'types', ...sourcePrefixes]); } catch { return ''; } })()
    .split('\n').filter(Boolean);
  // the program's roots (and a reused cache's extra roots) are read too — a root outside the scanned prefixes imports JSON as well
  const importers = [...new Set([...scanned, ...sources])];
  // always the TREE's JSON: a copy that came with the cache (an older main) is replaced, never trusted
  for (const json of overlayJsonImports(importers, (f) => { try { return readFileSync(join(tree, f), 'utf8'); } catch { return null; } })) {
    if (existsSync(join(tree, json))) place(json);
  }
  for (const file of sources) { place(file); rmSync(join(dir, file.replace(/\.tsx?$/, '.d.ts')), { force: true }); }
  // Only the ROOTS are program entries. A reused cache's extra roots (land files changed since its main) are placed as source so an
  // import resolves to the .ts instead of the stale .d.ts, but they join the program only when something imports them — listing
  // them made every changed test file a root of the PWA env pass (Next's ProcessEnv: 62 false TS2345, #42590 aws2 12-04).
  const entries = [...new Set(roots)].filter((f) => existsSync(join(tree, f)));
  for (const name of readdirSync(tree)) {
    if (!/^tsconfig[^/]*\.json$/.test(name)) continue;
    const destination = join(dir, name);
    // An imported config may already be hardlinked to the source tree.
    rmSync(destination, { force: true });
    copyFileSync(join(tree, name), destination);
  }
  symlinkSync(join(tree, 'node_modules'), join(dir, 'node_modules'));
  for (const app of ['desktop', 'pwa']) {
    const appModules = join(tree, `apps/${app}/node_modules`);
    if (existsSync(appModules)) {
      mkdirSync(join(dir, `apps/${app}`), { recursive: true });
      symlinkSync(appModules, join(dir, `apps/${app}/node_modules`));
    }
  }
  // An authored .d.ts joins the overlay only when the extended config's own program has it: types/next-process-env-mirror.d.ts
  // belongs to tsconfig.pwa-env.json alone, and in the root pass it made NODE_ENV required (62 false TS2345 on a test root, #42590).
  const extendsConfig = opts.extendsConfig ?? policy.radius.landConfig;
  const inProgram = configProgramFiles(tree, extendsConfig);
  const included = inProgram ? authored.filter((f) => inProgram.has(f)) : authored;
  writeFileSync(join(dir, 'tsconfig.overlay.json'), `${JSON.stringify({ extends: `./${extendsConfig}`, include: [...included, ...(opts.extraInclude ?? [])], files: entries }, null, 2)}\n`);
  return { dir, config: 'tsconfig.overlay.json' };
}

/** Tree-relative files of `config`'s program (include/exclude/extends resolved by TypeScript). null = unreadable → caller keeps all. */
function configProgramFiles(tree: string, config: string): Set<string> | null {
  try {
    const read = ts.readConfigFile(join(tree, config), ts.sys.readFile);
    if (read.error) return null;
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, tree, undefined, join(tree, config));
    return new Set(parsed.fileNames.map((f) => relative(tree, f).split('\\').join('/')));
  } catch { return null; }
}
