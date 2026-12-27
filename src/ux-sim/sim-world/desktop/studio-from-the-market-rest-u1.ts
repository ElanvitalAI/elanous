import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateIndexKeyPair, signIndex, verifyIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { installPlugin, listInstalledPlugins, removePlugin } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** STUDIO-FROM-THE-MARKET-REST-U1 — the remaining piece of STUDIO-FROM-THE-MARKET:
 *  found → taken with its signature checked → opened (screens included) → updated to a new edition → removed,
 *  while the already delivered piece (declaration-only studios, the basic studio) stays as it is. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-FROM-THE-MARKET-REST-U1',
  title: 'A studio is found in a signed market, taken with its signature checked, opened with screens, updated and removed',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = ctx.universeRoot;
    const base = join(root, 'studio-u1');
    const market = join(base, 'markets', 'fixture');
    mkdirSync(market, { recursive: true });

    // The real Atelier declaration, under a name and studio id the built-in folder does not have.
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8')) as Record<string, unknown> & { studio: Record<string, unknown> };
    const makeEdition = (version: string, menuOpens: string[]) => {
      const source = join(base, 'source', `u1-${version}`);
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({
        ...atelier, id: 'u1-studio-plugin', version,
        studio: { ...atelier.studio, id: 'u1-studio', name: { en: 'U1 Studio', ko: 'U1 스튜디오' },
          menu: menuOpens.map(open => ({ id: open, label: { en: open[0]!.toUpperCase() + open.slice(1) }, open })) },
      }));
      const bytes = packDirDeterministic(source);
      const row = { name: 'u1-studio-plugin', version, source: { source: 'local', path: 'source' },
        artifact: { key: `u1-${version}.tgz`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
        'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } };
      writeFileSync(join(market, `u1-${version}.tgz`), bytes);
      return { version, bytes, row };
    };
    const buildIndex = (sequence: number, row: ReturnType<typeof makeEdition>['row']) =>
      Buffer.from(JSON.stringify({ name: 'fixture', interface: { displayName: 'Fixture' }, sequence, plugins: [row] }));
    const publish = (indexBytes: Uint8Array, keys: { keyId: string; privateKeyPem: string }) => {
      writeFileSync(join(market, 'marketplace.json'), indexBytes);
      writeFileSync(join(market, 'index.sig'), signIndex(indexBytes, keys.privateKeyPem, keys.keyId));
    };

    // Two editions: the installed one (0.9.1, Canvas only) and a newer edition (1.0.0, + Storyboard).
    const v1 = makeEdition('0.9.1', ['canvas']);
    const v2 = makeEdition('1.0.0', ['canvas', 'storyboard']);
    const index1 = buildIndex(1, v1.row);
    const index2 = buildIndex(2, v2.row);
    const keys = generateIndexKeyPair();
    const trustedKeys = [{ keyId: keys.keyId, publicKey: keys.publicKey }];
    publish(index1, keys);

    const install = () => installPlugin('u1-studio-plugin@fixture', {
      root, marketDir: join(base, 'markets'), configPath: join(base, 'config.json'), yes: true, trustedKeys,
      fetcher: (async () => { throw new Error('offline fixture'); }) as unknown as typeof fetch,
    });
    const studios = async () => {
      const messages: string[] = [];
      const host = new PluginHost({ log: m => messages.push(m), hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: join(base, 'user'), packsDir: join(base, 'packs'), stateRoot: root });
      await host.discover();
      return host.listStudios().map(studio => ({ id: studio.id, home: studio.home, menu: studio.menu.map(row => row.open) }));
    };
    const installed = () => listInstalledPlugins(root).map(plugin => plugin.name).sort();

    // FOUND — the published market is found and its signature is checked before anything is taken.
    const marketplaceBytes = readFileSync(join(market, 'marketplace.json'));
    const found = verifyIndex({ marketplaceBytes, signatureText: readFileSync(join(market, 'index.sig'), 'utf8'), trustedKeys });
    check('the market is found and its signature passes', found.ok ? [found.ok, found.sequence] : [found.ok, found.reason], [true, 1]);
    check('the studio is on the found shelf', found.ok ? [found.index.plugins[0]?.name, found.index.plugins[0]?.version] : ['absent'], ['u1-studio-plugin', '0.9.1']);
    check('nothing installed yet', installed(), []);

    // A plugin without a studio declaration (the already delivered piece) is installed first and must not be disturbed.
    const legacyDir = join(base, 'legacy');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'plugin.json'), JSON.stringify({ id: 'u1-legacy', name: 'Legacy' }));
    // A plugin without a studio needs its code: no declaration means the default entry is required.
    writeFileSync(join(legacyDir, 'plugin.ts'), 'export default { name: "Legacy" };');
    await installPlugin(legacyDir, { root, configPath: join(base, 'config.json'), yes: true });
    check('a plugin without a studio is installed beside it', installed(), ['u1-legacy']);

    // TAKEN + OPENED (screens included) — install from the signed market and open the studio it declares.
    await install();
    check('taken from the signed market', installed(), ['u1-legacy', 'u1-studio-plugin']);
    const opened = (await studios()).find(studio => studio.id === 'u1-studio');
    check('opened with its screens', opened ? [opened.home, opened.menu] : ['missing'], ['canvas', ['canvas']]);

    // The same edition twice is refused — an update needs a new edition.
    let refused = '';
    try { await install(); } catch (error) { refused = String(error); }
    check('the same edition twice is refused', refused.includes('plugin already installed: u1-studio-plugin@0.9.1'), true);

    // UPDATED — the market publishes edition 2; installing it puts the new edition beside the old one.
    publish(index2, keys);
    await install();
    const editions = listInstalledPlugins(root).filter(plugin => plugin.name === 'u1-studio-plugin').map(plugin => plugin.version);
    const updated = (await studios()).filter(studio => studio.id === 'u1-studio');
    check('the new edition is installed', editions, ['0.9.1', '1.0.0']);
    check('the studio now opens with the new edition\'s screens', updated.some(studio => studio.home === 'canvas' && JSON.stringify(studio.menu) === JSON.stringify(['canvas', 'storyboard'])), true);

    // An older shelf must not replace the edition already installed (sequence rollback is refused).
    const stale = verifyIndex({ marketplaceBytes: index1, signatureText: signIndex(index1, keys.privateKeyPem, keys.keyId), trustedKeys, lastSequence: 2 });
    check('an older edition is refused as a rollback', stale.ok ? stale.sequence : stale.reason, 'sequence-rollback');

    // REMOVED — the studio is removed (every installed row of it); the plugin without a studio and the basic studio stay as they are.
    check('removed', removePlugin('u1-studio-plugin', root), 2);
    const end = await studios();
    check('only the plugin without a studio remains', installed(), ['u1-legacy']);
    check('the studio is gone from the list', end.some(studio => studio.id === 'u1-studio'), false);
    check('the basic studio still opens first', end[0]?.id, 'basic');
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
