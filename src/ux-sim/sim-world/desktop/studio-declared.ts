import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { buildPluginCard, runPluginSelfTest, verifyPluginPackage } from '../../../plugins/core/plugin-inspect-verify.js';
import { installPlugin, listInstalledPlugins, removePlugin } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-DECLARED',
  title: 'Studio declarations load and reject unknown packs',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = join(ctx.universeRoot, 'studio-fixtures');
    mkdirSync(root, { recursive: true });
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8'));
    const make = (name: string, value: unknown, code?: string) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify(value));
      if (code) writeFileSync(join(dir, 'plugin.ts'), code);
    };
    const code = (name: string) => `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(root, `${name}.loaded`))}, 'loaded'); export default { name: ${JSON.stringify(name)} };`;
    // An invalid pack ID is rejected at discovery; a valid but absent pack remains visible.
    make('unknown-pack', { ...atelier, id: 'unknown-pack', studio: { ...atelier.studio, id: 'unknown-pack-studio', packs: ['missing-pack '] } }, code('unknown-pack'));
    make('missing-pack-visible', { ...atelier, id: 'missing-pack-visible', studio: { ...atelier.studio, id: 'missing-pack-visible-studio', packs: ['missing-pack'] } });
    make('atelier-missing-pack', { ...atelier, id: 'atelier-missing-pack', studio: { ...atelier.studio, id: 'atelier', packs: ['missing-pack'] } });
    make('bad-mode', { ...atelier, id: 'bad-mode', studio: { ...atelier.studio, id: 'bad-mode-studio', access: { mode: 'freemium' } } }, code('bad-mode'));
    make('legacy', { id: 'legacy', name: 'Legacy' }, code('legacy'));
    const messages: string[] = [];
    const host = new PluginHost({ log: m => messages.push(m), hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: root, packsDir: join(root, 'packs') });
    await host.discover();
    const studios = host.listStudios();
    const studio = studios.find(value => value.id === 'atelier');
    const card = buildPluginCard(join(import.meta.dir, '../../../../plugins/atelier-studio'));
    check('inspect shows declaration', card.studio, atelier.studio);
    check('list starts with basic', studios[0]?.id, 'basic');
    check('atelier declared', studio && { packs: studio.packs, look: studio.look, home: studio.home, menu: studio.menu.map(row => row.open), elans: studio.elans, weaves: studio.weaves, access: studio.access }, { packs: ['pavilion', 'motion'], look: { theme: 'atelier', icon: 'atelier' }, home: 'canvas', menu: ['canvas', 'storyboard', 'pavilion'], elans: [], weaves: ['motion/*'], access: { mode: 'free' } });
    check('unknown pack remains visible', studios.find(s => s.id === 'missing-pack-visible-studio')?.missingPacks, ['missing-pack']);
    check('unknown pack remains visible for atelier', studios.find(s => s.id === 'atelier' && s.missingPacks.includes('missing-pack'))?.missingPacks, ['missing-pack']);
    check('E1: Everything that desktop/STUDIO-DECLARED checks today still holds', failures.length === 0, true);
    const invalidPackMessage = messages.find(m => m.includes('missing-pack ')) ?? messages.join('\n');
    check('invalid pack refusal names place and word', invalidPackMessage.match(/studio\.packs\[0\]: invalid id "missing-pack "/)?.[0] ?? invalidPackMessage, 'studio.packs[0]: invalid id "missing-pack "');
    let activationError = 'activation succeeded';
    try {
      await host.activate('missing-pack-visible');
    } catch (error) {
      activationError = error instanceof Error ? error.message : String(error);
    }
    check('missing pack activation refusal names place and word', activationError.match(/studio\.packs\[0\]: unknown "missing-pack"/)?.[0] ?? activationError, 'studio.packs[0]: unknown "missing-pack"');
    check('unknown access refused', messages.some(m => m.includes('studio.access.mode') && m.includes('freemium')), true);
    for (const id of ['unknown-pack', 'bad-mode']) {
      check(`${id} not listed`, host.list().some(entry => entry.manifest.id === id), false);
      check(`${id} code not loaded`, existsSync(join(root, `${id}.loaded`)), false);
    }
    check('legacy plugin loaded', host.list().some(entry => entry.manifest.id === 'legacy'), true);
    // Discovery lists legacy plugins without prescribing when their code executes.
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}, {
  id: 'STUDIO-INSTALLS-FROM-MARKET',
  title: 'A studio plugin installs from a signed market, shows in the list and is removed',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = realpathSync(ctx.universeRoot);
    const base = join(root, 'studio-market');
    const market = join(base, 'markets', 'fixture');
    mkdirSync(market, { recursive: true });
    // The real Atelier declaration, under names the built-in folder does not have. The second one names a pack nobody has.
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8'));
    const rows = [['market-studio', atelier.studio.packs], ['far-studio', ['missing-pack']]].map(([name, packs]) => {
      const source = join(base, 'source', String(name));
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({ ...atelier, id: name, studio: { ...atelier.studio, id: name, packs } }));
      const bytes = packDirDeterministic(source);
      writeFileSync(join(market, `${name}.tgz`), bytes);
      return { name, version: atelier.version, source: { source: 'local', path: 'source' },
        artifact: { key: `${name}.tgz`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
        'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } };
    });
    const index = Buffer.from(JSON.stringify({ name: 'fixture', interface: { displayName: 'Fixture' }, sequence: 1, plugins: rows }));
    const keys = generateIndexKeyPair();
    writeFileSync(join(market, 'marketplace.json'), index);
    writeFileSync(join(market, 'index.sig'), signIndex(index, keys.privateKeyPem, keys.keyId));
    const install = (name: string) => installPlugin(`${name}@fixture`, {
      root, marketDir: join(base, 'markets'), configPath: join(base, 'config.json'), yes: true,
      trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }],
      fetcher: (async () => { throw new Error('offline fixture'); }) as unknown as typeof fetch,
    });
    const messages: string[] = [];
    const studios = async () => {
      const host = new PluginHost({ log: m => messages.push(m), hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: join(base, 'user'), packsDir: join(base, 'packs'), stateRoot: root });
      await host.discover();
      return host.listStudios().map(studio => studio.id).filter(id => id.endsWith('-studio'));
    };
    const installed = () => listInstalledPlugins(root).map(plugin => plugin.name).sort();

    check('nothing before', [installed(), await studios()], [[], []]);
    const plugin = await install('market-studio');
    await install('far-studio');
    check('both are installed', installed(), ['far-studio', 'market-studio']);
    check('both studios are in the list', (await studios()).sort(), ['far-studio', 'market-studio']);
    check('verify passes without code', verifyPluginPackage(plugin.path).reasons, []);
    check('self-test passes without code', (await runPluginSelfTest(plugin.path)).cases.map(row => [row.id, row.ok]), [['studio-declared', true]]);
    // The same two packages in every manifest place: no `main` is a studio without code, a written `main` that is missing is a fault.
    for (const place of ['plugin.json', '.elanous-plugin/plugin.json', '.codex-plugin/plugin.json']) {
      for (const written of [false, true]) {
        const id = `place-${place.split('/').length > 1 ? place.slice(1, 6) : 'root'}-${written ? 'main' : 'bare'}`;
        const dir = join(base, 'user', id);
        mkdirSync(dirname(join(dir, place)), { recursive: true });
        writeFileSync(join(dir, place), JSON.stringify({ ...atelier, id, studio: { ...atelier.studio, id: `${id}-studio` }, ...(written ? { main: './plugin.ts' } : {}) }));
        const fault = written ? ['declared entrypoint missing: ./plugin.ts'] : [];
        check(`verify ${id}`, verifyPluginPackage(dir).reasons, fault);
        check(`self-test ${id}`, (await runPluginSelfTest(dir)).ok, !written);
        check(`listed ${id}`, (await studios()).includes(`${id}-studio`), !written);
        let refused = '';
        try { await installPlugin(dir, { root: join(base, 'other-state'), configPath: join(base, 'config.json'), yes: true }); } catch (error) { refused = String(error); }
        check(`install ${id}`, written ? refused.includes('plugin main not found') : refused, written ? true : '');
        rmSync(dir, { recursive: true, force: true });
      }
    }
    check('removed', [removePlugin('market-studio', root), removePlugin('far-studio', root)], [1, 1]);
    check('nothing after', [installed(), await studios()], [[], []]);
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
