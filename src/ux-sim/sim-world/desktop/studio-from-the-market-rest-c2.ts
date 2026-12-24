import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { packDirDeterministic } from '../../../market/tgz.js';
import { installPlugin, listInstalledPlugins } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-FROM-THE-MARKET-REST-C2',
  title: 'Reject modified studio archives and invalid signatures',
  async run(ctx) {
    const root = ctx.universeRoot;
    const source = join(root, 'source');
    const market = join(root, 'markets', 'fixture');
    const marker = join(root, 'executed');
    mkdirSync(source, { recursive: true });
    mkdirSync(market, { recursive: true });
    const atelier = JSON.parse(readFileSync(join(import.meta.dir, '../../../../plugins/atelier-studio/plugin.json'), 'utf8'));
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ ...atelier, id: 'market-studio', main: './plugin.ts' }));
    writeFileSync(join(source, 'plugin.ts'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); export default {};`);
    const archive = packDirDeterministic(source);
    const index = Buffer.from(JSON.stringify({ name: 'fixture', interface: { displayName: 'Fixture' }, sequence: 1, plugins: [{
      name: 'market-studio', version: atelier.version, source: { source: 'local', path: 'source' },
      artifact: { key: 'studio.tgz', bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex') },
      'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } },
    }] }));
    const keys = generateIndexKeyPair();
    const otherKeys = generateIndexKeyPair();
    const signature = signIndex(index, keys.privateKeyPem, keys.keyId);
    writeFileSync(join(market, 'marketplace.json'), index);
    writeFileSync(join(market, 'index.sig'), signature);
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const attempt = async (name: string) => {
      const installRoot = join(root, name);
      let reason = 'accepted';
      try {
        await installPlugin('market-studio@fixture', { root: installRoot, marketDir: join(root, 'markets'), yes: true,
          trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }] });
      } catch (error) { reason = (error as { reason?: string }).reason ?? 'unknown'; }
      return [reason, listInstalledPlugins(installRoot).length, existsSync(marker)];
    };
    writeFileSync(join(source, 'extra.txt'), 'changed');
    const changed = packDirDeterministic(source);
    writeFileSync(join(market, 'studio.tgz'), changed);
    check('changed archive refused before code', await attempt('changed'), ['scan', 0, false]);
    writeFileSync(join(market, 'studio.tgz'), archive);
    writeFileSync(join(market, 'index.sig'), signIndex(index, otherKeys.privateKeyPem, keys.keyId));
    check('wrong signature refused before code', await attempt('bad-signature'), ['signature', 0, false]);
    writeFileSync(join(market, 'index.sig'), signature);
    check('valid signed studio still installs', await attempt('valid'), ['accepted', 1, false]);
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
