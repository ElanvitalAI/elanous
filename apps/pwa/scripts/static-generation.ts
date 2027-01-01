import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import {
  assertExportedLibghosttyWasm,
  hasWasmMagicHeader,
  isLibghosttyWasmRequired,
  isNextPrerenderFallback,
  LIBGHOSTTY_WASM_FILES,
  publishStaticGeneration,
  validateStaticGeneration,
} from './publish-static-generation';

export function assertValidLibghosttyWasmFile(filePath: string): void {
  if (!existsSync(filePath) || !lstatSync(filePath).isFile()) {
    throw new Error(`invalid libghostty asset: missing regular ghostty-vt.wasm at ${filePath}`);
  }
  const bytes = readFileSync(filePath);
  if (!hasWasmMagicHeader(bytes)) {
    throw new Error(`invalid libghostty asset: ghostty-vt.wasm has invalid WASM magic header at ${filePath}`);
  }
}

function assertValidLibghosttyAssetDir(assetDir: string, label: string): void {
  for (const file of LIBGHOSTTY_WASM_FILES) {
    const fullPath = join(assetDir, file);
    if (!existsSync(fullPath) || !lstatSync(fullPath).isFile()) {
      throw new Error(`invalid libghostty asset directory (${label}): missing regular ${file}`);
    }
    if (file === 'ghostty-vt.wasm') {
      assertValidLibghosttyWasmFile(fullPath);
    } else if (readFileSync(fullPath, 'utf8').trim().length === 0) {
      throw new Error(`invalid libghostty asset directory (${label}): ${file} is empty`);
    }
  }
}

export function stageLibghosttyWasmAssets(
  stagedApp: string,
  env: NodeJS.ProcessEnv = process.env,
): { required: boolean; staged: boolean } {
  const configuredDir = env.ELANOUS_LIBGHOSTTY_WASM_DIR?.trim();
  const stagedPublic = join(stagedApp, 'public');
  if (configuredDir) {
    const resolvedDir = resolve(configuredDir);
    assertValidLibghosttyAssetDir(resolvedDir, `ELANOUS_LIBGHOSTTY_WASM_DIR (${resolvedDir})`);
    mkdirSync(stagedPublic, { recursive: true });
    for (const file of LIBGHOSTTY_WASM_FILES) {
      cpSync(join(resolvedDir, file), join(stagedPublic, file), { force: true });
    }
    return { required: true, staged: true };
  }
  if (env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM === '1') {
    assertValidLibghosttyAssetDir(stagedPublic, `staged public directory (${stagedPublic})`);
    return { required: true, staged: false };
  }
  if (existsSync(join(stagedPublic, 'ghostty-vt.wasm'))) {
    assertValidLibghosttyAssetDir(stagedPublic, `canonical public directory (${stagedPublic})`);
    return { required: true, staged: false };
  }
  return { required: false, staged: false };
}

export function validateStaticExport(candidate: string): void {
  const index = join(candidate, 'index.html');
  if (!existsSync(index) || !lstatSync(index).isFile()) throw new Error(`invalid static export: missing regular index.html in ${candidate}`);
  const assets = join(candidate, '_next');
  if (!existsSync(assets) || !lstatSync(assets).isDirectory() || readdirSync(assets).length === 0) {
    throw new Error(`invalid static export: missing Next.js assets in _next for ${candidate}`);
  }
  // Next.js writes this fallback shell when prerendering the root page throws;
  // it is a build failure, not a publishable export (PWA-APP-ROOT-EXPORT-CRASH).
  if (isNextPrerenderFallback(readFileSync(index, 'utf8'))) {
    throw new Error(`invalid static export: index.html is the Next.js prerender fallback shell (__next_error__) in ${candidate}`);
  }
  const termIndex = join(candidate, 'term', 'index.html');
  if (!existsSync(termIndex) || !lstatSync(termIndex).isFile()) {
    throw new Error(`invalid static export: missing regular term/index.html in ${candidate}`);
  }
  if (isNextPrerenderFallback(readFileSync(termIndex, 'utf8'))) {
    throw new Error(`invalid static export: term/index.html is the Next.js prerender fallback shell (__next_error__) in ${candidate}`);
  }
  if (isLibghosttyWasmRequired(process.env)) {
    assertValidLibghosttyWasmFile(join(candidate, 'ghostty-vt.wasm'));
  }
}

