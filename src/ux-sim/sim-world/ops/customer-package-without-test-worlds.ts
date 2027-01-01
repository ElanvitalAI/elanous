// CUSTOMER-PACKAGE-WITHOUT-TEST-WORLDS — Customer packages exclude src/ux-sim/worlds while our server packages keep them
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { publishInternalDist } from '../../../../scripts/publish-internal-dist.js';
import { buildRelease } from '../../../../scripts/release-build.js';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { discoverSimWorldIds } from '../world-registry.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    if (rel.toLowerCase().endsWith('.ps1')) writePs1File(abs, body);
    // ps1-encoding: not-ps1 the remaining fixture paths are not PowerShell scripts
    else writeFileSync(abs, body);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CUSTOMER-PACKAGE-WITHOUT-TEST-WORLDS',
    title: 'Customer packages exclude src/ux-sim/worlds while our server packages keep them',
    async run(ctx) {
      const repoPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { files: string[] };

      // 1. Customer package (buildRelease) excludes all src/ux-sim/worlds files and eln sim fails closed when absent.
      const customerTree = join(ctx.universeRoot, 'customer-tree');
      const releaseOut = join(ctx.universeRoot, 'release-out');
      const customerUnpacked = join(ctx.universeRoot, 'customer-unpacked');
      writeTree(customerTree, {
        'package.json': JSON.stringify({ name: 'elanous', version: '0.4.28', files: repoPkg.files }),
        '.bun-version': '1.5.0\n',
        'scripts/install.sh': '#!/bin/sh\necho install\n',
        'scripts/install.ps1': 'Write-Output __ELANOUS_BUN_VERSION__\n',
        'scripts/uninstall.sh': '#!/bin/sh\necho uninstall\n',
        'apps/pwa/out/index.html': '<html>ok</html>',
        'src/free.ts': 'export const ok = true;\n',
        'src/ux-sim/worlds/sim-world-demo.yaml': 'schema: 1\nworld: demo\nscenarios: []\n',
        'src/ux-sim/worlds/packs/demo/s.yaml': 'schema: 1\nworld: demo\nscenarios:\n  - id: DEMO-ONE\n    module: src/ux-sim/sim-world/demo/s.ts\n',
        'src/ux-sim/worlds/expect/demo/s.json': '{"schema":1,"entries":{"demo/DEMO-ONE":{"expect":"green"}}}\n',
      });
      buildRelease({ root: customerTree, out: releaseOut });
      const customerTgz = join(releaseOut, 'elanous.tgz');
      const listed = spawnSync('tar', ['-tzf', customerTgz], { encoding: 'utf8', maxBuffer: Infinity });
      if (listed.status !== 0) return simWorldFailure('tar-list-failed', `tar -tzf failed: ${listed.stderr}`);
      const customerWorldFiles = listed.stdout.split('\n').filter((line) => line.includes('src/ux-sim/worlds/'));
      ctx.recorder.event('customer-package.checked', { worldFileCount: customerWorldFiles.length });
      if (customerWorldFiles.length !== 0) {
        return simWorldFailure('customer-package-has-worlds', `expected 0 world files in customer package, got ${customerWorldFiles.length}: ${customerWorldFiles[0]}`);
      }
      mkdirSync(customerUnpacked, { recursive: true });
      const untarCustomer = spawnSync('tar', ['-xzf', customerTgz, '--strip-components=1', '-C', customerUnpacked], { encoding: 'utf8' });
      if (untarCustomer.status !== 0) return simWorldFailure('customer-untar-failed', untarCustomer.stderr);
      const customerWorlds = join(customerUnpacked, 'src/ux-sim/worlds');
      if (existsSync(customerWorlds) || discoverSimWorldIds(customerWorlds).length !== 0) {
        return simWorldFailure('customer-worlds-present', `expected absent worlds in ${customerWorlds}`);
      }
      let simError = '';
      try { resolveSimKitPackRef('ops/X', { packRoot: customerWorlds }); }
      catch (err) { simError = err instanceof Error ? err.message : String(err); }
      if (!simError.includes('not a registered sim world')) {
        return simWorldFailure('customer-sim-unexpected-error', `expected unregistered world refusal, got: ${simError}`);
      }

      // 2. Internal server package (publishInternalDist) preserves src/ux-sim/worlds so eln sim run works unchanged.
      const serverCheckout = join(ctx.universeRoot, 'server-checkout');
      const internalOut = join(ctx.universeRoot, 'internal-out');
      const serverUnpacked = join(ctx.universeRoot, 'server-unpacked');
      writeTree(serverCheckout, {
        '.gitignore': 'apps/pwa/out/\n',
        'package.json': JSON.stringify({ name: 'elanous', version: '0.4.28', files: repoPkg.files, private: true }),
        'scripts/install.sh': '#!/bin/sh\necho install\n',
        'scripts/botlab/bot-canary.ts': 'export const ok = true;\n',
        'apps/pwa/out/index.html': '<html>ok</html>',
        'src/free.ts': 'export const ok = true;\n',
        'src/ux-sim/worlds/packs/demo/s.yaml': 'schema: 1\nworld: demo\nscenarios:\n  - id: DEMO-ONE\n    module: src/ux-sim/sim-world/demo/s.ts\n',
        'src/ux-sim/worlds/expect/demo/s.json': '{"schema":1,"entries":{"demo/DEMO-ONE":{"expect":"green"}}}\n',
      });
      for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Sim', '-c', 'user.email=sim@elanous.local', 'commit', '-qm', 'base']]) {
        const g = spawnSync('git', args, { cwd: serverCheckout, encoding: 'utf8' });
        if (g.status !== 0) return simWorldFailure('git-fixture-failed', g.stderr);
      }
      const published = publishInternalDist(serverCheckout, internalOut);
      if (!published.ok) return simWorldFailure('internal-publish-failed', 'publishInternalDist failed');
      mkdirSync(serverUnpacked, { recursive: true });
      const untarServer = spawnSync('tar', ['-xzf', join(internalOut, 'latest/download/elanous.tgz'), '--strip-components=1', '-C', serverUnpacked], { encoding: 'utf8' });
      if (untarServer.status !== 0) return simWorldFailure('server-untar-failed', untarServer.stderr);
      const serverWorlds = join(serverUnpacked, 'src/ux-sim/worlds');
      const serverWorldIds = discoverSimWorldIds(serverWorlds);
      const resolved = resolveSimKitPackRef('demo/DEMO-ONE', { packRoot: serverWorlds });
      ctx.recorder.event('server-package.checked', { worlds: serverWorldIds, resolved: resolved.scenes });
      if (serverWorldIds.join(',') !== 'demo' || resolved.scenes.join(',') !== 'DEMO-ONE') {
        return simWorldFailure('server-worlds-missing', `expected demo/DEMO-ONE, got worlds=${serverWorldIds.join(',')} scenes=${resolved.scenes.join(',')}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
      return { ok: true };
    },
  },
];
