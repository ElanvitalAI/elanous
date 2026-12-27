// Actual installed CLI door with a loopback release feed; the existing scene pins the other update paths.
import { cpSync, mkdirSync, readdirSync, readFileSync, readlinkSync, lstatSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';

function snapshot(dir: string): string {
  const hash = createHash('sha256');
  function walk(path: string, rel: string) {
    const st = lstatSync(path);
    hash.update(`${rel}:${st.mode}:`);
    if (st.isSymbolicLink()) hash.update(`link:${readlinkSync(path)}`);
    else if (st.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name), `${rel}/${name}`);
    else hash.update(readFileSync(path));
  }
  walk(dir, '');
  return hash.digest('hex');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLI-UPDATE-SAYS-WHERE-AND-NEVER-LOWER-REST-REMAINING',
  title: 'Real CLI refuses implicit downgrades without changing installation',
  async run(ctx) {
    const root = join(ctx.universeRoot, `real-update-${ctx.engine}-${ctx.seed}`);
    const prefix = join(root, 'install');
    const pkg = join(prefix, 'versions', '0.4.28', 'node_modules', 'elanous');
    mkdirSync(pkg, { recursive: true });
    const repo = resolve(import.meta.dir, '../../../..');
    cpSync(join(repo, 'src'), join(pkg, 'src'), { recursive: true });
    cpSync(join(repo, 'bin'), join(pkg, 'bin'), { recursive: true });
    cpSync(join(repo, 'graphs'), join(pkg, 'graphs'), { recursive: true });
    cpSync(join(repo, 'scripts'), join(pkg, 'scripts'), { recursive: true });
    cpSync(join(repo, 'plugins'), join(pkg, 'plugins'), { recursive: true });
    cpSync(join(repo, 'apps/desktop/src'), join(pkg, 'apps/desktop/src'), { recursive: true });
    cpSync(join(repo, 'catalog'), join(pkg, 'catalog'), { recursive: true });
    cpSync(join(repo, 'docs'), join(pkg, 'docs'), { recursive: true });
    cpSync(join(repo, 'policies'), join(pkg, 'policies'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.28', type: 'module' }));
    symlinkSync(resolve(repo, 'node_modules'), join(pkg, 'node_modules'), 'dir');
    symlinkSync('versions/0.4.28', join(prefix, 'current'), 'dir');
    let installerRequests = 0;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/releases/latest/download/install.sh' && req.method === 'HEAD') return Response.redirect(`${url.origin}/releases/download/v0.4.27/install.sh`, 302);
      if (url.pathname === '/releases/download/v0.4.27/install.sh' && req.method === 'HEAD') return new Response(null, { status: 200 });
      installerRequests++;
      return new Response('unexpected installer', { status: 500 });
    } });
    try {
      const base = `http://127.0.0.1:${server.port}/releases`;
      writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.4.28', versionDir: 'versions/0.4.28', source: `${base}/latest/download/elanous.tgz` }));
      const before = snapshot(prefix);
      const child = spawnElanousBun(['update'], {
        bin: join(pkg, 'bin/elanous.mjs'), stateDir: join(root, 'state'), cwd: root, env: { ...process.env, HOME: root, ELANOUS_LANG: 'en', ELANOUS_RELEASE_BASE: base }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const after = snapshot(prefix);
      const ok = code === 2 && out.includes('0.4.28') && out.includes('0.4.27') && before === after && installerRequests === 0;
      if (!ok) return simWorldFailure('C2 actual CLI downgrade refusal', JSON.stringify({ code, out, err, unchanged: before === after, installerRequests }));
      // Use the real installer on a local app-bundled tarball, then execute its wrapper.
      const tarball = join(root, 'app-package.tgz');
      const tar = Bun.spawn(['tar', '-czf', tarball, '--exclude=node_modules', '--transform=s,^\\./,package/,', '-C', pkg, '.'], { stdout: 'pipe', stderr: 'pipe' });
      const tarErr = await new Response(tar.stderr).text();
      if (await tar.exited !== 0) return simWorldFailure('app package creation', tarErr);
      const appPrefix = join(root, 'app-install');
      const appStateDir = join(root, 'app-state');
      const env = { ...process.env, NODE_PATH: resolve(repo, 'node_modules'), HOME: root, ELANOUS_STATE_DIR: appStateDir, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(appStateDir, process.env), TMPDIR: root, ELANOUS_INSTALL_PREFIX: appPrefix, ELANOUS_INSTALL_LANG: 'en', CI: '1' };
      const install = Bun.spawn(['bash', join(repo, 'scripts/install.sh'), '--source', tarball, '--prefix', appPrefix, '--pwa-optional', '--no-modify-path', '--no-bootstrap-bun', '--no-install-deps', '--no-setup', '--yes'], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
      const [installOut, installErr, installCode] = await Promise.all([new Response(install.stdout).text(), new Response(install.stderr).text(), install.exited]);
      if (installCode !== 0) return simWorldFailure('app installer failed', JSON.stringify({ installCode, installOut, installErr }));
      for (const [lang, guidance, menu] of [['en', 'Update from the app', 'Elanous › Check for Updates…'], ['ko', '앱에서 업데이트하세요', 'Elanous › 업데이트 확인…']] as const) {
        const appBefore = snapshot(appPrefix);
        const cmd = Bun.spawn([join(appPrefix, 'bin', 'elanous'), 'update'], { cwd: root, env: { ...env, ELANOUS_LANG: lang }, stdout: 'pipe', stderr: 'pipe' });
        const [appOut, appErr, appCode] = await Promise.all([new Response(cmd.stdout).text(), new Response(cmd.stderr).text(), cmd.exited]);
        const appOk = appCode === 2 && appOut.trim().split('\n').length === 1 && appOut.includes(guidance) && appOut.includes(menu) && appBefore === snapshot(appPrefix);
        if (!appOk) return simWorldFailure(`C1 installed app CLI ${lang}`, JSON.stringify({ appCode, appOut, appErr, unchanged: appBefore === snapshot(appPrefix) }));
      }
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });
      return { ok: true };
    } finally { server.stop(true); }
  },
}];
