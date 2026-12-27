import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishMarket } from '../../market/publish.js';
import { generateIndexKeyPair } from '../../market/signed-index.js';
import { PersonaRegistry } from '../../persona/registry.js';
import { installPlugin, removePlugin } from './plugin-install.js';

test('signed market bot templates become one independent bot; bad signatures are refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-pack-'));
  try {
    const dir = join(root, 'sources', 'bot-pack');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'bot-pack', version: '1.0.0', description: 'Bot', contributes: { bots: ['bot.yaml'] }, extensions: { 'ai.elanous': { capabilities: [], connectors: [] } } }));
    writeFileSync(join(dir, 'bot.yaml'), 'personaId: front-end\ndisplayName: Front End\nbot: {memory: true, connections: [calendar, mail], automations: [], callableBy: me, workplace: {kind: project, tools: [terminal], checks: [tests]}}\n');
    const key = generateIndexKeyPair();
    const market = join(root, 'markets', 'test-market');
    expect(publishMarket({ pluginsDir: join(root, 'sources'), outDir: market, market: { name: 'test-market', displayName: 'Test' }, key }).ok).toBe(true);
    const opts = { root: join(root, 'state'), marketDir: join(root, 'markets'), trustedKeys: [{ keyId: key.keyId, publicKey: key.publicKey }] };
    await installPlugin('bot-pack@test-market', opts);
    const registry = new PersonaRegistry();
    const loaded = await registry.loadDir(join(opts.root, 'personas'));
    expect(loaded.profiles.size).toBe(1);
    expect(loaded.profiles.get('front-end')?.bot).toEqual({ memory: true, connections: [], automations: [], callableBy: 'me', from: { pack: 'bot-pack', version: '1.0.0' } });
    await expect(installPlugin('bot-pack@test-market', opts)).rejects.toThrow();
    expect(readdirSync(join(opts.root, 'personas'))).toEqual(['front-end.yaml']);
    removePlugin('bot-pack', opts.root);
    expect(existsSync(join(opts.root, 'personas', 'front-end.yaml'))).toBe(true);
    const index = join(market, 'marketplace.json');
    writeFileSync(index, Buffer.concat([readFileSync(index), Buffer.from(' ')]));
    const badRoot = join(root, 'bad');
    await expect(installPlugin('bot-pack@test-market', { ...opts, root: badRoot })).rejects.toMatchObject({ reason: 'signature' });
    expect(existsSync(join(badRoot, 'personas'))).toBe(false);
    await expect(installPlugin(dir, { root: join(root, 'unsigned') })).rejects.toMatchObject({ reason: 'signature' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
