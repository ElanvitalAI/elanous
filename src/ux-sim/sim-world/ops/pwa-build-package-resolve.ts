import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import ts from '../../../self-implement/lazy-typescript.js';
import { importCandidates } from '../../../self-implement/pwa-import-graph.js';
import type { SimWorldScenario } from '../types.js';

const checkout = resolve(import.meta.dir, '../../../..');
const pwaDir = 'apps/pwa';

export async function npmPackFiles(root: string, cache?: string): Promise<Set<string>> {
  const pack = Bun.spawn(['npm', 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: root,
    env: { ...process.env, ...(cache ? { npm_config_cache: cache } : {}) },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, status] = await Promise.all([new Response(pack.stdout).text(), new Response(pack.stderr).text(), pack.exited]);
  if (status !== 0) throw new Error('npm pack dry-run failed: ' + stderr);
  const [manifest] = JSON.parse(stdout) as [{ files: { path: string }[] }];
  return new Set(manifest.files.map(({ path }) => path));
}

function pwaRoots(root: string, dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir + '/' + entry.name;
    if (entry.isDirectory() && entry.name !== 'test-devices') return pwaRoots(root, path);
    return entry.isFile() && /\.[jt]sx?$/.test(path)
      && !/\.(?:test|spec|browser-test-support)\.[jt]sx?$/.test(path) ? [path] : [];
  });
}

export function pwaPackageGaps(root: string, packed: ReadonlySet<string>) {
  // Resolve in the checkout first so a missing package file can be named,
  // even if the packaged tree would resolve to a different candidate.
  const queue = pwaRoots(root, 'apps/pwa/src');
  const visited = new Set<string>();
  const missing = new Set<string>();
  while (queue.length) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const { importedFiles } = ts.preProcessFile(readFileSync(join(root, file), 'utf8'), true, true);
    for (const { fileName: specifier } of importedFiles) {
      const pwaAlias = specifier.startsWith('@/') && file.startsWith('apps/pwa/');
      if (!pwaAlias && !specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const base = pwaAlias ? 'apps/pwa/src/' + specifier.slice(2)
        : relative(root, resolve(root, dirname(file), specifier));
      const candidates = base.endsWith('.js')
        ? [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base, base.replace(/\.js$/, '.d.ts')]
        : [base, ...importCandidates(base)];
      const target = candidates.find((candidate) => statSync(join(root, candidate), { throwIfNoEntry: false })?.isFile());
      if (!target) {
        missing.add(file + ' → ' + specifier + ' (unresolved)');
        continue;
      }
      if (!packed.has(target)) missing.add(target);
      if (/\.[jt]sx?$/.test(target)) queue.push(target);
    }
  }
  return { visited, missing: [...missing].sort() };
}

function put(root: string, path: string, write: (destination: string) => void): void {
  const destination = join(root, path);
  mkdirSync(dirname(destination), { recursive: true });
  write(destination);
}

async function packageTree(universeRoot: string) {
  const packed = await npmPackFiles(checkout, join(universeRoot, 'npm-cache'));
  const root = join(universeRoot, 'package');
  for (const path of packed) {
    // A prior checkout export is generated output and is ignored by the build.
    if (path.startsWith(pwaDir + '/.pwa-generations/') || path.startsWith(pwaDir + '/out/')) continue;
    put(root, path, (destination) => copyFileSync(join(checkout, path), destination));
  }
  return { packed, root };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PWA-BUILD-PACKAGE-RESOLVE',
    title: 'Build the PWA static export from the npm package files',
    async run(ctx) {
      const { root } = await packageTree(ctx.universeRoot);
      for (const path of ['node_modules', pwaDir + '/node_modules']) {
        const source = join(checkout, path);
        if (existsSync(source)) put(root, path, (destination) => symlinkSync(source, destination, 'dir'));
      }
      // SimKit is network-isolated. Feed Next's font loader the local Geist
      // shipped with Next so the compiler and exporter still run end to end.
      const fromPwa = createRequire(join(root, pwaDir, 'package.json'));
      const geist = fromPwa.resolve('next/dist/next-devtools/server/font/geist-latin.woff2');
      const fontResponse = join(ctx.universeRoot, 'google-fonts.cjs');
      writeFileSync(fontResponse, 'module.exports = ' + JSON.stringify({
        'https://fonts.googleapis.com/css2?family=Geist:wght@100..900&display=swap':
          '/* latin */\n@font-face {\n  font-family: Geist;\n  font-weight: 100 900;\n  src: url(' + geist + ') format("woff2");\n}',
      }));
      const build = Bun.spawn([process.execPath, 'run', '--cwd', pwaDir, 'build'], {
        cwd: root,
        env: { ...process.env, NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fontResponse, NEXT_TELEMETRY_DISABLED: '1' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, status] = await Promise.all([new Response(build.stdout).text(), new Response(build.stderr).text(), build.exited]);
      const buildLog = stdout + stderr;
      const exported = existsSync(join(root, pwaDir, 'out/index.html'));
      ctx.recorder.event('pwa-package.build', { status, exported, moduleNotFound: buildLog.includes('Module not found') });
      if (status !== 0 || !exported || buildLog.includes('Module not found')) return { ok: false, diff: buildLog };
      return { ok: true };
    },
  },
  {
    id: 'PWA-BUILD-PACKAGE-RESOLVE-EDGES',
    title: 'Name an unshipped source file reached via a transitive .js import',
    async run(ctx) {
      const fixture = {
        'package.json': JSON.stringify({ name: 'pwa-pack-fixture', version: '1.0.0', files: [pwaDir, 'shared/entry.ts'] }),
        [pwaDir + '/src/index.ts']: "import '../../../shared/entry';",
        'shared/entry.ts': "export { value } from './extra.js';",
        'shared/extra.ts': "export const value = 'extra';",
      };
      for (const [path, content] of Object.entries(fixture)) {
        put(ctx.universeRoot, path, (destination) => writeFileSync(destination, content));
      }
      const packed = await npmPackFiles(ctx.universeRoot, join(ctx.universeRoot, 'npm-cache'));
      const { missing } = pwaPackageGaps(ctx.universeRoot, packed);
      ctx.recorder.event('pwa-package.missing-files', { missing });
      return JSON.stringify(missing) === '["shared/extra.ts"]' ? { ok: true } : { ok: false, diff: JSON.stringify(missing) };
    },
  },
  {
    id: 'PWA-BUILD-PACKAGE-RESOLVE-EVENT',
    title: 'Walk the PWA imports in a tree materialized from npm pack',
    async run(ctx) {
      const { root, packed } = await packageTree(ctx.universeRoot);
      const { visited, missing } = pwaPackageGaps(root, packed);
      ctx.recorder.event('pwa-package.import-graph', { visited: visited.size, missing });
      if (!visited.has('apps/desktop/src/design/live-preview.ts')) return { ok: false, diff: 'live-preview.ts absent from the import graph' };
      return missing.length ? { ok: false, diff: missing.join('\n') } : { ok: true };
    },
  },
];
