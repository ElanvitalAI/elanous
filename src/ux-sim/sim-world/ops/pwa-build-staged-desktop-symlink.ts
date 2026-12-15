import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const checkout = resolve(import.meta.dir, '../../../..');
const pwaDir = 'apps/pwa';

async function checkedCommand(command: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const child = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  if (status !== 0) throw new Error(command.join(' ') + ' failed: ' + stdout + stderr);
  return stdout;
}

async function packageTree(universeRoot: string): Promise<string> {
  const root = join(universeRoot, 'x', 'node_modules', 'elanous');
  const pack = await checkedCommand(['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', universeRoot], checkout, {
    ...process.env, npm_config_cache: join(universeRoot, 'npm-cache'),
  });
  const [{ filename }] = JSON.parse(pack) as [{ filename: string }];
  mkdirSync(root, { recursive: true });
  await checkedCommand(['tar', '-xzf', join(universeRoot, filename), '--strip-components=1'], root);

  // The published root has only production dependencies. Use the checkout lock
  // to resolve that subset reproducibly without inheriting its node_modules.
  copyFileSync(join(checkout, 'bun.lock'), join(root, 'bun.lock'));
  const install = [process.execPath, 'install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts'];
  await checkedCommand([...install, '--production'], root);
  // nexus build provisions the PWA's own build tools, including PostCSS and
  // the declarations Next needs for setup. The root's devDependencies stay absent.
  await checkedCommand(install, join(root, pwaDir));
  return root;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PWA-BUILD-STAGED-DESKTOP-SYMLINK',
    title: 'Build the PWA static export inside an installed npm package',
    async run(ctx) {
      const fixture = mkdtempSync(join(ctx.universeRoot, 'package-'));
      try {
        const root = await packageTree(fixture);
        // SimKit is network-isolated. Feed Next's font loader the local Geist
        // shipped with Next so the compiler and exporter still run end to end.
        const fromPwa = createRequire(join(root, pwaDir, 'package.json'));
        fromPwa.resolve('jsdom');
        if ((fromPwa.resolve.paths('@types/jsdom') ?? []).some((path) => existsSync(join(path, '@types/jsdom')))) {
          return { ok: false, diff: 'Production fixture unexpectedly exposes @types/jsdom' };
        }
        const geist = fromPwa.resolve('next/dist/next-devtools/server/font/geist-latin.woff2');
        const fontResponse = join(fixture, 'google-fonts.cjs');
        writeFileSync(fontResponse, 'module.exports = ' + JSON.stringify({
          'https://fonts.googleapis.com/css2?family=Geist:wght@100..900&display=swap':
            '/* latin */\n@font-face {\n  font-family: Geist;\n  font-weight: 100 900;\n  src: url(' + geist + ') format("woff2");\n}',
        }));
        const build = Bun.spawn([process.execPath, join(pwaDir, 'scripts/static-generation.ts'), 'build'], {
          cwd: root,
          env: { ...process.env, NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fontResponse, NEXT_TELEMETRY_DISABLED: '1' },
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const [stdout, stderr, status] = await Promise.all([new Response(build.stdout).text(), new Response(build.stderr).text(), build.exited]);
        const buildLog = stdout + stderr;
        const exported = existsSync(join(root, pwaDir, 'out/index.html'));
        const parseFailed = buildLog.includes('Module parse failed');
        const generated = /Generating static pages \(([1-9]\d*)\/\1\)/.test(buildLog);
        writeFileSync(join(ctx.universeRoot, 'pwa-build.log'), buildLog);
        ctx.recorder.event('pwa-installed.build', { status, exported, generated, parseFailed });
        if (status !== 0 || !exported || !generated || parseFailed) {
          const diagnostic = buildLog.split('\n').find((line) => /Module parse failed|Type error:|Error:/.test(line));
          return { ok: false, diff: diagnostic ? diagnostic + '\n' + buildLog : buildLog };
        }
        return { ok: true };
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    },
  },
];
