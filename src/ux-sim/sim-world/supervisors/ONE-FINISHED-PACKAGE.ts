// ONE-FINISHED-PACKAGE · test universe: the real install device of the rail; the servers are folders, and only their install command is played.
// S: 01-01 msb1 built its own screen and packed 55,000 files at every install (4 and 21 minutes), though HQ had made the same package.
// Q: does a named machine get HQ's finished package, checked, and does everybody else, or a missing or damaged package, install as before?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PWA_BUILD_MARKER } from '../../../cli/pwa-build.js';
import { createRailInstallDevice, FINISHED_PACKAGES, packageTakers } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';

const SHA = 'a'.repeat(40);
/** A step of the server that is played for real: a shell line or a removal, in that server's folder. */
const real = (cwd: string, line: readonly string[]) => execFileSync('env', [...line], { cwd, encoding: 'utf8' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FINISHED-PACKAGE', title: 'A named machine installs the package HQ made, checked there, and builds and packs nothing',
  async run(ctx) {
    const world = async (name: string, o: { takers?: string[]; damage?: boolean; hqKeeps?: boolean }) => {
      const root = join(ctx.universeRoot, name), dir = join(root, 'hq-packages'), installs: Record<string, string[]> = {}, pageInstalls: string[] = [];
      const device = createRailInstallDevice('hq', undefined, { origin: async () => 'https://example.invalid/r.git', run: async (host, argv) => {
        const home = join(root, host); mkdirSync(home, { recursive: true });
        if (argv.includes('disk-look')) return 'DISK_LOOK 300\n';
        if (argv[0] === 'sh' || argv[0] === 'rm') return real(home, argv);
        if (argv[0] === 'git') return argv.includes('HEAD') ? `${SHA}\n` : '';
        if (argv[0] === 'bun') { if (argv.some(a => a.endsWith('/apps/pwa'))) pageInstalls.push(host); return ''; }
        if (argv[0] === 'eln') return `elanous ${SHA}\n`;
        if (argv[0] === 'cat') return host === 'm1' && argv[1]!.startsWith('.local/share/elanous/current/') && argv[1]!.endsWith(PWA_BUILD_MARKER) ? JSON.stringify({ commit: SHA }) : '';
        if (argv[0] === 'env') {
          installs[host] = argv.filter(a => a.startsWith('ELANOUS_INSTALL_PACKAGE') || a.startsWith('ELANOUS_INSTALL_KEEP'));
          const given = installs[host].find(a => a.startsWith('ELANOUS_INSTALL_PACKAGE='))?.split('=')[1];
          if (given) assert.ok(existsSync(given), 'the package stands where the install is told to read it');
          const keep = installs[host].find(a => a.startsWith('ELANOUS_INSTALL_KEEP_PACKAGE='))?.split('=')[1];
          if (keep && o.hqKeeps !== false) { await new Promise(r => setTimeout(r, 30)); mkdirSync(dirname(keep), { recursive: true }); writeFileSync(keep, 'package'); writeFileSync(`${keep}.sha256`, `${createHash('sha256').update('package').digest('hex')}\n`); }
        }
        return '';
      } }, { restMs: 5, packages: { dir, takers: o.takers ?? [], send: async (host, from, to) => { const at = join(root, host, to); cpSync(from, at); if (o.damage) writeFileSync(at, 'half a pack'); } } });
      const [, m1, m2] = await Promise.all(['hq', 'm1', 'm2'].map(host => device({ host, sha: SHA, env: {} })));
      return { m1: m1!, m2: m2!, installs, pageInstalls, left: existsSync(join(root, 'm1', FINISHED_PACKAGES)) };
    };
    const named = await world('named', { takers: ['m1'] });
    assert.deepEqual([named.installs.m1!.length, named.installs.m2, named.pageInstalls.includes('m1'), named.pageInstalls.includes('m2')], [2, [], false, true], 'only the named one gets it, and it builds no screen');
    assert.deepEqual([named.m1.ok, named.m1.packageFrom, named.m1.localWebBuild, named.m1.screenSha, named.m2.packageFrom, named.left], [true, 'hq', false, SHA, undefined, false], 'its screen is read from what it installed, and the package is gone afterwards');
    for (const [name, o] of Object.entries({ damaged: { takers: ['m1'], damage: true }, 'not kept': { takers: ['m1'], hqKeeps: false }, nobody: {} })) {
      const r = await world(name, o);
      assert.deepEqual([r.m1.ok, r.installs.m1, r.pageInstalls.includes('m1'), r.m1.packageFrom], [true, [], true, undefined], `${name}: it builds and packs by itself, as before`);
      if (name === 'nobody') assert.deepEqual(r.installs.hq, [], 'HQ keeps no package for nobody');
    }
    assert.deepEqual([packageTakers(), packageTakers('none'), packageTakers('m1, m2')], [[], [], ['m1', 'm2']], 'the shipped value names nobody');
    ctx.recorder.event('finished.package', { from: named.m1.packageFrom });
    return { ok: true };
  },
}];
