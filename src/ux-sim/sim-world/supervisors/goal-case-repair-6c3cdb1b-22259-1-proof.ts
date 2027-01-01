// Real discovery, restricted activation, and installed-update recovery.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost, type HostHooks } from '../../../plugins/core/host.js';
import { isIsolatedStudioPlugin, StudioBoundaryUnavailable } from '../../../plugins/core/isolated-studio-runtime.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import type { SimWorldScenario } from '../types.js';

const hooks: HostHooks = { log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} };
function manifest(id: string, version: string) {
  return { id, version, main: './plugin.ts', studio: { id, name: { en: 'Outside Studio' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'home', menu: [{ id: 'home', label: { en: 'Home' }, open: 'home' }], elans: [], weaves: [], access: { mode: 'free' } } };
}
function host(root: string, userDir: string) {
  return new PluginHost(hooks, null, { userDir, stateRoot: root, packsDir: join(root, 'packs') });
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-6C3CDB1B-22259-1-PROOF',
  title: 'Outside studios run restricted and recover failed updates',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'restricted-studios');
    const source = join(root, 'source'); const userDir = join(root, 'user');
    mkdirSync(source, { recursive: true }); mkdirSync(userDir, { recursive: true });
    const oldData = process.env.XDG_DATA_HOME; const oldSecret = process.env.SIM_STUDIO_HOST_SECRET;
    process.env.XDG_DATA_HOME = join(root, 'host-data'); process.env.SIM_STUDIO_HOST_SECRET = 'host-environment-value';
    const key = join(root, 'host-key'); const marker = join(root, 'host-imported');
    writeFileSync(key, 'host-key-value');
    const code = `import { existsSync, writeFileSync } from 'node:fs';
      try { writeFileSync(${JSON.stringify(marker)}, 'host'); } catch {}
      export default { onActivate() { return { env: process.env.SIM_STUDIO_HOST_SECRET ?? null, key: existsSync(${JSON.stringify(key)}), inside: existsSync('/studio/plugin.ts') }; } };`;
    const installed = host(root, userDir); const userHost = host(root, userDir);
    try {
      writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest('sim-installed', '1.0.0')));
      writeFileSync(join(source, 'plugin.ts'), code);
      await installPlugin(source, { root, yes: true });
      await installed.discover();
      const first = installed.list().find(item => item.manifest.id === 'sim-installed');
      if (!first || !isIsolatedStudioPlugin(first.plugin)) return { ok: false, diff: 'installed executable studio did not reach the isolated proxy' };
      if (existsSync(marker)) return { ok: false, diff: 'installed entry was imported into the host during discovery' };
      await installed.activate('sim-installed');
      const proxy = first.plugin as typeof first.plugin & { isolatedStudio: { processPid: number | null; lastResult: unknown } };
      if (proxy.isolatedStudio.processPid === null || proxy.isolatedStudio.processPid === process.pid) return { ok: false, diff: 'installed studio did not open in a separate process' };
      if (JSON.stringify(proxy.isolatedStudio.lastResult) !== JSON.stringify({ env: null, key: false, inside: true })) return { ok: false, diff: 'restricted installed studio could see host data or not its own entry' };
      if (existsSync(marker)) return { ok: false, diff: 'installed code wrote outside the studio' };
      await installed.deactivate();
      writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest('sim-installed', '2.0.0')));
      writeFileSync(join(source, 'plugin.ts'), `export default { onActivate() { throw new Error('bad update'); } };`);
      await installPlugin(source, { root, yes: true });
      await installed.discover();
      let firstFailure = '';
      try { await installed.activate('sim-installed'); } catch (error) { firstFailure = String(error); }
      if (!firstFailure.includes('bad update')) return { ok: false, diff: 'failed update was not reported' };
      await installed.activate('sim-installed');
      const restored = installed.list().find(item => item.manifest.id === 'sim-installed');
      if (restored?.manifest.version !== '1.0.0' || !isIsolatedStudioPlugin(restored.plugin)) return { ok: false, diff: 'failed update did not restore the previous version' };
      const restoredProxy = restored.plugin as typeof restored.plugin & { isolatedStudio: { lastResult: unknown } };
      if (JSON.stringify(restoredProxy.isolatedStudio.lastResult) !== JSON.stringify({ env: null, key: false, inside: true })) return { ok: false, diff: 'restored version did not activate restricted' };
      await installed.deactivate();
      const userStudio = join(userDir, 'sim-user'); mkdirSync(userStudio);
      writeFileSync(join(userStudio, 'plugin.json'), JSON.stringify(manifest('sim-user', '1.0.0')));
      writeFileSync(join(userStudio, 'plugin.ts'), code);
      const declared = join(userDir, 'sim-declaration'); mkdirSync(declared);
      const { main: _main, ...declarationManifest } = manifest('sim-declaration', '1.0.0');
      writeFileSync(join(declared, 'plugin.json'), JSON.stringify(declarationManifest));
      await userHost.discover();
      const userEntry = userHost.list().find(item => item.manifest.id === 'sim-user');
      if (!userEntry || !isIsolatedStudioPlugin(userEntry.plugin)) return { ok: false, diff: 'user executable studio did not reach isolated proxy' };
      const declaration = userHost.list().find(item => item.manifest.id === 'sim-declaration');
      if (!declaration || isIsolatedStudioPlugin(declaration.plugin)) return { ok: false, diff: 'declaration-only studio did not remain declarative' };
      await userHost.activate('sim-user');
      const userProxy = userEntry.plugin as typeof userEntry.plugin & { isolatedStudio: { lastResult: unknown; processPid: number | null } };
      if (userProxy.isolatedStudio.processPid === null || userProxy.isolatedStudio.processPid === process.pid || JSON.stringify(userProxy.isolatedStudio.lastResult) !== JSON.stringify({ env: null, key: false, inside: true })) return { ok: false, diff: 'user studio did not run in a separate restricted process' };
      await userHost.deactivate();
      const platform = Object.getOwnPropertyDescriptor(process, 'platform');
      if (!platform) return { ok: false, diff: 'platform descriptor unavailable' };
      try {
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
        let unavailable = false;
        try { await userHost.activate('sim-user'); } catch (error) { unavailable = error instanceof StudioBoundaryUnavailable; }
        if (!unavailable || existsSync(marker)) return { ok: false, diff: 'unsupported sandbox did not fail closed' };
      } finally { Object.defineProperty(process, 'platform', platform); }
      ctx.recorder.event('restricted-studio-recovery', { installed: 'restricted', update: 'restored', user: 'restricted', unsupported: 'refused', declaration: 'retained' });
      return { ok: true };
    } finally {
      await installed.deactivate(); await userHost.deactivate();
      resetPromptBankStoreForTests();
      if (oldData === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = oldData;
      if (oldSecret === undefined) delete process.env.SIM_STUDIO_HOST_SECRET; else process.env.SIM_STUDIO_HOST_SECRET = oldSecret;
    }
  },
}];
