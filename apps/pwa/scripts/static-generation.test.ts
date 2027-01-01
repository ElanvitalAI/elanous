import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { runStaticBuild, validateStaticExport } from './static-generation';
import { WASM_MAGIC_HEADER } from './publish-static-generation';
import ts from 'typescript';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function buildFixture(): { root: string; repo: string; appDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'pwa-wasm-build-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  const appDir = join(repo, 'apps', 'pwa');
  for (const directory of ['src', 'scripts', 'skills/omni-crawl', 'scenarios', 'catalog', 'docs/profiles', 'plugins', 'apps/desktop/src/design', 'graphs/policies', 'graphs/hands', 'node_modules']) {
    mkdirSync(join(repo, directory), { recursive: true });
  }
  mkdirSync(appDir, { recursive: true });
  return { root, repo, appDir };
}

const INSTALLED_BUILD_COMMIT = '0123456789abcdef0123456789abcdef01234567';

function stageInstalledBuildCommit(repo: string): void {
  mkdirSync(join(repo, 'src', 'version'), { recursive: true });
  writeFileSync(join(repo, 'src', 'version', 'packed-revision.json'), JSON.stringify({ commit: INSTALLED_BUILD_COMMIT }));
}

function timedOutBuild(): NodeJS.ErrnoException {
  const error = new Error('next build exceeded its deadline') as NodeJS.ErrnoException;
  error.code = 'ETIMEDOUT';
  return error;
}

function writeTestStaticExport(stagedApp: string, label: string): void {
  const out = join(stagedApp, 'out');
  mkdirSync(join(out, '_next'), { recursive: true });
  mkdirSync(join(out, 'term'), { recursive: true });
  writeFileSync(join(out, 'index.html'), `<html>${label}</html>`);
  writeFileSync(join(out, 'term', 'index.html'), `<html>${label}-term</html>`);
  writeFileSync(join(out, '_next', 'asset.js'), label);
}

function writeWasmAssets(directory: string, wasm: Uint8Array = WASM_MAGIC_HEADER): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'ghostty-vt.wasm'), wasm);
  writeFileSync(join(directory, 'LICENSE.ghostty'), 'license\n');
  writeFileSync(join(directory, 'VERSION'), '1.0.0\n');
}

describe('app-only dependency installation', () => {
  test('stages app dependencies for repository imports when no ancestor node_modules exists', async () => {
    const { repo, appDir } = buildFixture();
    rmSync(join(repo, 'node_modules'), { recursive: true });
    const dependency = join(appDir, 'node_modules', 'fixture-package');
    mkdirSync(dependency, { recursive: true });
    writeFileSync(join(dependency, 'index.js'), 'module.exports = 42;\n');
    let invoked = false;
    await runStaticBuild(appDir, {
      runBuild: (_app, stagedRepo, stagedApp) => {
        invoked = true;
        expect(readFileSync(join(stagedRepo, 'node_modules', 'fixture-package', 'index.js'), 'utf8')).toBe('module.exports = 42;\n');
        expect(realpathSync(join(stagedApp, 'node_modules'))).toBe(realpathSync(join(appDir, 'node_modules')));
        writeTestStaticExport(stagedApp, 'app-only');
        return 0;
      },
    });
    expect(invoked).toBe(true);
    expect(readFileSync(join(appDir, 'out', 'term', 'index.html'), 'utf8')).toContain('app-only-term');
  });
});

