import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRelease } from '../../../../scripts/release-build.js';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

function makeCheckout(base: string, name: string, prepackBody: string): { root: string; out: string; head: string } {
  const root = join(base, name, 'tree');
  const out = join(base, name, 'out');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'apps/pwa/out'), { recursive: true });
  // ps1-encoding: not-ps1 writes apps/pwa/out/index.html
  writeFileSync(join(root, 'apps/pwa/out/index.html'), '<html>fixture</html>');
  // ps1-encoding: not-ps1 writes package.json
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'elanous',
    version: '0.0.1',
    files: ['scripts/'],
    scripts: { prepack: prepackBody },
  }));
  // ps1-encoding: not-ps1 fixture bun version text
  writeFileSync(join(root, '.bun-version'), '1.4.2\n');
  // ps1-encoding: not-ps1 writes scripts/install.sh
  writeFileSync(join(root, 'scripts/install.sh'), '#!/bin/sh\necho shell\n');
  writePs1File(join(root, 'scripts/install.ps1'), 'Write-Output __ELANOUS_BUN_VERSION__\n');
  // ps1-encoding: not-ps1 writes scripts/uninstall.sh
  writeFileSync(join(root, 'scripts/uninstall.sh'), '#!/bin/sh\necho remove\n');
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
  if (git('init', '-q').status !== 0) throw new Error('git init failed');
  if (git('add', '-A').status !== 0) throw new Error('git add failed');
  if (git('commit', '-qm', 'cut').status !== 0) throw new Error('git commit failed');
  const head = git('rev-parse', 'HEAD').stdout.trim();
  // ps1-encoding: not-ps1 writes apps/pwa/out/elanous-pwa-build.json
  writeFileSync(join(root, 'apps/pwa/out/elanous-pwa-build.json'), JSON.stringify({ commit: head }));
  return { root, out, head };
}

async function run(): Promise<SimWorldScenarioOutcome> {
  const base = mkdtempSync(join(tmpdir(), 'corefix-50402-1-'));
  try {
    // Case 1: prepack swaps elanous-pwa-build.json to another commit's marker after pre-pack check passed.
    const swapped = makeCheckout(
      base,
      'swapped',
      `bun -e "import { writeFileSync } from 'node:fs'; writeFileSync('apps/pwa/out/elanous-pwa-build.json', JSON.stringify({ commit: '${'1'.repeat(40)}' }))"`,
    );
    let threw = '';
    try {
      buildRelease({ root: swapped.root, out: swapped.out });
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }
    if (!threw.includes('screen=111111111111')) {
      return {
        ok: false,
        diff: `buildRelease accepted a prepack-swapped screen marker (threw=${JSON.stringify(threw)}, outExists=${existsSync(swapped.out)})`,
      };
    }
    if (existsSync(join(swapped.out, 'elanous.tgz'))) {
      return {
        ok: false,
        diff: 'buildRelease left an unverified elanous.tgz behind after prepack marker rejection',
      };
    }

    // Case 2: prepack keeps the matching HEAD marker -> release succeeds and packs the verified marker.
    const clean = makeCheckout(
      base,
      'clean',
      `bun -e "import { writeFileSync } from 'node:fs'; writeFileSync('scripts/prepack-ran', 'ok')"`,
    );
    const result = buildRelease({ root: clean.root, out: clean.out });
    if (result.version !== '0.0.1' || !existsSync(join(clean.out, 'elanous.tgz'))) {
      return { ok: false, diff: 'buildRelease failed when prepack kept the matching screen marker' };
    }
    const packedMarker = spawnSync('tar', ['-xOzf', join(clean.out, 'elanous.tgz'), 'package/apps/pwa/out/elanous-pwa-build.json'], { encoding: 'utf8' });
    if (packedMarker.status !== 0 || JSON.parse(packedMarker.stdout).commit !== clean.head) {
      return { ok: false, diff: 'packed archive did not carry the verified HEAD screen marker' };
    }
    return { ok: true };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50402-1',
  title: 'buildRelease re-verifies PWA build marker after bun pm pack prepack hook',
  run,
}];
