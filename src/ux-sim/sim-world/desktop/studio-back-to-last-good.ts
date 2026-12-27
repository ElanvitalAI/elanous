// Exercise failure recovery through installation and the real plugin host.
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-BACK-TO-LAST-GOOD',
  title: 'An installed studio update is discovered',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    const userDir = join(ctx.universeRoot, 'user');
    mkdirSync(userDir, { recursive: true });
    const studio = { id: 'sample-studio', name: { en: 'Sample' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } };
    const messages: string[] = [];
    async function install(version: string, broken: boolean) {
      const source = join(ctx.universeRoot, `source-${version}`);
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'sample-studio', version, studio, main: './plugin.ts' }));
      writeFileSync(join(source, 'plugin.ts'), `export default { name: 'sample-studio', version: '${version}', panes: {}, initialState() { ${broken ? "throw new Error('broken studio')" : 'return {}'}; } };`);
      await installPlugin(source, { root, yes: true });
    }
    const host = new PluginHost({ log(message) { messages.push(message); }, hudSet() {}, requestRender() {}, focusPane() {} }, null, { userDir, stateRoot: root });
    const peerSource = join(ctx.universeRoot, 'peer-source');
    mkdirSync(peerSource, { recursive: true });
    const peerStudio = { ...studio, id: 'peer-studio', name: { en: 'Peer' } };
    writeFileSync(join(peerSource, 'plugin.json'), JSON.stringify({ id: 'peer-studio', version: '7.0.0', studio: peerStudio }));
    await installPlugin(peerSource, { root, yes: true });
    const appVersionFile = join(ctx.universeRoot, 'app-version');
    writeFileSync(appVersionFile, '4.0.27');
    await install('1.0.0', false);
    await host.discover();
    await host.activate('sample-studio');
    await host.deactivate('sample-studio');
    await install('2.0.0', true);
    await host.discover();
    if (host.list().find(entry => entry.manifest.id === 'sample-studio')?.manifest.version !== '2.0.0') return simWorldFailure('old version selected before failure', 'New version was not selected');
    let firstFailed = false;
    try { await host.activate('sample-studio'); } catch { firstFailed = true; }
    if (!firstFailed || host.list().find(entry => entry.manifest.id === 'sample-studio')?.manifest.version !== '2.0.0') return simWorldFailure('first failure did not stay on candidate', 'First failure must not restore');
    await host.activate('sample-studio');
    const version = host.list().find(entry => entry.manifest.id === 'sample-studio')?.manifest.version;
    ctx.recorder.event('studio.restored', { version, messages });
    if (version !== '1.0.0' || host.active()?.name !== 'sample-studio') return simWorldFailure(`restored ${version}`, 'The studio did not restore and activate its last good version');
    if (host.list().find(entry => entry.manifest.id === 'peer-studio')?.manifest.version !== '7.0.0' || readFileSync(appVersionFile, 'utf8') !== '4.0.27') return simWorldFailure('peer or app version changed', 'Rollback changed an unrelated version');
    if (messages.filter(line => line === 'Restored studio Sample to version 1.0.0.').length !== 1) return simWorldFailure(JSON.stringify(messages), 'The restored version was not announced');
    await host.deactivate('sample-studio');
    const restarted = new PluginHost({ log() {}, hudSet() {}, requestRender() {}, focusPane() {} }, null, { userDir, stateRoot: root });
    await restarted.discover();
    if (restarted.list().find(entry => entry.manifest.id === 'sample-studio')?.manifest.version !== '1.0.0') return simWorldFailure('rollback lost after restart', 'Restored version must persist');
    return { ok: true };
  },
}];