/** Build marker written into every static export (PWA-RUNTIME-LEAN). An
 *  installed package compares its `commit` with src/version/packed-revision.json
 *  to know the packaged PWA is this version's prebuilt output, so `nexus build`
 *  there needs no apps/pwa/node_modules. Keep the name in sync with
 *  src/cli/pwa-build.ts PWA_BUILD_MARKER. */
export const PWA_BUILD_MARKER = 'elanous-pwa-build.json';

/** Commit the build belongs to: the checkout HEAD, or — in an installed
 *  package without git — the packed revision. Empty when neither is known. */
export function resolvePwaBuildCommit(appDir: string): string {
  const repoRoot = resolve(appDir, '../..');
  // An installed package (packed revision, no .git) names its own commit even
  // when its prefix happens to sit inside some other git checkout.
  if (!existsSync(join(repoRoot, '.git'))) {
    try {
      const packed = JSON.parse(readFileSync(join(repoRoot, 'src/version/packed-revision.json'), 'utf8')) as { commit?: unknown };
      if (typeof packed.commit === 'string' && /^[0-9a-f]{40}$/.test(packed.commit)) return packed.commit;
    } catch { /* no packed revision: not an installed package */ }
  }
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: appDir, encoding: 'utf8' });
  const fromGit = head.status === 0 ? head.stdout.trim() : '';
  return /^[0-9a-f]{40}$/.test(fromGit) ? fromGit : '';
}

export function writePwaBuildMarker(outDir: string, commit: string, now: Date = new Date()): void {
  writeFileSync(join(outDir, PWA_BUILD_MARKER), `${JSON.stringify({ commit, builtAt: now.toISOString() })}\n`);
}

/**
 * Installer step (PWA-RUNTIME-LEAN): turn the packaged real-directory out
 * into the `.pwa-generations` symlink layout so later swaps are atomic and no
 * caller has to move the out aside. Never throws — the real directory stays
 * served when adoption is not possible. Returns a one-line `pwa.lean` verdict.
 */
export function adoptPackagedOut(appDir: string): string {
  const out = join(resolve(appDir), 'out');
  try {
    if (!existsSync(out)) return 'pwa.lean adopt=skip reason=out-missing';
    if (lstatSync(out).isSymbolicLink()) return 'pwa.lean adopt=skip reason=already-generation';
    const generation = migrateStoppedOut(out);
    for (const entry of readdirSync(dirname(out))) {
      if (entry.startsWith('.out-legacy-')) rmSync(join(dirname(out), entry), { recursive: true, force: true });
    }
    return `pwa.lean adopt=generation id=${basename(generation)}`;
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 200);
    return `pwa.lean adopt=skip reason=${reason}`;
  }
}

/**
 * Installed package only (PWA-RUNTIME-LEAN fallback): the atomic publisher
 * refuses a real-directory out, which an install leaves when adoption failed.
 * After Next has already succeeded, move that directory aside for the
 * milliseconds of the swap and put it back if publishing fails — the old
 * rail did `mv out out.pre-rail-*` before a minutes-long build instead.
 */
export async function replaceInstalledRealDirOut(appDir: string, publish: () => Promise<unknown>): Promise<void> {
  const out = join(resolve(appDir), 'out');
  if (!existsSync(out) || lstatSync(out).isSymbolicLink()) {
    await publish();
    return;
  }
  const aside = join(resolve(appDir), `.out-pre-lean-${process.pid}-${Date.now()}`);
  renameSync(out, aside);
  try {
    await publish();
  } catch (error) {
    if (!existsSync(out)) renameSync(aside, out);
    throw error;
  }
  rmSync(aside, { recursive: true, force: true });
}

export function resolveNextBuildBin(appDir: string): string {
  return createRequire(join(resolve(appDir), 'package.json')).resolve('next/dist/bin/next');
}

function resolveRepositoryNodeModules(repoRoot: string): string[] {
  const sources: string[] = [];
  // Node checks node_modules beside each parent directory, skipping a
  // directory already named node_modules. This also reaches a sibling such as
  // /project/node_modules from /project/foo/node_modules/a/node_modules/elanous.
  for (let parent = repoRoot; ; parent = dirname(parent)) {
    if (basename(parent) !== 'node_modules') {
      const candidate = join(parent, 'node_modules');
      if (existsSync(candidate) && !sources.includes(candidate)) sources.push(candidate);
    }
    if (parent === dirname(parent)) break;
  }
  return sources;
}

