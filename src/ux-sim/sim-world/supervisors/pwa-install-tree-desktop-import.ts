import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const checkout = resolve(import.meta.dir, '../../../..');

async function command(args: string[], cwd: string): Promise<{ status: number; log: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ELANOUS_PWA_BUILD_CPUS: '1' };
  delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
  const child = Bun.spawn(args, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { status, log: stdout + stderr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-INSTALL-TREE-DESKTOP-IMPORT',
  title: 'Build the installed PWA through nexus',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'versions', '0.4.25', 'node_modules', 'elanous');
    const pwa = join(root, 'apps', 'pwa');
    mkdirSync(root, { recursive: true });
    try {
      const pack = await command([process.execPath, 'pm', 'pack', '--ignore-scripts', '--filename', join(ctx.universeRoot, 'elanous.tgz')], checkout);
      if (pack.status !== 0) return { ok: false, diff: `pack failed (${pack.status}): ${pack.log}` };
      const unpack = await command(['tar', '-xzf', join(ctx.universeRoot, 'elanous.tgz'), '--strip-components=1', '-C', root], checkout);
      if (unpack.status !== 0) return { ok: false, diff: `unpack failed (${unpack.status}): ${unpack.log}` };
      // A prebuilt export would make nexus skip compilation, so remove it in this isolated fixture.
      rmSync(join(pwa, 'out'), { recursive: true, force: true });
      copyFileSync(join(checkout, 'bun.lock'), join(root, 'bun.lock'));
      const installRoot = await command([process.execPath, 'install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts', '--production'], root);
      if (installRoot.status !== 0) return { ok: false, diff: `root install failed (${installRoot.status}): ${installRoot.log}` };
      const installPwa = await command([process.execPath, 'install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts'], pwa);
      if (installPwa.status !== 0) return { ok: false, diff: `PWA install failed (${installPwa.status}): ${installPwa.log}` };
      const cli = await command([process.execPath, join(root, 'bin', 'elanous.cjs'), 'desktop', '--help'], root);
      ctx.recorder.event('pwa-installed.cli-start', { status: cli.status, desktopHelp: /Usage:.*desktop/i.test(cli.log) });
      if (cli.status !== 0 || !/Usage:.*desktop/i.test(cli.log)) return { ok: false, diff: `installed CLI: expected exit 0 and desktop help, observed exit=${cli.status} ${cli.log.slice(-4000).replaceAll('\n', ' | ')}` };
      const build = await command([process.execPath, join(root, 'bin', 'elanous.mjs'), 'nexus', 'build'], pwa);
      writeFileSync(join(ctx.universeRoot, 'pwa-build.log'), build.log);
      const exported = existsSync(join(pwa, 'out', 'index.html'));
      const generated = /Generating static pages \(([1-9]\d*)\/\1\)/.test(build.log);
      const parseFailed = build.log.includes('Module parse failed');
      ctx.recorder.event('pwa-installed.nexus-build', { status: build.status, exported, generated, parseFailed });
      if (build.status !== 0 || !exported || !generated || parseFailed) return { ok: false, diff: `nexus build: exit=${build.status} exported=${exported} generated=${generated} parseFailed=${parseFailed} ${build.log.slice(-4000).replaceAll('\n', ' | ')}` };
      return { ok: true };
    } finally {
      rmSync(join(ctx.universeRoot, 'versions'), { recursive: true, force: true });
      rmSync(join(ctx.universeRoot, 'elanous.tgz'), { force: true });
    }
  },
}];
