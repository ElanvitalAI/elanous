import { chmodSync, cpSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-OWNED-UPDATE-REAL-ENTRY-FU',
  title: 'App ownership reaches the installed update command',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'owned-update');
    const prefix = join(root, 'install');
    const repo = resolve(import.meta.dir, '../../../..');
    const cliRoot = join(prefix, 'versions/0.4.28/node_modules/elanous');
    mkdirSync(cliRoot, { recursive: true });
    for (const dir of ['src', 'bin', 'graphs', 'scripts', 'plugins', 'apps/desktop/src', 'catalog', 'docs', 'policies', 'scenarios', 'skills']) {
      cpSync(join(repo, dir), join(cliRoot, dir), { recursive: true });
    }
    writeFileSync(join(cliRoot, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.28', type: 'module' }));
    symlinkSync(resolve(repo, 'node_modules'), join(cliRoot, 'node_modules'), 'dir');
    symlinkSync('versions/0.4.28', join(prefix, 'current'), 'dir');
    mkdirSync(join(prefix, 'bin'), { recursive: true });
    const executable = join(prefix, 'bin/elanous');
    // The installed wrapper invokes the installed product entry through current.
    const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    writeFileSync(executable, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(prefix, 'current/node_modules/elanous/bin/elanous.mjs'))} "$@"\n`);
    chmodSync(executable, 0o755);
    const stateDir = join(root, 'state');
    const env = { ...process.env, HOME: root, TMPDIR: root, NODE_PATH: resolve(repo, 'node_modules'),
      ELANOUS_INSTALL_PREFIX: prefix, ELANOUS_LANG: 'en', ELANOUS_ACTOR: '', ELANOUS_TRACK: '', ELANOUS_SEAT: '', CI: '1' };
    let updateRequests = 0;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      updateRequests++;
      const url = new URL(req.url);
      if (req.method === 'HEAD' && url.pathname === '/releases/latest/download/install.sh') return Response.redirect(`${url.origin}/releases/download/v0.4.27/install.sh`, 302);
      if (req.method === 'HEAD' && url.pathname === '/releases/download/v0.4.27/install.sh') return new Response(null, { status: 200 });
      return new Response('unexpected installer request', { status: 500 });
    } });
    try {
      const base = `http://127.0.0.1:${server.port}/releases`;
      const offer = await fetch(`${base}/latest/download/install.sh`, { method: 'HEAD' });
      if (!offer.ok || !offer.url.endsWith('/releases/download/v0.4.27/install.sh')) return simWorldFailure('lower release feed', offer.url);
      updateRequests = 0;
      const recordPath = join(prefix, 'install.json');
      writeFileSync(recordPath, JSON.stringify({ version: '0.4.28', versionDir: 'versions/0.4.28',
        source: `${base}/latest/download/elanous.tgz`, owner: 'desktop-app' }));
      const recordBefore = readFileSync(recordPath);
      const executableBefore = readFileSync(executable);
      const currentBefore = readlinkSync(join(prefix, 'current'));
      const installedEntry = join(prefix, 'current/node_modules/elanous/bin/elanous.mjs');
      const entryBefore = readFileSync(installedEntry);
      const child = spawnElanousBun(['update'], { bin: installedEntry, stateDir, cwd: root, env: { ...env, ELANOUS_RELEASE_BASE: base }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const unchanged = readFileSync(recordPath).equals(recordBefore) && readFileSync(executable).equals(executableBefore) && readFileSync(installedEntry).equals(entryBefore) && readlinkSync(join(prefix, 'current')) === currentBefore;
      if (code !== 0 || !out.includes('Update from the app') || !unchanged || updateRequests !== 0) {
        return simWorldFailure('installed app update with lower release', JSON.stringify({ code, out, err, unchanged, updateRequests }));
      }
      return { ok: true };
    } finally { server.stop(true); }
  },
}];