function linkRepositoryNodeModules(repoRoot: string, stagedRepo: string, appNodeModules?: string): void {
  const sources = resolveRepositoryNodeModules(repoRoot);
  if (appNodeModules && existsSync(appNodeModules) && !sources.includes(appNodeModules)) sources.push(appNodeModules);
  if (sources.length === 0) throw new Error(`cannot find node_modules for installed package at ${repoRoot}`);
  if (sources.length === 1) {
    symlinkSync(sources[0]!, join(stagedRepo, 'node_modules'), 'dir');
    return;
  }

  const stagedModules = join(stagedRepo, 'node_modules');
  mkdirSync(stagedModules, { recursive: true });
  // Local package dependencies shadow hoisted dependencies in Node resolution.
  for (const source of sources) {
    for (const name of readdirSync(source)) {
      const sourceEntry = join(source, name);
      const stagedEntry = join(stagedModules, name);
      if (name.startsWith('@') && existsSync(sourceEntry) && lstatSync(sourceEntry).isDirectory()) {
        mkdirSync(stagedEntry, { recursive: true });
        for (const scopedName of readdirSync(sourceEntry)) {
          const scopedSource = join(sourceEntry, scopedName);
          const scopedStaged = join(stagedEntry, scopedName);
          if (!existsSync(scopedStaged)) symlinkSync(scopedSource, scopedStaged, 'dir');
        }
      } else if (!existsSync(stagedEntry)) {
        symlinkSync(sourceEntry, stagedEntry, lstatSync(sourceEntry).isDirectory() ? 'dir' : 'file');
      }
    }
  }
}

/** Stage a repository-owned directory that Next imports across the app/repo boundary. */
export function linkStagedRepoDirectory(repoRoot: string, stagedRepo: string, name: string): string {
  const source = join(repoRoot, name);
  const destination = join(stagedRepo, name);
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(source, destination, 'dir');
  return destination;
}

function stagePolicyDirectory(source: string, destination: string): void {
  if (!existsSync(source)) return;
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const input = join(source, entry.name);
    const output = join(destination, entry.name);
    if (entry.isDirectory()) stagePolicyDirectory(input, output);
    else if (/\.tsx?$/.test(entry.name)) cpSync(input, output, { dereference: true });
    else symlinkSync(input, output, 'file');
  }
}

export function migrateStoppedOut(outDir: string, afterLegacyMoved?: () => void): string {
  const out = resolve(outDir);
  if (!existsSync(out)) {
    const recovered = recoverStoppedMigration(out);
    if (recovered) return recovered;
  }
  if (!existsSync(out) || lstatSync(out).isSymbolicLink()) throw new Error(`migration requires a real out directory: ${out}`);
  const parent = dirname(out);
  const generations = join(parent, '.pwa-generations');
  mkdirSync(generations, { recursive: true });
  const staging = mkdtempSync(join(generations, '.migration-'));
  const generation = join(generations, `generation-${Date.now()}-${process.pid}`);
  const backup = join(parent, `.out-legacy-${process.pid}-${Date.now()}`);
  const link = join(parent, `.out-link-${process.pid}-${Date.now()}`);
  try {
    cpSync(out, staging, { recursive: true, dereference: true });
    validateStaticExport(staging);
    renameSync(staging, generation);
    symlinkSync(relative(parent, generation), link, 'dir');
    renameSync(out, backup);
    afterLegacyMoved?.();
    try {
      renameSync(link, out);
    } catch (error) {
      renameSync(backup, out);
      throw error;
    }
    return generation;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(link, { force: true });
  }
}

function recoverStoppedMigration(out: string): string | undefined {
  const parent = dirname(out);
  if (!existsSync(parent)) return undefined;
  const entries = readdirSync(parent);
  const pendingLinks = entries.filter((entry) => entry.startsWith('.out-link-'));
  for (const name of pendingLinks) {
    const link = join(parent, name);
    try {
      if (!lstatSync(link).isSymbolicLink()) continue;
      const generation = realpathSync(link);
      validateStaticExport(generation);
      renameSync(link, out);
      return generation;
    } catch {
      continue;
    }
  }
  const backups = entries.filter((entry) => entry.startsWith('.out-legacy-')).sort().reverse();
  const backup = backups[0];
  if (backup) renameSync(join(parent, backup), out);
  return undefined;
}

