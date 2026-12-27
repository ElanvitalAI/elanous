import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, symlinkSync } from 'node:fs';
import { packPwaOutput } from '../../../../scripts/lib/pack-pwa-output.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-PACKS-WITHOUT-UNPACKING',
  title: 'Stream the package and install a built screen from a small checkout',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'pack-install-scene-'));
    try {
      const env = { ...process.env, HOME: root, TMPDIR: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'), BUN_INSTALL: join(root, 'bun-home'), BUN_INSTALL_CACHE_DIR: join(root, 'bun-cache'), ELANOUS_TEST_DOOR_CHECKED: '1', ELANOUS_OWN_BUN: '0', ELANOUS_INSTALL_SOURCE: '', ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'test' };
      const test = spawnSync(process.execPath, ['test', 'scripts/lib/pack-pwa-output.test.ts'], { cwd: repo, env, encoding: 'utf8', timeout: 120000 });
      if (test.status !== 0) return { ok: false, diff: `packer test failed: ${test.stderr}` };
      const checkout = join(root, 'checkout');
      for (const file of ['scripts/install.sh', 'scripts/lib/pack-pwa-output.ts', 'apps/pwa/scripts/publish-static-generation.ts']) {
        mkdirSync(dirname(join(checkout, file)), { recursive: true }); copyFileSync(join(repo, file), join(checkout, file));
      }
      mkdirSync(join(checkout, 'apps/pwa/out'), { recursive: true });
      mkdirSync(join(checkout, 'bin'), { recursive: true });
      writeFileSync(join(checkout, 'apps/pwa/out/index.html'), '<html>built screen</html>');
      writeFileSync(join(checkout, 'bin/elanous.mjs'), 'console.log(JSON.stringify({ok:true,readiness:{items:[]}}))\n');
      writeFileSync(join(checkout, 'package.json'), '{"name": "elanous", "version":"1.0.0", "type":"module", "files":["bin/", "apps/"]}');
      const tools = join(root, 'tools'); mkdirSync(tools);
      writeFileSync(join(tools, 'bun'), `#!/bin/sh\nif [ "$1" = add ] && [ "$4" != --offline ]; then exit 99; fi\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
      const install = spawnSync('/bin/bash', [join(checkout, 'scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--no-bootstrap-bun', '--no-install-deps', '--prefix', join(root, 'prefix')], { cwd: root, env: { ...env, PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin` }, encoding: 'utf8', timeout: 120000 });
      const screen = join(root, 'prefix/current/node_modules/elanous/apps/pwa/out/index.html');
      if (install.status !== 0) return { ok: false, diff: `install failed: ${install.stdout}\n${install.stderr}` };
      if (readFileSync(screen, 'utf8') !== '<html>built screen</html>') return { ok: false, diff: 'installed screen differs' };
      const simDir = join(ctx.universeRoot, 'pack-pwa-checks');
      mkdirSync(simDir, { recursive: true });
      const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
      const srcPkg = join(simDir, 'src-pkg');
      mkdirSync(join(srcPkg, 'package/apps/pwa/out'), { recursive: true });
      mkdirSync(join(srcPkg, 'package/apps/pwa/.pwa-generations/gen1'), { recursive: true });
      writeFileSync(join(srcPkg, 'package/package.json'), '{"name":"elanous","version":"1.0.0"}');
      writeFileSync(join(srcPkg, 'package/other.txt'), 'keep-other-file');
      writeFileSync(join(srcPkg, 'package/apps/pwa/out/stale.html'), 'stale');
      writeFileSync(join(srcPkg, 'package/apps/pwa/.pwa-generations/gen1/old.html'), 'old');
      const baseArchive = join(simDir, 'base.tgz');
      const tarCreate = spawnSync('/usr/bin/tar', ['-czf', baseArchive, '-C', srcPkg, 'package'], { encoding: 'utf8' });
      if (tarCreate.status !== 0) return { ok: false, diff: `tar setup failed: ${tarCreate.stderr}` };
      const archiveA = join(simDir, 'pkg-a.tgz');
      const archiveB = join(simDir, 'pkg-b.tgz');
      copyFileSync(baseArchive, archiveA);
      copyFileSync(baseArchive, archiveB);
      const pkgRoot = join(simDir, 'pkg-root');
      const longAsset = `assets/${'a'.repeat(85)}.js`;
      mkdirSync(join(pkgRoot, 'apps/pwa/out/assets'), { recursive: true });
      writeFileSync(join(pkgRoot, 'apps/pwa/out/index.html'), '<html>new screen</html>');
      writeFileSync(join(pkgRoot, 'apps/pwa/out', longAsset), 'console.log(1);\n');
      const noTarDir = join(simDir, 'no-tar');
      mkdirSync(noTarDir, { recursive: true });
      const tarMarker = join(simDir, 'tar-called');
      writeFileSync(join(noTarDir, 'tar'), `#!/bin/sh\necho called > '${tarMarker}'\nexit 1\n`, { mode: 0o755 });
      const prevPath = process.env.PATH;
      process.env.PATH = noTarDir;
      try {
        packPwaOutput(pkgRoot, archiveA);
      } finally {
        if (prevPath === undefined) delete process.env.PATH;
        else process.env.PATH = prevPath;
      }
      if (existsSync(tarMarker)) return { ok: false, diff: 'expected packPwaOutput not to invoke tar to unpack package files to disk, but tar was called' };
      if (readdirSync(simDir).some((entry) => entry.startsWith('.pwa-pack-'))) return { ok: false, diff: 'expected no leftover staging directory after packPwaOutput' };
      const tarList = spawnSync('/usr/bin/tar', ['-tzf', archiveA], { encoding: 'utf8' });
      if (tarList.status !== 0) return { ok: false, diff: `tar list failed: ${tarList.stderr}` };
      const entries = tarList.stdout.split('\n').map((l) => l.trim().replace(/^\.\//, '').replace(/\/$/, '')).filter(Boolean);
      if (!entries.includes('package/other.txt')) return { ok: false, diff: `expected package/other.txt in archive, got: ${entries.join(', ')}` };
      const otherOut = spawnSync('/usr/bin/tar', ['-xOf', archiveA, 'package/other.txt'], { encoding: 'utf8' });
      if (otherOut.status !== 0 || otherOut.stdout !== 'keep-other-file') return { ok: false, diff: `expected package/other.txt to be 'keep-other-file', got: ${otherOut.stdout}` };
      if (!entries.includes('package/apps/pwa/out/index.html') || !entries.includes(`package/apps/pwa/out/${longAsset}`)) {
        return { ok: false, diff: `expected new web screen entries in archive, got: ${entries.join(', ')}` };
      }
      const indexOut = spawnSync('/usr/bin/tar', ['-xOf', archiveA, 'package/apps/pwa/out/index.html'], { encoding: 'utf8' });
      if (indexOut.status !== 0 || indexOut.stdout !== '<html>new screen</html>') return { ok: false, diff: `expected new index.html in archive, got: ${indexOut.stdout}` };
      if (entries.some((e) => e === 'package/apps/pwa/out/stale.html' || e === 'package/apps/pwa/.pwa-generations' || e.startsWith('package/apps/pwa/.pwa-generations/'))) {
        return { ok: false, diff: `expected older screen and .pwa-generations to be removed, got: ${entries.join(', ')}` };
      }
      packPwaOutput(pkgRoot, archiveB);
      const sumA = sha256(archiveA);
      const sumB = sha256(archiveB);
      if (sumA !== sumB) return { ok: false, diff: `expected identical checksum when packing same input twice, got ${sumA} vs ${sumB}` };
      const symPkg = join(simDir, 'sym-pkg');
      mkdirSync(join(symPkg, 'apps/pwa/out'), { recursive: true });
      writeFileSync(join(symPkg, 'apps/pwa/out/index.html'), '<html>ok</html>');
      symlinkSync(join(symPkg, 'apps/pwa/out/index.html'), join(symPkg, 'apps/pwa/out/link.html'));
      let symRefused = false;
      try { packPwaOutput(symPkg, archiveA); } catch { symRefused = true; }
      if (!symRefused) return { ok: false, diff: 'expected symlink in web screen to be refused, but packPwaOutput succeeded' };
      if (sha256(archiveA) !== sumA) return { ok: false, diff: `expected archive to remain unchanged after symlink refusal, got ${sha256(archiveA)} vs ${sumA}` };
      const fallbackPkg = join(simDir, 'fallback-pkg');
      mkdirSync(join(fallbackPkg, 'apps/pwa/out'), { recursive: true });
      writeFileSync(join(fallbackPkg, 'apps/pwa/out/index.html'), '<html><body>__next_error__</body></html>');
      let fallbackRefused = false;
      try { packPwaOutput(fallbackPkg, archiveA); } catch { fallbackRefused = true; }
      if (!fallbackRefused) return { ok: false, diff: 'expected prerender fallback in web screen to be refused, but packPwaOutput succeeded' };
      if (sha256(archiveA) !== sumA) return { ok: false, diff: `expected archive to remain unchanged after prerender fallback refusal, got ${sha256(archiveA)} vs ${sumA}` };
      ctx.recorder.event('install.pack.streaming', { focusedTests: 'passed', smallCheckout: 'installed' });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