describe('runStaticBuild timeout recovery', () => {
  test('ends a hung export by 300 seconds, removes its partial files, retries once, and installs the packaged commit', async () => {
    const { repo, appDir } = buildFixture();
    stageInstalledBuildCommit(repo);
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'out', 'index.html'), '<html>old-screens</html>');
    let attempts = 0;
    const notices: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => notices.push(args.map(String).join(' '));
    try {
      await runStaticBuild(appDir, {
        runBuild(_buildAppDir, _stagedRepo, stagedApp, timeoutMs) {
          expect(timeoutMs).toBe(300_000);
          attempts++;
          if (attempts === 1) {
            mkdirSync(join(stagedApp, 'out'), { recursive: true });
            writeFileSync(join(stagedApp, 'out', 'index.html'), '<html>partial-old-build</html>');
            mkdirSync(join(stagedApp, '.next'), { recursive: true });
            writeFileSync(join(stagedApp, '.next', 'partial'), 'stale cache');
            throw timedOutBuild();
          }
          expect(existsSync(join(stagedApp, 'out'))).toBe(false);
          expect(existsSync(join(stagedApp, '.next'))).toBe(false);
          writeTestStaticExport(stagedApp, 'new-screens');
          return 0;
        },
      });
    } finally {
      console.warn = originalWarn;
    }

    expect(attempts).toBe(2);
    expect(readFileSync(join(appDir, 'out', 'index.html'), 'utf8')).toContain('new-screens');
    expect(JSON.parse(readFileSync(join(appDir, 'out', 'elanous-pwa-build.json'), 'utf8')).commit).toBe(INSTALLED_BUILD_COMMIT);
    expect(notices).toContain('PWA screen build attempt 1 timed out after 300000ms; retrying once');
  });

  test('a timeout followed by a nonzero exit does not retry again or publish partial screens', async () => {
    const { repo, appDir } = buildFixture();
    stageInstalledBuildCommit(repo);
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'out', 'index.html'), '<html>old-screens</html>');
    let attempts = 0;
    let stagedAppPath = '';
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      await expect(runStaticBuild(appDir, {
        runBuild(_buildAppDir, _stagedRepo, stagedApp) {
          stagedAppPath = stagedApp;
          attempts++;
          if (attempts === 1) throw timedOutBuild();
          writeTestStaticExport(stagedApp, 'failed-retry');
          return 7;
        },
      })).rejects.toThrow('next build failed (7)');
    } finally {
      console.warn = originalWarn;
    }

    expect(attempts).toBe(2);
    expect(existsSync(stagedAppPath)).toBe(false);
    expect(readFileSync(join(appDir, 'out', 'index.html'), 'utf8')).toBe('<html>old-screens</html>');
  });

  test('when the retry also times out, preserves installed screens and reports why', async () => {
    const { repo, appDir } = buildFixture();
    stageInstalledBuildCommit(repo);
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'out', 'index.html'), '<html>known-good-old-screens</html>');
    let attempts = 0;
    const notices: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => notices.push(args.map(String).join(' '));
    let failure: unknown;
    try {
      await runStaticBuild(appDir, {
        runBuild(_buildAppDir, _stagedRepo, stagedApp, timeoutMs) {
          expect(timeoutMs).toBe(300_000);
          attempts++;
          mkdirSync(join(stagedApp, 'out'), { recursive: true });
          writeFileSync(join(stagedApp, 'out', 'index.html'), '<html>partial-hung-build</html>');
          throw timedOutBuild();
        },
      });
    } catch (error) {
      failure = error;
    } finally {
      console.error = originalError;
    }

    expect(attempts).toBe(2);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('PWA screen build attempt 2 timed out after 300000ms; keeping the previously installed screens');
    expect(notices).toContain('PWA screen build attempt 2 timed out after 300000ms; keeping the previously installed screens');
    expect(readFileSync(join(appDir, 'out', 'index.html'), 'utf8')).toBe('<html>known-good-old-screens</html>');
  });
});

