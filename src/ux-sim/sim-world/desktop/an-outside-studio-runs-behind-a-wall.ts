// FU-RECOVERY-A7612731B565C8065269-22153 — prove installed studios stay listed while
// their code enters only the product PluginHost's closed process boundary.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { PluginHost, type HostHooks } from '../../../plugins/core/host.js';
import { isIsolatedStudioPlugin } from '../../../plugins/core/isolated-studio-runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const hooks: HostHooks = { log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-OUTSIDE-STUDIO-RUNS-BEHIND-A-WALL',
  title: 'An outside studio is listed and runs behind a closed process wall',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'outside-studio-wall');
    const source = join(root, 'source');
    const outsideFile = join(root, 'host-only-secret');
    mkdirSync(source, { recursive: true });
    writeFileSync(outsideFile, 'host-only-key');
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({
      id: 'outside-studio', version: '1.0.0', main: './plugin.ts',
      studio: { id: 'outside-studio', name: { en: 'Outside Studio' }, packs: [],
        look: { theme: 'basic', icon: 'basic' }, home: 'home',
        menu: [{ id: 'home', label: { en: 'Home' }, open: 'home' }],
        elans: [], weaves: [], access: { mode: 'free' } },
    }));
    writeFileSync(join(source, 'plugin.ts'), `import { existsSync, readFileSync } from 'node:fs';
      export default { name: 'outside-studio', version: '1.0.0', initialState: () => ({}), panes: {},
        onActivate() { const outside = existsSync(${JSON.stringify(outsideFile)}); return {
          env: process.env.HOST_ONLY ?? null, outside, secret: outside ? readFileSync(${JSON.stringify(outsideFile)}, 'utf8') : null }; } };`);
    await installPlugin(source, { root, yes: true });
    const previousHostOnly = process.env.HOST_ONLY;
    process.env.HOST_ONLY = 'host-only-value';

    const host = new PluginHost(hooks, null, { userDir: join(root, 'empty-user'), stateRoot: root, packsDir: join(root, 'packs') });
    await host.discover();
    const listed = host.listStudios().some(studio => studio.id === 'outside-studio');
    const entry = host.list().find(item => item.manifest.id === 'outside-studio');
    const isolated = entry ? isIsolatedStudioPlugin(entry.plugin) : false;
    if (!listed || !entry || !isolated) {
      return simWorldFailure('The installed studio was not listed through the real plugin host', 'The installed studio was not listed through the real plugin host');
    }
    await host.activate('outside-studio');
    const runtime = entry.plugin as typeof entry.plugin & { isolatedStudio: { processPid: number | null; lastResult: unknown } };
    const result = runtime.isolatedStudio.lastResult as { env: string | null; outside: boolean; secret: string | null };
    const checks = {
      listedThroughHost: listed,
      separateProcess: runtime.isolatedStudio.processPid !== process.pid,
      environmentHidden: result.env === null,
      outsideFileHidden: result.outside === false && result.secret === null,
    };
    ctx.recorder.event('desktop.outside-studio.wall', { checks, pid: runtime.isolatedStudio.processPid });
    await host.deactivate();
    if (previousHostOnly === undefined) delete process.env.HOST_ONLY;
    else process.env.HOST_ONLY = previousHostOnly;
    if (!checks.separateProcess || !checks.environmentHidden || !checks.outsideFileHidden) {
      return simWorldFailure('Outside studio code escaped its closed process wall', 'Outside studio code escaped its closed process wall');
    }
    return { ok: true };
  },
}];
