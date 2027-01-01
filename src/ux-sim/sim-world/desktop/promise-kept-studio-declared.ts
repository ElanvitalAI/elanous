import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { loadPluginManifestFromDir } from '../../../plugins/core/manifest.js';
import { resetPromptBankStoreForTests } from '../../../prompt-bank/store.js';
import { simWorldScenarios as original } from './studio-declared.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function withPromptBank<T>(root: string, body: () => Promise<T>): Promise<T> {
  const previousDataHome = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = root;
  resetPromptBankStoreForTests();
  try { return await body(); }
  finally {
    resetPromptBankStoreForTests();
    if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previousDataHome;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-STUDIO-DECLARED',
  title: 'Discovery marks an unknown studio pack, and activation refuses it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'promise-kept-studio');
    return withPromptBank(root, async () => {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('promise-kept-studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = join(ctx.universeRoot, 'promise-kept-studio');
    mkdirSync(root, { recursive: true });
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8'));
    const make = (name: string, value: unknown, code?: string) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify(value));
      if (code) writeFileSync(join(dir, 'plugin.ts'), code);
    };
    make('valid-studio', { ...atelier, id: 'valid-studio', studio: { ...atelier.studio, id: 'valid-studio' } });
    make('unknown-pack', { ...atelier, id: 'unknown-pack', studio: { ...atelier.studio, id: 'unknown-pack', packs: ['missing-pack'] } }, 'export default { name: "Unknown pack" };');
    make('bad-mode', { ...atelier, id: 'bad-mode', studio: { ...atelier.studio, id: 'bad-mode', access: { mode: 'freemium' } } });
    make('legacy', { id: 'legacy', name: 'Legacy' }, 'export default { name: "Legacy" };');
    mkdirSync(join(root, 'state'), { recursive: true });
    const messages: string[] = [];
    const host = new PluginHost({ log: m => messages.push(m), hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: root, packsDir: join(root, 'packs'), stateRoot: join(root, 'state') });
    await host.discover();
    const studios = host.listStudios();
    const valid = studios.find(studio => studio.id === 'valid-studio');
    check('valid studio packs', valid?.packs, ['pavilion', 'motion']);
    check('valid studio look', valid?.look, { theme: 'atelier', icon: 'atelier' });
    check('valid studio home', valid?.home, 'canvas');
    check('valid studio menu', valid?.menu.map(row => row.open), ['canvas', 'storyboard', 'pavilion']);
    check('valid studio elans', valid?.elans, []);
    check('valid studio weaves', valid?.weaves, ['motion/*']);
    check('valid studio access', valid?.access, { mode: 'free' });
    const unknown = studios.find(studio => studio.id === 'unknown-pack');
    let activation = '';
    try { await host.activate('unknown-pack'); } catch (error) { activation = (error instanceof Error ? error.message : String(error)).split('\n').at(-1) ?? ''; }
    check('C1: A studio with an unknown pack or access mode is refused with the place and the word', activation.includes('studio.packs[0]') && activation.includes('"missing-pack"') && messages.some(m => m.includes('bad-mode') && m.includes('studio.access.mode') && m.includes('"freemium"')) && !studios.some(studio => studio.id === 'bad-mode'), true);
    check('U1: Discovery does not supply knownPacks, so a valid studio with an unknown pack can be listed with missingPacks rather than refused; activation later rejects it but does not identify studio.packs[0].', unknown?.missingPacks?.includes('missing-pack') === true && activation === 'studio.packs[0]: unknown "missing-pack"', true);
    check('plugin without a studio still loads', host.list().some(entry => entry.manifest.id === 'legacy' && entry.manifest.studio === undefined), true);
    {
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
    if (failures.length) return simWorldFailure(failures.join('\n'));
    }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    });
  },
}];
