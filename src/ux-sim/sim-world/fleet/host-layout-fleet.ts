// HOST-LAYOUT-PRODUCERS S1 — 함대·생산자 편제: every producer (fleet-conductor · remote-universe · hq promote/backup/holder ·
// pod outbox · node-setup) resolves host paths from elan-workdir.yaml host_layout ({host: kind} / hostPath), writes only
// under ~/elanous on a fresh fake-HOME, and links an existing ~/fleet-repo instead of a second clone.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { fleetCheckoutScript, parseFleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { parseRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { hostPath, hostPathAbsolute, loadHostLayout, parseHostLayout, resolveHostRef } from '../../../worker/host-layout.js';
import { renderHqFenceWrapper } from '../../../hq/fence-wrapper.js';
import { gateShardShell } from '../../../../scripts/release-loop/gate-shard-shell.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '..', '..', '..', '..');
const readDoc = (name: string): unknown => parseYaml(readFileSync(join(REPO, 'graphs', 'policies', name), 'utf8'));
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LAYOUT-FLEET',
  title: 'Fleet and producers resolve via host_layout — one root, no home literals, 7d compat links',
  async run(ctx) {
    const workdir = readDoc('elan-workdir.yaml') as { host_layout: Record<string, unknown> };
    const moved = parseHostLayout({ host_layout: { ...workdir.host_layout, root: '~/sim-elanous-root', current: {} } });
    if (!moved.layout) return { ok: false, diff: moved.errors.join('; '), reason: 'elan-workdir.yaml host_layout does not parse' };
    ctx.recorder.step('layout:moved');
    const fleet = parseFleetConductorPolicy(readDoc('fleet-conductor.yaml'), moved.layout).placement;
    const universe = parseRemoteUniversePolicy(readDoc('remote-universe.yaml'), moved.layout);
    const got = [fleet.remoteRepo, fleet.remoteWork, universe.repoDir, universe.cacheDir, universe.stateRootDir];
    ctx.recorder.event('host-layout.moved', { paths: got });
    const want = ['~/sim-elanous-root/repo', '~/sim-elanous-root/work/fleet', '~/sim-elanous-root/repo', '~/sim-elanous-root/repo/.universe-cache', '~/sim-elanous-root/universes'];
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      return { ok: false, diff: `want ${want.join(' · ')} · got ${got.join(' · ')}`, reason: 'fleet placement paths are still home literals in fleet-conductor.yaml / remote-universe.yaml — the host layout does not move them' };
    }

    // C1: pod outbox · hq holder · hq promote · hq backup · node-setup must not contain home literals when layout is moved
    ctx.recorder.step('producers:no-home-literals');
    const shardCmd = gateShardShell({ parts: [['test/a.test.ts']], cdpPatterns: [], softSeconds: 60, cachePrefix: '', installSlots: 0, layout: moved.layout });
    const wrapperBody = renderHqFenceWrapper({ entry: '/opt/elanous/bin/elanous.mjs', configDir: '/tmp/cfg', bun: process.execPath, layout: moved.layout });
    const promoteSrc = readFileSync(join(REPO, 'src/hq/promote.ts'), 'utf8');
    const backupSrc = readFileSync(join(REPO, 'scripts/hq-survival-backup.sh'), 'utf8');
    const nodeSetupSrc = readFileSync(join(REPO, 'scripts/fleet/node-setup.sh'), 'utf8');
    const noComments = (s: string) => s.split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l)).join('\n');
    const forbiddenLiterals: Array<[string, string, string]> = [
      ['gate-shard-shell', shardCmd, '$HOME/outbox'],
      ['hq-fence-wrapper', noComments(readFileSync(join(REPO, 'scripts/hq/hq-fence-wrapper.sh'), 'utf8')) + wrapperBody, '.elanous-hq/host'],
      ['hq-promote', noComments(promoteSrc), '.elanous-hqstate-mirror'],
      ['hq-survival-backup', noComments(backupSrc), '.elanous-hqstate-mirror'],
      ['node-setup', noComments(nodeSetupSrc), '.docker-fleet'],
    ];
    for (const [name, text, literal] of forbiddenLiterals) {
      if (text.includes(literal)) {
        return { ok: false, diff: `${name} still contains literal ${literal}`, reason: `${name} uses home literal ${literal} instead of host_layout` };
      }
    }
    if (!shardCmd.includes('$HOME/sim-elanous-root/outbox') || !wrapperBody.includes('$HOME/sim-elanous-root/hq/host')) {
      return { ok: false, diff: 'moved layout did not propagate to outbox or hq-holder', reason: 'outbox/hq-holder did not use moved layout' };
    }

    ctx.recorder.step('layout:shipped');
    const shipped = loadHostLayout();
    const keep = parseFleetConductorPolicy(readDoc('fleet-conductor.yaml'), shipped).placement;
    const keepU = parseRemoteUniversePolicy(readDoc('remote-universe.yaml'), shipped);
    const kept = [keep.remoteRepo, keep.remoteWork, keepU.repoDir, keepU.cacheDir, keepU.stateRootDir];
    ctx.recorder.event('host-layout.shipped', { paths: kept });
    const today = ['~/fleet-repo', '~/fleet-work', '~/fleet-repo', '~/fleet-repo/.universe-cache', '~/.elanous-remote-universes'];
    if (JSON.stringify(kept) !== JSON.stringify(today)) return { ok: false, diff: `want ${today.join(' · ')} · got ${kept.join(' · ')}`, reason: 'the shipped layout moved a host path before HOST-LAYOUT-MIGRATE' };

    // C2: fake-HOME fleet batch writes only under ~/elanous/{repo,work/fleet/<batch>,universes}; new home top-level entries = 0
    ctx.recorder.step('fake-home:batch');
    const elanousMoved = parseHostLayout({ host_layout: { ...workdir.host_layout, root: '~/elanous', current: {} } }).layout!;
    const elanousFleet = parseFleetConductorPolicy(readDoc('fleet-conductor.yaml'), elanousMoved);
    const elanousUniverse = parseRemoteUniversePolicy(readDoc('remote-universe.yaml'), elanousMoved);
    const scratch = mkdtempSync(join(tmpdir(), 'hl-batch-'));
    try {
      const origin = join(scratch, 'origin.git');
      const seed = join(scratch, 'seed');
      const fakeHome = join(scratch, 'home');
      mkdirSync(fakeHome, { recursive: true });
      git(scratch, 'init', '--bare', '-b', 'main', origin);
      git(scratch, 'clone', '-q', origin, seed);
      git(seed, 'config', 'user.email', 'sim@elanous.test');
      git(seed, 'config', 'user.name', 'sim');
      writeFileSync(join(seed, 'README.md'), 'hi\n');
      git(seed, 'add', 'README.md');
      git(seed, 'commit', '-qm', 'init');
      git(seed, 'push', '-q', 'origin', 'main');

      const fleetPolicy = { ...elanousFleet, placement: { ...elanousFleet.placement, repoUrl: origin } };
      const checkout = fleetCheckoutScript(fleetPolicy, '~/no-hq-repo');
      const batchWork = hostPathAbsolute(hostPath('work', { owner: 'fleet', id: 'batch-1' }, elanousMoved), fakeHome);
      const univRoot = hostPathAbsolute(elanousUniverse.stateRootDir, fakeHome);
      const res = spawnSync('bash', ['-euo', 'pipefail', '-c', `${checkout}\nmkdir -p ${JSON.stringify(batchWork)} ${JSON.stringify(univRoot)}`], {
        env: { ...process.env, HOME: fakeHome }, encoding: 'utf8',
      });
      if (res.status !== 0) return { ok: false, diff: res.stderr, reason: 'fake-HOME fleet checkout failed' };
      const top = readdirSync(fakeHome);
      if (top.length !== 1 || top[0] !== 'elanous') {
        return { ok: false, diff: `home top-level: ${top.join(', ')}`, reason: 'fake-HOME wrote outside ~/elanous' };
      }

      // E1: old ~/fleet-repo present -> link, not second clone
      ctx.recorder.step('edge:old-repo-link');
      const linkHome = join(scratch, 'link-home');
      mkdirSync(linkHome, { recursive: true });
      const oldRepo = join(linkHome, 'fleet-repo');
      git(scratch, 'clone', '-q', origin, oldRepo);
      const resLink = spawnSync('bash', ['-euo', 'pipefail', '-c', checkout], { env: { ...process.env, HOME: linkHome }, encoding: 'utf8' });
      if (resLink.status !== 0) return { ok: false, diff: resLink.stderr, reason: 'E1 checkout with old ~/fleet-repo failed' };
      const newRepo = join(linkHome, 'elanous', 'repo');
      if (!existsSync(newRepo) || !lstatSync(newRepo).isSymbolicLink() || readlinkSync(newRepo) !== oldRepo) {
        return { ok: false, diff: `newRepo symlink=${existsSync(newRepo) ? lstatSync(newRepo).isSymbolicLink() : 'missing'}`, reason: 'old ~/fleet-repo present did not link ~/elanous/repo -> ~/fleet-repo' };
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }

    ctx.recorder.step('edge:escape');
    let refused = false;
    try { resolveHostRef({ host: 'repo', path: '../outside' }, 'sim.remote_repo', moved.layout); } catch { refused = true; }
    if (!refused) return { ok: false, diff: 'a ../ sub-path resolved', reason: 'a producer ref escaping the layout was not refused' };

    ctx.recorder.step('layout:no-unused-surface');
    const hostLayoutSrc = readFileSync(join(REPO, 'src/worker/host-layout.ts'), 'utf8');
    const exportedNames = [...hostLayoutSrc.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+([A-Za-z0-9_]+)/gm)]
      .map((m) => m[1]!)
      .filter((name) => name !== 'parseHostLayout');
    const rg = spawnSync('rg', [
      '-l',
      '--glob', '!*.test.*',
      '--glob', '!src/ux-sim/**',
      '--glob', '!src/worker/host-layout.ts',
      `\\b(${exportedNames.join('|')})\\b`,
      'src',
      'scripts',
    ], { cwd: REPO, encoding: 'utf8' });
    if (rg.status !== 0 && rg.status !== 1) return { ok: false, diff: rg.stderr, reason: 'rg failed checking host-layout consumers' };
    const consumerText = rg.stdout.split('\n').filter(Boolean).map((f) => readFileSync(join(REPO, f), 'utf8')).join('\n');
    const unusedExports = exportedNames.filter((name) => !new RegExp(`\\b${name}\\b`).test(consumerText));
    if (unusedExports.length > 0) {
      return { ok: false, diff: `unused exports: ${unusedExports.join(', ')}`, reason: 'host-layout.ts has exported surface with no operational consumer' };
    }
    if ('compat_link_days' in workdir.host_layout && !/\bcompatLinkDays\b/.test(consumerText)) {
      return { ok: false, diff: 'unused policy key: compat_link_days', reason: 'elan-workdir.yaml defines compat_link_days with no operational consumer' };
    }
    return { ok: true };
  },
}];