describe('validateStaticExport', () => {
  test('requires a regular terminal route and rejects the terminal prerender fallback shell', () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-term-export-test-'));
    roots.push(root);
    const candidate = join(root, 'candidate');
    mkdirSync(join(candidate, '_next'), { recursive: true });
    writeFileSync(join(candidate, 'index.html'), '<html>ok</html>');
    writeFileSync(join(candidate, '_next', 'asset.js'), 'asset');
    expect(() => validateStaticExport(candidate)).toThrow('term/index.html');
    mkdirSync(join(candidate, 'term'));
    writeFileSync(join(candidate, 'term', 'index.html'), '<html id="__next_error__"></html>');
    expect(() => validateStaticExport(candidate)).toThrow('__next_error__');
  });

  test('validates WASM when required by the environment', () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-wasm-export-test-'));
    roots.push(root);
    const candidate = join(root, 'candidate');
    mkdirSync(join(candidate, '_next'), { recursive: true });
    mkdirSync(join(candidate, 'term'), { recursive: true });
    writeFileSync(join(candidate, 'index.html'), '<html>ok</html>');
    writeFileSync(join(candidate, 'term', 'index.html'), '<html>terminal</html>');
    writeFileSync(join(candidate, '_next', 'asset.js'), 'asset');
    const previous = process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM;
    try {
      process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM = '1';
      expect(() => validateStaticExport(candidate)).toThrow('ghostty-vt.wasm');
      writeFileSync(join(candidate, 'ghostty-vt.wasm'), new Uint8Array([1, 2, 3]));
      expect(() => validateStaticExport(candidate)).toThrow('invalid WASM magic header');
      writeFileSync(join(candidate, 'ghostty-vt.wasm'), WASM_MAGIC_HEADER);
      expect(() => validateStaticExport(candidate)).not.toThrow();
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM;
      else process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM = previous;
    }
  });

  test('accepts a real exported shell and rejects the Next.js prerender fallback shell', () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-validate-export-test-'));
    roots.push(root);
    const good = join(root, 'good');
    mkdirSync(join(good, '_next'), { recursive: true });
    mkdirSync(join(good, 'term'), { recursive: true });
    writeFileSync(join(good, 'index.html'), '<html lang="en"><body>chat</body></html>');
    writeFileSync(join(good, 'term', 'index.html'), '<html>terminal</html>');
    writeFileSync(join(good, '_next', 'asset.js'), 'fixture');
    expect(() => validateStaticExport(good)).not.toThrow();

    const fallback = join(root, 'fallback');
    mkdirSync(join(fallback, '_next'), { recursive: true });
    mkdirSync(join(fallback, 'term'), { recursive: true });
    writeFileSync(join(fallback, 'index.html'), '<html id="__next_error__"><head></head><body></body></html>');
    writeFileSync(join(fallback, 'term', 'index.html'), '<html>terminal</html>');
    writeFileSync(join(fallback, '_next', 'asset.js'), 'fixture');
    expect(() => validateStaticExport(fallback)).toThrow('__next_error__');
  });
});

