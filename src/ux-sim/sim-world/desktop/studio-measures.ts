// Partial evidence: successful studio startup is measured locally; other measures are not yet implemented.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-MEASURES',
  title: 'Successful studio startups are measured locally',
  async run(ctx) {
    const userDir = join(ctx.universeRoot, 'user');
    const dir = join(userDir, 'example');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: 'example', version: '1.0.0', main: './plugin.ts', studio: { id: 'example', name: { en: 'Example' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } } }));
    writeFileSync(join(dir, 'plugin.ts'), "export default { name: 'example', version: '1.0.0', initialState: () => ({}), panes: {} };");
    const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir, stateRoot: ctx.universeRoot, packsDir: join(ctx.universeRoot, 'packs') });
    await host.discover();
    await host.activate('example');
    await host.activate('example');
    const rows = readFileSync(join(ctx.universeRoot, 'studio-measures', 'startup.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const ok = rows.length === 1 && rows[0].studio === 'example' && Object.keys(rows[0]).sort().join(',') === 'at,elapsedMs,studio' && typeof rows[0].elapsedMs === 'number' && rows[0].elapsedMs >= 0;
    ctx.recorder.event('studio-startup', { ok });
    await host.deactivateAll();
    const installRoot = join(ctx.universeRoot, 'install-state');
    await installPlugin(dir, { root: installRoot, yes: true });
    let duplicateRejected = false;
    try { await installPlugin(dir, { root: installRoot, yes: true }); } catch { duplicateRejected = true; }
    const deniedDir = join(ctx.universeRoot, 'denied');
    mkdirSync(deniedDir, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    manifest.version = '2.0.0';
    manifest.capabilities = ['fs:write'];
    writeFileSync(join(deniedDir, 'plugin.json'), JSON.stringify(manifest));
    writeFileSync(join(deniedDir, 'plugin.ts'), "export default { name: 'example', version: '2.0.0', initialState: () => ({}), panes: {} };");
    let denied = false;
    try { await installPlugin(deniedDir, { root: installRoot, consent: async () => false }); } catch { denied = true; }
    const result = await simCli(['plugin', 'studio-installs'], { allowPaths: [['plugin', 'studio-installs']], stateRoot: installRoot });
    const events = readFileSync(join(installRoot, 'studio-measures', 'installs.jsonl'), 'utf8');
    const installsOk = duplicateRejected && denied && result.exitCode === 0 && result.stdout.trim() === 'example: 1/2 successful (50.0%)' && !events.includes('fs:write');
    ctx.recorder.event('studio-installs', { ok: installsOk });
    return ok && installsOk ? { ok: true } : simWorldFailure('startup or install success share was not recorded locally without content');
  },
}];
