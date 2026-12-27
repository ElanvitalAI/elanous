import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { loadPluginManifestFromDir } from '../../../plugins/core/manifest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as original } from './studio-declared.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-STUDIO-DECLARED',
  title: 'A listed studio refuses an unknown pack until it is installed',
  async run(ctx) {
    // Run the original scene itself, not a copy of its assertions.
    const prior = await original.find(s => s.id === 'STUDIO-DECLARED')!.run(ctx);
    if (!prior.ok) return prior;
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const base = join(ctx.universeRoot, 'promise-studio');
    const user = join(base, 'user');
    const dir = join(user, 'promise');
    const packs = join(base, 'packs');
    mkdirSync(dir, { recursive: true });
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8'));
    const declaration = { ...atelier, id: 'promise', studio: { ...atelier.studio, id: 'promise-studio', packs: ['pavilion', 'promise-missing-pack'] } };
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify(declaration));
    const bad = join(base, 'bad-mode');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'plugin.json'), JSON.stringify({ ...declaration, studio: { ...declaration.studio, access: { mode: 'freemium' } } }));
    let modeError = '';
    try { loadPluginManifestFromDir(bad, {}); } catch (error) { modeError = String(error); }
    check('manifest refuses unknown mode with place and word', modeError.includes('studio.access.mode: "freemium"'), true);
    const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: user, packsDir: packs, stateRoot: base });
    await host.discover();
    check('missing pack listed', host.listStudios().find(s => s.id === 'promise-studio')?.missingPacks, ['promise-missing-pack']);
    let error = '';
    try { await host.activate('promise'); } catch (e) { error = String(e); }
    check('switch names indexed missing pack', error.includes('studio.packs[1]: unknown "promise-missing-pack"'), true);
    check('refused studio not active', host.isActive('promise'), false);
    mkdirSync(join(packs, 'promise-missing-pack'), { recursive: true });
    writeFileSync(join(packs, 'promise-missing-pack', 'knowledge-pack.json'), '{}');
    check('installed pack no longer missing', host.listStudios().find(s => s.id === 'promise-studio')?.missingPacks, []);
    await host.activate('promise');
    check('studio activates after install', host.isActive('promise'), true);
    await host.deactivate('promise');
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
