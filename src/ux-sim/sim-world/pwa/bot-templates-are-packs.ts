import { deepStrictEqual, equal } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishMarket } from '../../../market/publish.js';
import { generateIndexKeyPair } from '../../../market/signed-index.js';
import { installPlugin, removePlugin } from '../../../plugins/install/plugin-install.js';
import { PersonaRegistry } from '../../../persona/registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-TEMPLATES-ARE-PACKS', title: 'Publishing refuses private bot data',
  async run(ctx) {
    try {
      // The installation guard requires real ancestors, including SimKit's cache parent.
      const root = realpathSync(ctx.universeRoot);
      for (const [name, path, body] of [
        ['notes-pack', 'memory/MEMORY.md', 'example'],
        ['vault-pack', 'vault/value.json', 'example'],
        ['ordinary-vault-pack', 'persona.yaml', 'vault_value: sk-proj-1234567890abcdef\n'],
        ['clean-pack', 'persona.yaml', 'example'],
      ] as const) {
        const dir = join(root, 'plugins', name);
        mkdirSync(join(dir, path, '..'), { recursive: true });
        writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name, extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } } }));
        writeFileSync(join(dir, path), body);
      }
      const result = publishMarket({ pluginsDir: join(root, 'plugins'), outDir: join(root, 'out'), market: { name: 'test', displayName: 'Test' }, key: generateIndexKeyPair() });
      equal(result.ok, false);
      deepStrictEqual(result.skipped.map(x => [x.dir, x.reason]), [
        ['notes-pack', 'private-bot-data'],
        ['ordinary-vault-pack', 'private-bot-data'],
        ['vault-pack', 'private-bot-data'],
      ]);
      deepStrictEqual(result.published.map(x => x.name), ['clean-pack']);
      const hidden = join(root, 'hidden-plugins');
      for (const [name, content] of [['hidden-notes', '{"notes":["private appointment"]}'], ['hidden-vault', '{"vault":{"token":"private value"}}']]) {
        const dir = join(hidden, name!);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name, contributes: { bots: ['developer.yaml'] }, extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } } }));
        writeFileSync(join(dir, 'data.json'), content!);
      }
      const hiddenResult = publishMarket({ pluginsDir: hidden, outDir: join(root, 'hidden-out'), market: { name: 'test', displayName: 'Test' }, key: generateIndexKeyPair() });
      deepStrictEqual(hiddenResult.skipped.map(x => [x.dir, x.reason]), [['hidden-notes', 'private-bot-data'], ['hidden-vault', 'private-bot-data']]);
      const botSource = join(root, 'bot-sources', 'developer-pack');
      mkdirSync(botSource, { recursive: true });
      writeFileSync(join(botSource, 'plugin.json'), JSON.stringify({ name: 'developer-pack', version: '1.0.0', description: 'Developer', contributes: { bots: ['developer.yaml'] }, extensions: { 'ai.elanous': { capabilities: [], connectors: [] } } }));
      writeFileSync(join(botSource, 'developer.yaml'), 'personaId: developer\ndisplayName: Developer\nbot: {memory: true, connections: [mail, calendar], automations: [], callableBy: me, workplace: {kind: project, tools: [terminal], checks: [tests]}}\n');
      const key = generateIndexKeyPair();
      const marketDir = join(root, 'markets');
      const market = join(marketDir, 'test-market');
      equal(publishMarket({ pluginsDir: join(root, 'bot-sources'), outDir: market, market: { name: 'test-market', displayName: 'Test' }, key }).ok, true);
      const opts = { root: join(root, 'state'), marketDir, trustedKeys: [{ keyId: key.keyId, publicKey: key.publicKey }] };
      await installPlugin('developer-pack@test-market', opts);
      const personas = join(opts.root, 'personas');
      const loaded = await new PersonaRegistry().loadDir(personas);
      equal(loaded.profiles.size, 1);
      deepStrictEqual(loaded.profiles.get('developer')?.bot, { memory: true, connections: [], automations: [], callableBy: 'me', from: { pack: 'developer-pack', version: '1.0.0' } });
      const note = join(root, 'state', 'bot-notes', 'developer.txt');
      mkdirSync(join(note, '..'), { recursive: true });
      writeFileSync(note, 'A note owned by the bot');
      removePlugin('developer-pack', opts.root);
      deepStrictEqual(readdirSync(personas), ['developer.yaml']);
      equal(readFileSync(note, 'utf8'), 'A note owned by the bot');
      const index = join(market, 'marketplace.json');
      writeFileSync(index, Buffer.concat([readFileSync(index), Buffer.from(' ')]));
      let reason = '';
      try { await installPlugin('developer-pack@test-market', { ...opts, root: join(root, 'bad-state') }); }
      catch (error) { reason = (error as { reason?: string }).reason ?? 'unknown'; }
      equal(reason, 'signature');
      equal(existsSync(join(root, 'bad-state', 'personas')), false);

      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
