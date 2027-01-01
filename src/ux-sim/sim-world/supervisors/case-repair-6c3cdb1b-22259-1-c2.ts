// Regression scene: installed executable studios must reach their isolated activation.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost, type HostHooks } from '../../../plugins/core/host.js';
import { isIsolatedStudioPlugin } from '../../../plugins/core/isolated-studio-runtime.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import type { SimWorldScenario } from '../types.js';

const hooks: HostHooks = { log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-6C3CDB1B-22259-1-C2',
  title: 'Executable studio discovery regression',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'studio-regression');
    const source = join(root, 'source');
    const userDir = join(root, 'user');
    mkdirSync(source, { recursive: true });
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({
      id: 'sim-installed', version: '1.0.0', main: './plugin.ts',
      studio: { id: 'sim-installed', name: { en: 'Outside Studio' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'home', menu: [{ id: 'home', label: { en: 'Home' }, open: 'home' }], elans: [], weaves: [], access: { mode: 'free' } },
    }));
    writeFileSync(join(source, 'plugin.ts'), "export default { onActivate() { return 'activated'; } };");
    const host = new PluginHost(hooks, null, { userDir, stateRoot: root, packsDir: join(root, 'packs') });
    try {
      await installPlugin(source, { root, yes: true });
      await host.discover();
      const entry = host.list().find(item => item.manifest.id === 'sim-installed');
      if (!entry || !isIsolatedStudioPlugin(entry.plugin)) return { ok: false, diff: 'installed executable studio did not reach the isolated proxy' };
      await host.activate('sim-installed');
      const proxy = entry.plugin as typeof entry.plugin & { isolatedStudio: { lastResult: unknown } };
      if (proxy.isolatedStudio.lastResult !== 'activated') return { ok: false, diff: 'installed studio activation did not reach its entry' };
      return { ok: true };
    } finally {
      await host.deactivate();
      resetPromptBankStoreForTests();
    }
  },
}];
