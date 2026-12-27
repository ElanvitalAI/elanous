import { createHash } from 'node:crypto';
import { renderStudioList } from '../../../../apps/pwa/src/components/shell/studio-list-render.js';
import { handleStudiosGet } from '../../../nexus/api/plugins-market.js';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-KNOWS-MARKET-PACKS',
  title: 'Market knowledge packs are known to studio discovery',
  async run(ctx) {
    const root = realpathSync(ctx.universeRoot);
    const base = join(root, 'fixture');
    const market = join(base, 'markets', 'fixture');
    const studio = join(base, 'studio');
    const carrier = join(base, 'carrier');
    const pack = join(base, 'pack');
    for (const dir of [market, studio, carrier, pack]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(studio, 'plugin.json'), JSON.stringify({ id: 'market-studio', version: '1.0.0', studio: {
      id: 'market-studio', name: { en: 'Market Studio' }, packs: ['facts-pack', 'never-pack'], look: { theme: 'basic', icon: 'basic' },
      home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' },
    } }));
    const readyStudio = join(base, 'ready');
    mkdirSync(readyStudio);
    writeFileSync(join(readyStudio, 'plugin.json'), JSON.stringify({ id: 'ready-studio', version: '1.0.0', studio: {
      id: 'ready-studio', name: { en: 'Ready Studio' }, packs: ['facts-pack'], look: { theme: 'basic', icon: 'basic' },
      home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' },
    } }));
    writeFileSync(join(carrier, 'plugin.json'), JSON.stringify({ id: 'carrier', version: '1.0.0', main: './plugin.ts', requires: { knowledgePacks: ['facts-pack'] } }));
    writeFileSync(join(carrier, 'plugin.ts'), 'export default {}');
    writeFileSync(join(pack, 'facts.txt'), 'fixture');
    const artifact = (name: string, dir: string) => {
      const bytes = packDirDeterministic(dir);
      writeFileSync(join(market, `${name}.tgz`), bytes);
      return { key: `${name}.tgz`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const plugin = (name: string, dir: string) => ({ name, version: '1.0.0', source: { source: 'local', path: 'source' }, artifact: artifact(name, dir), 'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } });
    const index = Buffer.from(JSON.stringify({ name: 'fixture', interface: { displayName: 'Fixture' }, sequence: 1,
      plugins: [plugin('market-studio', studio), plugin('ready-studio', readyStudio), plugin('carrier', carrier)],
      knowledgePacks: [{ name: 'facts-pack', version: '1.0.0', visibility: 'public', artifact: artifact('facts-pack', pack) }] }));
    const keys = generateIndexKeyPair();
    writeFileSync(join(market, 'marketplace.json'), index);
    writeFileSync(join(market, 'index.sig'), signIndex(index, keys.privateKeyPem, keys.keyId));
    const opts = { root, marketDir: join(base, 'markets'), configPath: join(base, 'config.json'), yes: true,
      trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }], fetcher: (async () => { throw new Error('offline fixture'); }) as unknown as typeof fetch };
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const before = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: join(base, 'user'), packsDir: join(base, 'packs'), stateRoot: root });
      const listed = async () => { await host.discover(); const row = host.listStudios().find(item => item.id === 'market-studio'); return row && { id: row.id, missingPacks: row.missingPacks }; };
      const screen = async () => {
        const response = await handleStudiosGet(new Request('http://localhost/v1/studios', { headers: { authorization: 'Bearer fixture-token' } }), { bearerToken: 'fixture-token' }, root);
        check('studio API responds', response.status, 200);
        if (!response.ok) return '';
        const body = await response.json() as { studios: Array<{ id: string; name: { en: string }; missingPacks: string[] }> };
        return renderStudioList(body.studios.filter(item => item.id === 'market-studio')).replace(/<[^>]+>/gu, '|').replace(/\|+/gu, '|'); // the words on the screen
      };
      await installPlugin('market-studio@fixture', opts);
      await installPlugin('ready-studio@fixture', opts);
      check('studio before pack remains visible', await listed(), { id: 'market-studio', missingPacks: ['facts-pack', 'never-pack'] });
      let activationError = '';
      try { await host.activate('market-studio'); } catch (error) { activationError = String(error); }
      check('missing pack prevents activation', activationError.includes('This studio needs a pack that is not installed: facts-pack, never-pack'), true);
      check('never installed packs shown on screen', await screen(), '|Market Studio| · Get|This studio needs a pack that is not installed: facts-pack, never-pack|');
      await installPlugin('carrier@fixture', opts);
      check('only absent pack named after install', await listed(), { id: 'market-studio', missingPacks: ['never-pack'] });
      check('market pack offers complete studio', host.listStudios().find(item => item.id === 'ready-studio')?.missingPacks, []);
      await host.activate('ready-studio');
      check('offered studio activates', host.isActive('ready-studio'), true);
      await host.deactivate('ready-studio');
      check('only missing pack shown on screen', await screen(), '|Market Studio| · Get|This studio needs a pack that is not installed: never-pack|');
      check('rediscovery remains visible', await listed(), { id: 'market-studio', missingPacks: ['never-pack'] });
      rmSync(join(root, 'knowledge-packs', 'fixture', 'facts-pack', '1.0.0'), { recursive: true });
      check('removed pack named', await listed(), { id: 'market-studio', missingPacks: ['facts-pack', 'never-pack'] });
      check('removed pack makes complete studio unavailable', host.listStudios().find(item => item.id === 'ready-studio')?.missingPacks, ['facts-pack']);
      let removedError = '';
      try { await host.activate('ready-studio'); } catch (error) { removedError = String(error); }
      check('removed pack prevents activation', removedError.includes('This studio needs a pack that is not installed: facts-pack'), true);
      check('removed pack shown on screen', await screen(), '|Market Studio| · Get|This studio needs a pack that is not installed: facts-pack, never-pack|');
    } finally {
      if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before;
    }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