test('only the installed build tells Next to skip type checking', async () => {
  const { repo, appDir } = buildFixture();
  const nextBin = join(repo, 'node_modules', 'next', 'dist', 'bin');
  mkdirSync(nextBin, { recursive: true });
  cpSync(join(import.meta.dir, '..', 'next.config.ts'), join(appDir, 'next.config.ts'));
  // Replace the external Next executable, but load the real staged config with
  // the environment passed by runStaticBuild.
  writeFileSync(join(nextBin, 'next.js'), `
    const { default: config } = await import(process.cwd() + '/next.config.ts');
    import { mkdirSync, writeFileSync } from 'node:fs';
    mkdirSync('out/_next', { recursive: true });
    mkdirSync('out/term');
    writeFileSync('out/_next/fixture.js', process.cwd());
    writeFileSync('out/term/index.html', '<html>term</html>');
    writeFileSync('out/index.html', '<html>' + (config.typescript?.ignoreBuildErrors === true) + '</html>');
  `);
  const key = 'ELANOUS_PWA_SKIP_TYPECHECK';
  const previous = process.env[key];
  try {
    delete process.env[key];
    await runStaticBuild(appDir);
    expect(readFileSync(join(appDir, 'out/index.html'), 'utf8')).toBe('<html>true</html>');

    writeFileSync(join(repo, '.git'), 'gitdir: fixture');
    process.env[key] = '1';
    await runStaticBuild(appDir);
    expect(readFileSync(join(appDir, 'out/index.html'), 'utf8')).toBe('<html>false</html>');

    process.env.ELANOUS_PWA_INSTALL_BUILD = '1';
    await runStaticBuild(appDir);
    expect(readFileSync(join(appDir, 'out/index.html'), 'utf8')).toBe('<html>true</html>');
    // INSTALL-DOES-NOT-WAIT-FOR-THE-DELETE: an install does not wait for the delete of the staged copy, but it still goes.
    const staged = readFileSync(join(appDir, 'out/_next/fixture.js'), 'utf8');
    expect(staged).toContain('elanous-pwa-build-');
    for (let i = 0; i < 200 && existsSync(staged); i++) await Bun.sleep(50); // wait-reason: the delete runs in a program of its own
    expect(existsSync(staged)).toBe(false);
  } finally {
    delete process.env.ELANOUS_PWA_INSTALL_BUILD;
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

test('the staged build tells Next to keep no cache: its folder is deleted at the end', async () => {
  const { repo, appDir } = buildFixture();
  const nextBin = join(repo, 'node_modules', 'next', 'dist', 'bin');
  mkdirSync(nextBin, { recursive: true });
  cpSync(join(import.meta.dir, '..', 'next.config.ts'), join(appDir, 'next.config.ts'));
  writeFileSync(join(nextBin, 'next.js'), `
    const { default: config } = await import(process.cwd() + '/next.config.ts');
    import { mkdirSync, writeFileSync } from 'node:fs';
    const given = config.webpack({ cache: { type: 'filesystem' }, module: { rules: [] }, resolve: {} });
    mkdirSync('out/_next', { recursive: true });
    mkdirSync('out/term');
    writeFileSync('out/_next/fixture.js', 'asset');
    writeFileSync('out/term/index.html', '<html>term</html>');
    writeFileSync('out/index.html', '<html>' + JSON.stringify(given.cache) + '</html>');
  `);
  await runStaticBuild(appDir);
  expect(readFileSync(join(appDir, 'out/index.html'), 'utf8')).toBe('<html>false</html>');
});

describe('PWA staged repository inputs', () => {
  test('fails the build when Next exits zero with a root prerender error shell', async () => {
    const { appDir } = buildFixture();
    const runBuild = (_sourceApp: string, _stagedRepo: string, stagedApp: string) => {
      const out = join(stagedApp, 'out');
      mkdirSync(join(out, '_next'), { recursive: true });
      mkdirSync(join(out, 'term'), { recursive: true });
      writeFileSync(join(out, 'index.html'), '<html id="__next_error__"></html>');
      writeFileSync(join(out, 'term', 'index.html'), '<html>terminal</html>');
      writeFileSync(join(out, '_next', 'asset.js'), 'fixture');
      return 0;
    };
    await expect(runStaticBuild(appDir, { runBuild })).rejects.toThrow('__next_error__');
    expect(existsSync(join(appDir, 'out'))).toBe(false);
  });

  test('runStaticBuild stages plugin TypeScript imports, catalog and profiles before invoking Next', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-stage-inputs-test-'));
    roots.push(root);
    const repo = join(root, 'checkout');
    const appDir = join(repo, 'apps', 'pwa');
    const expectedLinks = ['catalog', 'docs/profiles', 'graphs/hands', 'policies', 'graphs/_schema'];
    const expectedCopies = ['scenarios', 'plugins', 'apps/desktop/src', 'apps/desktop/src/design', 'graphs/policies', 'graphs/loop-agents'];
    for (const path of [...expectedLinks, ...expectedCopies, 'src', 'scripts', 'skills/omni-crawl', 'catalog/models/openrouter']) {
      mkdirSync(join(repo, path), { recursive: true });
    }
    mkdirSync(appDir, { recursive: true });
    mkdirSync(join(repo, 'node_modules', 'stage-fixture-package'), { recursive: true });

    const consumer = 'src/graph-runner/capability-providers/upstage-solar-decide.ts';
    mkdirSync(join(repo, 'src/graph-runner/capability-providers'), { recursive: true });
    mkdirSync(join(repo, 'plugins/upstage-solar-decide'), { recursive: true });
    writeFileSync(join(repo, consumer), "export { SOLAR_DECIDE } from '../../../plugins/upstage-solar-decide/plugin.js';\n");
    writeFileSync(join(repo, 'plugins/upstage-solar-decide/plugin.ts'), "export const SOLAR_DECIDE = 'synthetic';\n");

    mkdirSync(join(repo, 'graphs/hands'), { recursive: true });
    writeFileSync(join(repo, 'graphs/hands/hand.schema.json'), '{"type":"object"}');
    mkdirSync(join(repo, 'src/kit/hand'), { recursive: true });

    // A page's policy-pack import (SplitPanes.tsx → graphs/policies/els-pane-split.yaml) resolves from the staged app.
    writeFileSync(join(repo, 'graphs/policies/pane-fixture.yaml'), 'version: 1\n');
    writeFileSync(join(repo, 'graphs/policies/pane-fixture.ts'), 'export const version = 1;\n');
    writeFileSync(join(repo, 'graphs/hands/hand.schema.json'), '{"type":"object"}\n');
    // src/platform/win-node-install.ts imports the desktop doctor-remedy catalog (0.4.20 prepare stop · #47903).
    mkdirSync(join(repo, 'src/platform'), { recursive: true });
    writeFileSync(join(repo, 'src/platform/win-node-install.ts'), "export { findPartSync } from '../../apps/desktop/src/doctor-remedy.js';\n");
    writeFileSync(join(repo, 'apps/desktop/src/doctor-remedy.ts'), 'export const findPartSync = () => null;\n');
    // Any other desktop source src/ names must be there too, with what it imports (#49812 · every fresh web build stopped for six hours).
    writeFileSync(join(repo, 'src/platform/screen.ts'), "export type { Frame } from '../../apps/desktop/src/screen-ledger.js';\n");
    writeFileSync(join(repo, 'apps/desktop/src/screen-ledger.ts'), "export type { Frame } from './screen-frame.js';\n");
    writeFileSync(join(repo, 'apps/desktop/src/screen-frame.ts'), 'export interface Frame { hash: string }\n');
    const pageImport = '../../../../../graphs/policies/pane-fixture.yaml';
    const pageDir = 'src/components/terminal';

    let inspected = false;
    await runStaticBuild(appDir, {
      runBuild: (_sourceApp, stagedRepo, stagedApp) => {
        const policyAsset = join(stagedApp, pageDir, pageImport);
        expect(lstatSync(policyAsset).isSymbolicLink()).toBe(true);
        expect(readFileSync(policyAsset, 'utf8')).toBe('version: 1\n');
        expect(lstatSync(join(stagedRepo, 'graphs/policies/pane-fixture.ts')).isFile()).toBe(true);
        const handSchema = ts.resolveModuleName('../../../graphs/hands/hand.schema.json',
          join(stagedRepo, 'src/kit/hand/declaration.ts'),
          { moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true }, ts.sys).resolvedModule;
        expect(handSchema?.resolvedFileName).toBe(join(stagedRepo, 'graphs/hands/hand.schema.json'));
        expect(readFileSync(join(stagedRepo, 'src/kit/hand/../../../graphs/hands/hand.schema.json'), 'utf8')).toBe('{"type":"object"}\n');
        expect(realpathSync(join(stagedRepo, 'node_modules', 'stage-fixture-package')))
          .toBe(realpathSync(join(repo, 'node_modules', 'stage-fixture-package')));
        for (const path of expectedLinks) {
          const staged = join(stagedRepo, path);
          expect(lstatSync(staged).isSymbolicLink()).toBe(true);
          expect(realpathSync(staged)).toBe(realpathSync(join(repo, path)));
        }
        for (const path of expectedCopies) {
          expect(lstatSync(join(stagedRepo, path)).isDirectory()).toBe(true);
        }
        expect(existsSync(join(stagedRepo, 'catalog/models/openrouter'))).toBe(true);
        const remedy = ts.resolveModuleName('../../apps/desktop/src/doctor-remedy.js',
          join(stagedRepo, 'src/platform/win-node-install.ts'), { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys).resolvedModule;
        expect(remedy?.resolvedFileName).toBe(join(stagedRepo, 'apps/desktop/src/doctor-remedy.ts'));
        const program = ts.createProgram([join(stagedRepo, 'src/platform/screen.ts')],
          { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, noEmit: true, types: [], noLib: true });
        expect(program.getSemanticDiagnostics().map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
        const resolved = ts.resolveModuleName('../../../plugins/upstage-solar-decide/plugin.js',
          join(stagedRepo, consumer), { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys).resolvedModule;
        expect(resolved?.resolvedFileName).toBe(join(stagedRepo, 'plugins/upstage-solar-decide/plugin.ts'));
        expect(existsSync(join(stagedRepo, 'plugins/upstage-solar-decide/plugin.js'))).toBe(false);
        const out = join(stagedApp, 'out');
        mkdirSync(join(out, '_next'), { recursive: true });
        mkdirSync(join(out, 'term'), { recursive: true });
        writeFileSync(join(out, 'index.html'), '<html>fixture</html>');
        writeFileSync(join(out, 'term', 'index.html'), '<html>terminal</html>');
        writeFileSync(join(out, '_next', 'asset.js'), 'fixture');
        inspected = true;
        return 0;
      },
    });
    expect(inspected).toBe(true);
    expect(existsSync(join(appDir, 'out', 'index.html'))).toBe(true);
  });

  // 12-26: src/boot/daemon-tools/read-excel.ts named policies/excel-read.json, the folder was not staged, and main had no web screen for an hour.
  test('every data file that src/ imports from another folder of this repository is staged', async () => {
    const repo = resolve(import.meta.dir, '../../..');
    const missing: string[] = [];
    let seen = 0;
    await expect(runStaticBuild(join(repo, 'apps/pwa'), {
      runBuild: (_sourceApp, stagedRepo) => {
        for (const file of new Bun.Glob('src/**/*.ts').scanSync({ cwd: repo })) {
          if (/\.test\.ts$|^src\/ux-sim\//.test(file)) continue;
          for (const [, path] of readFileSync(join(repo, file), 'utf8').matchAll(/^import .* from '((?:\.\.\/)+[^']+\.json)'/gm)) {
            const target = relative(repo, resolve(repo, dirname(file), path!));
            if (target.startsWith('src/') || !existsSync(join(repo, target))) continue;
            seen++;
            if (!existsSync(join(stagedRepo, target))) missing.push(`${file} -> ${target}`);
          }
        }
        return 1; // stop here: Next itself is not run
      },
    })).rejects.toThrow('next build failed');
    expect(seen).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  }, 120_000);

  for (const nesting of ['direct', 'nested'] as const) test(`runStaticBuild stages an npm-installed app with ${nesting} parent dependencies`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-installed-stage-test-'));
    roots.push(root);
    const project = join(root, 'project');
    const parent = nesting === 'direct' ? project : join(project, 'foo');
    const repo = join(parent, 'node_modules', 'parent', 'node_modules', 'elanous');
    const appDir = join(repo, 'apps', 'pwa');
    for (const path of [
      'src', 'scripts', 'skills/omni-crawl', 'scenarios', 'catalog/models/openrouter',
      'docs/profiles', 'plugins/graph-instance-view', 'apps/desktop/src/design', 'graphs/policies',
      'apps/pwa/node_modules',
    ]) mkdirSync(join(repo, path), { recursive: true });
    mkdirSync(join(project, 'node_modules', 'yaml'), { recursive: true });
    mkdirSync(join(parent, 'node_modules', 'react'), { recursive: true });
    mkdirSync(join(repo, 'node_modules', 'package-local'), { recursive: true });
    mkdirSync(join(appDir, 'node_modules', '@types', 'pwa-only'), { recursive: true });
    writeFileSync(join(appDir, 'package.json'), '{"name":"@elanous/pwa"}');
    writeFileSync(join(appDir, 'page.tsx'), 'export default function Page() {}');

    let inspected = false;
    await runStaticBuild(appDir, {
      runBuild: (_sourceApp, stagedRepo, stagedApp) => {
        expect(existsSync(join(stagedApp, 'package.json'))).toBe(true);
        expect(existsSync(join(stagedApp, 'page.tsx'))).toBe(true);
        expect(lstatSync(join(stagedRepo, 'node_modules')).isDirectory()).toBe(true);
        expect(readlinkSync(join(stagedRepo, 'node_modules', 'yaml'))).toBe(join(project, 'node_modules', 'yaml'));
        expect(readlinkSync(join(stagedRepo, 'node_modules', 'react'))).toBe(join(parent, 'node_modules', 'react'));
        expect(readlinkSync(join(stagedRepo, 'node_modules', 'package-local'))).toBe(join(repo, 'node_modules', 'package-local'));
        expect(readlinkSync(join(stagedRepo, 'node_modules', '@types', 'pwa-only'))).toBe(join(appDir, 'node_modules', '@types', 'pwa-only'));
        expect(lstatSync(join(stagedApp, 'node_modules')).isSymbolicLink()).toBe(true);
        mkdirSync(join(stagedApp, 'out', '_next'), { recursive: true });
        mkdirSync(join(stagedApp, 'out', 'term'), { recursive: true });
        writeFileSync(join(stagedApp, 'out', 'index.html'), '<html>fixture</html>');
        writeFileSync(join(stagedApp, 'out', 'term', 'index.html'), '<html>terminal</html>');
        writeFileSync(join(stagedApp, 'out', '_next', 'asset.js'), 'fixture');
        inspected = true;
        return 0;
      },
    });
    expect(inspected).toBe(true);
    expect(existsSync(join(appDir, 'out', 'index.html'))).toBe(true);
  });
});

async function withWasmEnv(
  next: { dir?: string; require?: string },
  fn: () => Promise<void>,
): Promise<void> {
  const prevDir = process.env.ELANOUS_LIBGHOSTTY_WASM_DIR;
  const prevReq = process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM;
  try {
    if (next.dir === undefined) delete process.env.ELANOUS_LIBGHOSTTY_WASM_DIR;
    else process.env.ELANOUS_LIBGHOSTTY_WASM_DIR = next.dir;
    if (next.require === undefined) delete process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM;
    else process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM = next.require;
    await fn();
  } finally {
    if (prevDir === undefined) delete process.env.ELANOUS_LIBGHOSTTY_WASM_DIR;
    else process.env.ELANOUS_LIBGHOSTTY_WASM_DIR = prevDir;
    if (prevReq === undefined) delete process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM;
    else process.env.ELANOUS_REQUIRE_LIBGHOSTTY_WASM = prevReq;
  }
}

function writeMinimalExport(stagedApp: string): string {
  const out = join(stagedApp, 'out');
  mkdirSync(join(out, '_next'), { recursive: true });
  mkdirSync(join(out, 'term'), { recursive: true });
  writeFileSync(join(out, 'index.html'), '<html>ok</html>');
  writeFileSync(join(out, 'term', 'index.html'), '<html>term</html>');
  writeFileSync(join(out, '_next', 'asset.js'), 'asset');
  return out;
}

describe('libghostty WASM staging and export validation', () => {
  test('ELANOUS_LIBGHOSTTY_WASM_DIR stages all assets and publishes validated WASM', async () => {
    const { root, appDir } = buildFixture();
    const wasmDir = join(root, 'wasm');
    writeWasmAssets(wasmDir);
    mkdirSync(join(appDir, 'public'), { recursive: true });
    writeFileSync(join(appDir, 'public', 'untouched.txt'), 'canonical');

    let sawLicense = false;
    let sawVersion = false;
    await withWasmEnv({ dir: wasmDir }, async () => {
      await runStaticBuild(appDir, {
        runBuild: (_app, _repo, stagedApp) => {
          const stagedPublic = join(stagedApp, 'public');
          expect(existsSync(join(stagedPublic, 'ghostty-vt.wasm'))).toBe(true);
          sawLicense = readFileSync(join(stagedPublic, 'LICENSE.ghostty'), 'utf8') === 'license\n';
          sawVersion = readFileSync(join(stagedPublic, 'VERSION'), 'utf8') === '1.0.0\n';
          const out = writeMinimalExport(stagedApp);
          cpSync(stagedPublic, out, { recursive: true });
          return 0;
        },
      });
    });

    expect(sawLicense).toBe(true);
    expect(sawVersion).toBe(true);
    expect(readFileSync(join(appDir, 'public', 'untouched.txt'), 'utf8')).toBe('canonical');
    expect(existsSync(join(appDir, 'public', 'ghostty-vt.wasm'))).toBe(false);
    expect(readFileSync(join(appDir, 'out', 'ghostty-vt.wasm'))).toEqual(Buffer.from(WASM_MAGIC_HEADER));
  });

  test('ELANOUS_LIBGHOSTTY_WASM_DIR fails closed before runBuild on missing LICENSE, empty VERSION, or bad magic', async () => {
    const { root, appDir } = buildFixture();
    const wasmDir = join(root, 'wasm');
    let invoked = false;
    const runBuild = () => {
      invoked = true;
      return 0;
    };

    await withWasmEnv({ dir: wasmDir }, async () => {
      writeWasmAssets(wasmDir);
      rmSync(join(wasmDir, 'LICENSE.ghostty'));
      await expect(runStaticBuild(appDir, { runBuild })).rejects.toThrow('LICENSE.ghostty');
      expect(invoked).toBe(false);

      writeWasmAssets(wasmDir);
      writeFileSync(join(wasmDir, 'VERSION'), '   \n');
      await expect(runStaticBuild(appDir, { runBuild })).rejects.toThrow('VERSION is empty');
      expect(invoked).toBe(false);

      writeWasmAssets(wasmDir, new Uint8Array([1, 2, 3]));
      await expect(runStaticBuild(appDir, { runBuild })).rejects.toThrow('invalid WASM magic header');
      expect(invoked).toBe(false);
    });
  });

  test('ELANOUS_LIBGHOSTTY_WASM_DIR fails closed on missing or corrupted exported WASM without publishing out', async () => {
    const { root, appDir } = buildFixture();
    const wasmDir = join(root, 'wasm');
    writeWasmAssets(wasmDir);

    await withWasmEnv({ dir: wasmDir }, async () => {
      await expect(runStaticBuild(appDir, {
        runBuild: (_app, _repo, stagedApp) => {
          writeMinimalExport(stagedApp);
          return 0;
        },
      })).rejects.toThrow('ghostty-vt.wasm');
      expect(existsSync(join(appDir, 'out'))).toBe(false);

      await expect(runStaticBuild(appDir, {
        runBuild: (_app, _repo, stagedApp) => {
          const out = writeMinimalExport(stagedApp);
          writeFileSync(join(out, 'ghostty-vt.wasm'), new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
          return 0;
        },
      })).rejects.toThrow('invalid WASM magic header');
      expect(existsSync(join(appDir, 'out'))).toBe(false);
    });
  });

  test('canonical public/ghostty-vt.wasm requires all 3 files and validates exported WASM on publish', async () => {
    const { appDir } = buildFixture();
    const publicDir = join(appDir, 'public');
    writeWasmAssets(publicDir);
    rmSync(join(publicDir, 'VERSION'));

    let invoked = false;
    await withWasmEnv({}, async () => {
      await expect(runStaticBuild(appDir, {
        runBuild: () => {
          invoked = true;
          return 0;
        },
      })).rejects.toThrow('VERSION');
      expect(invoked).toBe(false);

      writeWasmAssets(publicDir, new Uint8Array([1, 2, 3]));
      await expect(runStaticBuild(appDir, {
        runBuild: () => {
          invoked = true;
          return 0;
        },
      })).rejects.toThrow('invalid WASM magic header');
      expect(invoked).toBe(false);

      writeWasmAssets(publicDir);
      await expect(runStaticBuild(appDir, {
        runBuild: (_app, _repo, stagedApp) => {
          writeMinimalExport(stagedApp);
          return 0;
        },
      })).rejects.toThrow('ghostty-vt.wasm');
      expect(existsSync(join(appDir, 'out'))).toBe(false);

      await runStaticBuild(appDir, {
        runBuild: (_app, _repo, stagedApp) => {
          const out = writeMinimalExport(stagedApp);
          cpSync(join(stagedApp, 'public'), out, { recursive: true });
          return 0;
        },
      });
    });

    expect(readFileSync(join(appDir, 'out', 'ghostty-vt.wasm'))).toEqual(Buffer.from(WASM_MAGIC_HEADER));
  });

  test('ELANOUS_REQUIRE_LIBGHOSTTY_WASM=1 without ELANOUS_LIBGHOSTTY_WASM_DIR rejects when public/ lacks assets', async () => {
    const { appDir } = buildFixture();
    let invoked = false;

    await withWasmEnv({ require: '1' }, async () => {
      await expect(runStaticBuild(appDir, {
        runBuild: () => {
          invoked = true;
          return 0;
        },
      })).rejects.toThrow('ghostty-vt.wasm');
      expect(invoked).toBe(false);
    });
  });
});
