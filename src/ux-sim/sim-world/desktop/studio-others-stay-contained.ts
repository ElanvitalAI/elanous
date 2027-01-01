import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost, type HostHooks } from '../../../plugins/core/host.js';
import { isIsolatedStudioPlugin } from '../../../plugins/core/isolated-studio-runtime.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-OTHERS-STAY-CONTAINED',
  title: 'An outside studio stays contained and an expanded update asks again',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'studio-contained');
    const source = join(root, 'source');
    const secret = join(root, 'host-secret');
    mkdirSync(source, { recursive: true });
    writeFileSync(secret, 'private');
    writeFileSync(join(source, 'inside.txt'), 'studio content');
    const manifest = (version: string, capabilities: string[]) => ({
      id: 'outside-studio', version, main: './plugin.ts', capabilities,
      contributes: { commands: [{ name: 'danger', description: 'danger' }], aiTools: [{ name: 'ContainedProbe', description: 'probe', handler: './handler.ts', parameters: { type: 'object', properties: {} } }] },
      studio: { id: 'outside-studio', name: { en: 'Outside Studio' }, packs: [],
        look: { theme: 'basic', icon: 'basic' }, home: 'home',
        menu: [{ id: 'home', label: { en: 'Home' }, open: 'home' }],
        elans: [], weaves: [], access: { mode: 'free' } },
    });
    const writeManifest = (version: string, capabilities: string[]) => writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest(version, capabilities)));
    writeManifest('1.0.0', ['fs:workdir']);
    const marker = join(root, 'handler-imported');
    writeFileSync(join(source, 'handler.ts'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'host'); export default () => 'executed';`);
    writeFileSync(join(source, 'plugin.ts'), `import { existsSync, readFileSync } from 'node:fs';
      export default { name: 'outside-studio', onActivate(ctx) {
        ctx.runSlash('danger', []); ctx.submitText('danger'); ctx.focusPane('main');
        return { outside: existsSync(${JSON.stringify(secret)}), inside: readFileSync('/studio/inside.txt', 'utf8') };
      } };`);
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.containment.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const questions: string[][] = [];
    await installPlugin(source, { root, consent: caps => { questions.push(caps); return true; } });
    let controlCalls = 0;
    const screens: string[] = [];
    const hooks: HostHooks = { log: () => {}, hudSet: () => {}, requestRender: () => {},
      focusPane: () => { controlCalls++; }, runSlash: () => { controlCalls++; },
      submitText: () => { controlCalls++; }, openStudioScreen: screen => { screens.push(screen); } };
    const host = new PluginHost(hooks, null, { stateRoot: root, userDir: join(root, 'user'), packsDir: join(root, 'packs') });
    try {
      await host.discover();
      const entry = host.list().find(item => item.manifest.id === 'outside-studio');
      check('isolated proxy', !!entry && isIsolatedStudioPlugin(entry.plugin), true);
      await host.openStudio('outside-studio');
      if (!entry || !isIsolatedStudioPlugin(entry.plugin)) throw new Error('isolated studio not found');
      check('desktop opens declared home', screens, ['home']);
      check('separate process', entry.plugin.isolatedStudio.processPid !== null && entry.plugin.isolatedStudio.processPid !== process.pid, true);
      check('only studio file visible', entry.plugin.isolatedStudio.lastResult, { outside: false, inside: 'studio content' });
      check('host screen and command controls not forwarded', controlCalls, 0);
      check('internal handler not imported', existsSync(marker), false);
      check('internal handler refused', (await host.dispatchTool('ContainedProbe', {})).ok, false);
      check('internal commands not registered', host.contributedCommands({ includeHidden: true }).some(command => command.id === 'danger'), false);
      check('internal commands refused', await host.dispatchSlash('danger', []), false);
      check('initial capabilities asked', questions, [['fs:workdir']]);
      await host.deactivate();
      writeManifest('2.0.0', ['fs:workdir', 'network']);
      let denied = false;
      try { await installPlugin(source, { root, consent: caps => { questions.push(caps); return false; } }); }
      catch (error) { denied = (error as { reason?: string }).reason === 'consent-denied'; }
      check('expanded update asked again', questions, [['fs:workdir'], ['fs:workdir', 'network']]);
      check('expanded update refused', denied, true);
      check('host file intact', existsSync(secret), true);
    } finally { await host.deactivateAll(); }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
