// Exercises the shipped predicate, menu, market and an isolated copy of the command entry.
import { mayUseFeature as tableDecides } from '../../../members/feature-access-rules.js';
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { parse, stringify } from 'yaml';
import { featureTable, invalidFeatures, mayUseFeature, missingFeatures, readFeatureTable } from '../../../members/feature-access.js';
import { createFeatureViewerSource } from '../../../members/feature-viewer-server.js';
import { readMarketIndex } from '../../../nexus/api/plugins-market.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { SPAWN_SYNC_MAX_BUFFER } from '../../../util/spawn-sync-output.js';
import { visibleNavGroups } from '../../../../apps/pwa/src/components/shell/sidebar-nav-selection.js';
import { SIDEBAR_NAV_ITEMS } from '../../../../apps/pwa/src/components/shell/sidebar-nav-menu.js';
import type { SimWorldScenario } from '../types.js';
import { fileURLToPath } from 'node:url';

// Loaded by path: the root type check must not reach into the web app's pages.
const { DesktopRail } = createRequire(import.meta.url)(fileURLToPath(new URL('../../../../apps/pwa/src/components/shell/DesktopRail.tsx', import.meta.url))) as { DesktopRail: unknown };

const repo = resolve(import.meta.dir, '../../../..');
const prefs = { showLabs: true, showHidden: true };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FEATURE-ACCESS-SCREENS',
  title: 'One feature policy follows a feature through the menu, command and marketplace',
  async run(ctx) {
    const failures: string[] = [];
    const check = (condition: boolean, label: string) => { if (!condition) failures.push(label); };
    const row = featureTable.find(item => item.id === 'chat');
    if (!row) return { ok: false, diff: 'Chat is absent from the policy' };
    const original = row.state;
    const root = mkdtempSync(join(tmpdir(), 'feature-access-sim-'));
    try {
      const market = join(root, 'state', 'markets', 'example');
      mkdirSync(market, { recursive: true });
      writeFileSync(join(market, 'marketplace.json'), JSON.stringify({ name: 'example', plugins: [
        { name: 'chat', version: '1', artifact: { sha256: 'sample' }, 'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } },
      ] }));
      const menuHasChat = () => visibleNavGroups(SIDEBAR_NAV_ITEMS, prefs).main.some(item => item.href === '/chat');
      const marketHasChat = () => readMarketIndex(join(root, 'state')).markets.some(m => m.plugins.some(p => p.name === 'chat'));
      check(menuHasChat() && marketHasChat(), 'open feature must be visible in menu and market');
      const company = await createFeatureViewerSource({ configDir: root, session: () => ({ nexusUrl: 'https://member.example', sessionToken: 'aps_scene' }), fetch: (async () => Response.json({ memberId: 'scene', memberships: [{ companyLogin: true }] })) as unknown as typeof fetch }).refresh();
      row.state = 'hidden';
      check(!menuHasChat() && !marketHasChat(), 'hidden feature must disappear from menu and market');
      check(!visibleNavGroups(SIDEBAR_NAV_ITEMS, prefs, 'owner', { viewer: { member: true } }).main.some(item => item.href === '/chat') && !readMarketIndex(join(root, 'state'), [], { member: true }).markets.some(m => m.plugins.some(p => p.name === 'chat')), 'hidden feature stays hidden from a member');
      check(visibleNavGroups(SIDEBAR_NAV_ITEMS, prefs, 'owner', { viewer: company }).main.some(item => item.href === '/chat'), 'server company fact shows hidden menu');
      check(readMarketIndex(join(root, 'state'), [], company).markets.some(m => m.plugins.some(p => p.name === 'chat' && p.featureState === 'hidden')), 'server company fact shows hidden marketplace state');
      const pwaRequire = createRequire(join(repo, 'apps/pwa/package.json'));
      const { createElement } = pwaRequire('react') as { createElement: (...args: unknown[]) => unknown };
      const { renderToStaticMarkup } = pwaRequire('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
      const railProps = { current: '/chat', search: '', compact: false, advanced: true, enterprise: false, desktopMode: 'chat' as const, needsYou: 0, onAction: () => {} }; // 출처: no pending decisions in this fixture.
      const publicRail = renderToStaticMarkup(createElement(DesktopRail, railProps));
      const companyRail = renderToStaticMarkup(createElement(DesktopRail, { ...railProps, viewer: company }));
      check(!publicRail.includes('desktop.rail.chats'), 'hidden desktop rail row');
      check(companyRail.includes('desktop.rail.chats') && !companyRail.includes('Not yet public') && !companyRail.includes('coming soon'), 'company desktop rail has the row and no closed-function label');
      // Nothing said by a member server: the table decides, so voice, voice notes, Atelier and the free canvas stand for every viewer.
      for (const who of [{}, { member: true }, company]) check(['voice', 'voice-notes', 'atelier-studio', 'design/canvas'].every((id) => tableDecides(id, who).allowed), 'nothing said closes nothing');
      check(mayUseFeature('chat', company).allowed && mayUseFeature('chat', company).state === 'hidden', 'company sees the hidden state');
      check(!mayUseFeature('chat', { paidOpen: false }).allowed && !mayUseFeature('chat', { paidOpen: true }).allowed, 'hidden is independent of paid switch');
      row.state = original;

      const fake = { ...row, id: 'sample', tier: 'paid', state: 'open' };
      const free = { currentTier: () => 'free' };
      check(mayUseFeature('sample', { table: [fake], paidOpen: false, plan: free }).allowed, 'paid switch off');
      check(!mayUseFeature('sample', { table: [fake], paidOpen: true, plan: free }).allowed, 'paid switch on');
      check(mayUseFeature('missing', { table: [] }).allowed && missingFeatures([{ id: 'missing', name: 'Missing feature' }], []).length > 0, 'missing entry and coverage'); // 출처: a positive count means the missing entry was detected.
      check(!mayUseFeature('sample', { table: [{ ...fake, tier: 'invalid' }] }).allowed, 'invalid tier');
      check(!mayUseFeature('sample', { table: [{ ...fake, state: 'invalid' }] }).allowed, 'invalid state');
      const brokenRecovery = [{ ...fake, id: 'self-update', tier: 'invalid' }];
      check(mayUseFeature('self-update', { table: brokenRecovery }).allowed && invalidFeatures(brokenRecovery).some(item => item.id === 'self-update'), 'bad recovery policy stays open and is reported');
      check(mayUseFeature('sample', { table: readFeatureTable('features: [broken') }).allowed, 'broken table fallback');

      // Pack the working tree into the test universe and execute the actual installed entry.
      const snapshot = join(root, 'snapshot'), packs = join(tmpdir(), 'feature-access-packs'), unpacked = join(root, 'unpacked');
      mkdirSync(packs, { recursive: true }); mkdirSync(unpacked);
      const { ELANOUS_CONFIG_DIR: _legacyConfig, ...childEnv } = process.env;
      const run = (program: string, args: string[], cwd: string, input?: string) => {
        const result = spawnSync(program, args, { cwd, input, encoding: 'utf8', maxBuffer: SPAWN_SYNC_MAX_BUFFER, env: { ...childEnv, PATH: `${dirname(process.execPath)}:${process.env.PATH}` } });
        if (result.status !== 0) { // 출처: process status 0 means success.
          ctx.recorder.event('feature.pack.error', { status: result.status, stdout: result.stdout.slice(-3000), stderr: result.stderr.slice(-3000), error: result.error?.message }); // 출처: bounded diagnostic tail for package output.
          throw new Error(`${program} failed: ${(result.stderr || result.stdout).replace(/\s+/g, ' ')}`);
        }
        return result.stdout;
      };
      const require = createRequire(import.meta.url);
      const modules = dirname(dirname(require.resolve('yaml/package.json')));
      const lock = join(tmpdir(), 'feature-access-pack.lock');
      let lockFd: number;
      for (;;) {
        try { lockFd = openSync(lock, 'wx'); break; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          await new Promise(resolve => setTimeout(resolve, 250)); // 출처: poll the isolated package lock every quarter second.
        }
      }
      let archive: string | undefined;
      try {
        archive = readdirSync(packs).find(name => name.endsWith('.tgz'));
        // Every seed and engine unpacks the same immutable package into its own test directory.
        if (!archive) {
        run('git', ['clone', '--shared', repo, snapshot], root);
        const patch = run('git', ['diff', '--binary', 'HEAD'], repo);
        if (patch) run('git', ['apply', '--binary', '-'], snapshot, patch);
        for (const name of run('git', ['ls-files', '--others', '--exclude-standard', '-z'], repo).split('\0').filter(Boolean)) {
          mkdirSync(dirname(join(snapshot, name)), { recursive: true });
          cpSync(join(repo, name), join(snapshot, name), { recursive: true });
        }
        symlinkSync(modules, join(snapshot, 'node_modules'), 'dir');
        run(process.execPath, ['pm', 'pack', '--destination', packs], snapshot);
          archive = readdirSync(packs).find(name => name.endsWith('.tgz'));
        }
      } finally { closeSync(lockFd); unlinkSync(lock); }
      if (!archive) throw new Error('Package archive was not produced');
      run('tar', ['-xzf', join(packs, archive), '-C', unpacked], root);
      const copy = join(unpacked, 'package');
      symlinkSync(modules, join(copy, 'node_modules'), 'dir');
      const policy = join(copy, 'graphs/policies/feature-access.yaml');
      const bundled = parse(readFileSync(policy, 'utf8')) as { features: Array<{ id: string; state: string; tier: string }> };
      const command = (...args: string[]) => spawnElanousSync(['--config-dir', join(root, 'state'), ...args], {
        bin: join(copy, 'bin/elanous.cjs'), stateDir: join(root, 'state'), cwd: copy, encoding: 'utf8', env: { ...childEnv, ELANOUS_BUN: process.execPath, ELANOUS_INSTALL_PREFIX: join(root, 'prefix'), ELANOUS_FAST_ROUTER: '0' },
      }) as SpawnSyncReturns<string>; // 출처: ELANOUS_FAST_ROUTER=0 selects the complete command registry in the isolated copy.
      const before = command('feature', 'list', '--json');
      check(before.status === 0 && JSON.parse(before.stdout).some((item: { id: string }) => item.id === 'chat'), 'installed list before change'); // 출처: process status 0 means success.
      bundled.features.find(item => item.id === 'chat')!.state = 'hidden';
      writeFileSync(policy, stringify(bundled));
      run(process.execPath, [join(copy, 'scripts/generate-feature-access-index.ts')], copy);
      const after = command('feature', 'list', '--json');
      check(after.status === 0 && !JSON.parse(after.stdout).some((item: { id: string }) => item.id === 'chat'), 'installed list after change'); // 출처: process status 0 means success.
      const help = command('--help-all');
      check(help.status === 0 && !/^  chat\s/m.test(help.stdout), 'hidden command absent from help'); // 출처: process status 0 means success.
      const direct = command('chat', '--help');
      check(direct.status !== 0 && direct.stderr.trim().split('\n').length === 1, 'hidden command refuses in one line'); // 출처: process exit and single-line rejection contract.
      bundled.features.find(item => item.id === 'self-update')!.tier = 'invalid';
      writeFileSync(policy, stringify(bundled));
      run(process.execPath, [join(copy, 'scripts/generate-feature-access-index.ts')], copy);
      const recovery = command('self-update', '--help');
      check(recovery.status === 0, 'invalid recovery row does not lock installed command'); // 출처: process status 0 means success.
      ctx.recorder.event('feature-access.checks', { failures });
      return failures.length ? { ok: false, diff: failures.join('; ') } : { ok: true };
    } finally {
      row.state = original;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