const SCREEN_BUILD_TIMEOUT_MS = 300_000;

export interface StaticBuildTestHooks {
  /** Test seam invoked after staging; production always runs Next.js directly. */
  readonly runBuild?: (appDir: string, stagedRepo: string, stagedApp: string, timeoutMs: number) => number;
}

function isBuildTimeout(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ETIMEDOUT');
}

function clearIncompleteBuild(stagedApp: string): void {
  // A timed-out Next process may have written an export before hanging. Never
  // let a retry publish those bytes as if they belonged to the new attempt.
  rmSync(join(stagedApp, '.next'), { recursive: true, force: true });
  rmSync(join(stagedApp, 'out'), { recursive: true, force: true });
}

export async function runStaticBuild(appDir = resolve(import.meta.dir, '..'), hooks: StaticBuildTestHooks = {}): Promise<void> {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'elanous-pwa-build-'));
  const stagedRepo = join(temporaryRoot, 'repo');
  const stagedApp = join(stagedRepo, 'apps', 'pwa');
  const repoRoot = resolve(appDir, '../..');
  try {
    mkdirSync(dirname(stagedApp), { recursive: true });
    cpSync(appDir, stagedApp, {
      recursive: true,
      filter: (source) => {
        // The installed package itself can live below node_modules. Filter only
        // generated paths inside apps/pwa, not matching ancestor directories.
        const segments = relative(appDir, source).split(sep);
        return !segments.includes('node_modules') && !segments.includes('.next') &&
          segments.at(-1) !== 'out' && !segments.includes('.pwa-generations');
      },
    });
    const wasmStage = stageLibghosttyWasmAssets(stagedApp);
    cpSync(join(repoRoot, 'src'), join(stagedRepo, 'src'), { recursive: true });
    cpSync(join(repoRoot, 'scripts'), join(stagedRepo, 'scripts'), { recursive: true });
    cpSync(join(repoRoot, 'skills', 'omni-crawl'), join(stagedRepo, 'skills', 'omni-crawl'), { recursive: true });
    // Next resolves symlinks to real paths and skips TypeScript transforms under
    // node_modules. Copy repository sources so installed builds compile value
    // imports such as apps/desktop/src/design/live-preview.ts.
    // src/ imports the desktop app's sources (doctor remedy, computer use, design …). A list of single files here broke the
    // 0.4.20 cut, then every fresh web build after #49812, each time src/ named one file more: stage the whole tree.
    // src/kit imports the guardian's graph nodes the same way (graphs/loop-agents/guardian/nodes/codex-mirror.ts).
    for (const directory of ['scenarios', 'plugins', 'apps/desktop/src', 'graphs/loop-agents']) {
      if (!existsSync(join(repoRoot, directory))) continue;
      cpSync(join(repoRoot, directory), join(stagedRepo, directory), { recursive: true, dereference: true });
    }
    // First-run provider selection imports its curated model list from catalog/.
    linkStagedRepoDirectory(repoRoot, stagedRepo, 'catalog');
    // The OpenRouter model picker also imports its Solar profile from docs/.
    linkStagedRepoDirectory(repoRoot, stagedRepo, 'docs/profiles');
    // Policy packs are asset/source inputs; the same tree also contains TypeScript.
    stagePolicyDirectory(join(repoRoot, 'graphs/policies'), join(stagedRepo, 'graphs/policies'));
    // Hand declarations import their tracked JSON schema during type checking.
    linkStagedRepoDirectory(repoRoot, stagedRepo, 'graphs/hands');
    // Data files that src/ imports: the chat's file reader (policies/excel-read.json) and the union spec. Without the folder the type
    // check of the build fails (12-26: no web screen of main for an hour). static-generation.test.ts reads every such import of src/.
    linkStagedRepoDirectory(repoRoot, stagedRepo, 'policies');
    linkStagedRepoDirectory(repoRoot, stagedRepo, 'graphs/_schema');
    const appNodeModules = join(appDir, 'node_modules');
    linkRepositoryNodeModules(repoRoot, stagedRepo, appNodeModules);
    if (existsSync(appNodeModules)) symlinkSync(appNodeModules, join(stagedApp, 'node_modules'), 'dir');
    const installed = !existsSync(join(repoRoot, '.git'));
    const buildCommit = resolvePwaBuildCommit(appDir);
    // Keep git's own short form (pwa-formal-update matches it); an installed
    // package without git uses the packed revision instead of «unknown».
    const buildSha = installed
      ? buildCommit.slice(0, 10)
      : spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: appDir, encoding: 'utf8' }).stdout?.trim() || buildCommit.slice(0, 10);
    let status = 1;
    for (let attempt = 1; attempt <= 2; attempt++) {
      clearIncompleteBuild(stagedApp);
      try {
        if (hooks.runBuild) {
          status = hooks.runBuild(appDir, stagedRepo, stagedApp, SCREEN_BUILD_TIMEOUT_MS);
        } else {
          const result = spawnSync(process.execPath, [resolveNextBuildBin(appDir), 'build'], {
            cwd: stagedApp,
            stdio: 'inherit',
            timeout: SCREEN_BUILD_TIMEOUT_MS,
            // A hard kill makes the five-minute bound hold even when the build ignores SIGTERM.
            killSignal: 'SIGKILL',
            env: {
              ...process.env,
              ...(buildSha ? { ELANOUS_PWA_BUILD_SHA: buildSha } : {}),
              // Installed packages omit the repository's development declarations. An install takes the screen as it is: main checks the types.
              // This folder is deleted below, so nobody reads webpack's cache of it. At HQ, busy, writing it took 306 s of a stopped install (12-25).
              ELANOUS_PWA_NO_BUILD_CACHE: '1',
              ELANOUS_PWA_SKIP_TYPECHECK: installed || process.env.ELANOUS_PWA_INSTALL_BUILD === '1' ? '1' : '0',
            },
          });
          if (result.error) throw result.error;
          status = result.status ?? 1;
        }
      } catch (error) {
        if (!isBuildTimeout(error)) throw error;
        clearIncompleteBuild(stagedApp);
        const reason = `PWA screen build attempt ${attempt} timed out after ${SCREEN_BUILD_TIMEOUT_MS}ms`;
        if (attempt === 1) {
          console.warn(`${reason}; retrying once`);
          continue;
        }
        const message = `${reason}; keeping the previously installed screens`;
        console.error(message);
        throw new Error(message, { cause: error });
      }
      if (status !== 0) throw new Error(`next build failed (${status})`);
      break;
    }
    if (buildCommit && existsSync(join(stagedApp, 'out'))) writePwaBuildMarker(join(stagedApp, 'out'), buildCommit);
    const publish = () => wasmStage.required
      ? publishStaticGeneration(join(stagedApp, 'out'), appDir, {
        validateGeneration: async (generation) => {
          await validateStaticGeneration(generation);
          await assertExportedLibghosttyWasm(generation);
        },
      })
      : publishStaticGeneration(join(stagedApp, 'out'), appDir);
    if (installed) {
      await replaceInstalledRealDirOut(appDir, publish);
    } else {
      await publish();
    }
  } finally {
    await discardStagedCopy(temporaryRoot);
  }
}

/** INSTALL-DOES-NOT-WAIT-FOR-THE-DELETE: an install does not wait for the delete: the screen is in place, and on 12-31 the delete of
 *  its 65,000 files alone took a busy msb1 more than six minutes of the install's thirteen. */
async function discardStagedCopy(root: string): Promise<void> {
  const beside = process.env.ELANOUS_PWA_INSTALL_BUILD === '1' && process.platform !== 'win32' && await new Promise<boolean>((done) => {
    const child = spawn('nice', ['rm', '-rf', root], { detached: true, stdio: 'ignore' });
    child.once('error', () => done(false));
    child.once('spawn', () => { child.unref(); done(true); });
  });
  if (!beside) rmSync(root, { recursive: true, force: true });
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === 'build') await runStaticBuild();
  else if (mode === 'migrate-stopped') {
    const appDir = resolve(import.meta.dir, '..');
    migrateStoppedOut(join(appDir, 'out'));
  } else if (mode === 'adopt-packaged') {
    console.error(adoptPackagedOut(resolve(import.meta.dir, '..')));
  } else throw new Error('usage: static-generation.ts build|migrate-stopped|adopt-packaged');
}
