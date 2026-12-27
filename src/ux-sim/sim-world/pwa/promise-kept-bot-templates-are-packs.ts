// PROMISE-KEPT-BOT-TEMPLATES-ARE-PACKS — Publishing refuses notes and vault values in ordinary files
import { deepStrictEqual, equal } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { generateIndexKeyPair } from '../../../market/signed-index.js';
import { saveBotNote } from '../../../bot-memory/recall.js';
import { simWorldScenarios as original } from './bot-templates-are-packs.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-BOT-TEMPLATES-ARE-PACKS', title: 'Publishing refuses private bot content',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const memoryRoot = join(root, 'memory-source');
      await saveBotNote(memoryRoot, 'developer', { id: 'appointment', text: 'private appointment', source: 'chat' });
      const note = readFileSync(join(memoryRoot, 'bots', 'developer', 'appointment.json'), 'utf8');
      for (const [name, content] of [['notes-pack', note], ['vault-pack', '{"version":1,"secrets":{"mail":"private value"}}'], ['clean-pack', '{"displayName":"Developer"}']]) {
        const dir = join(root, 'plugins', name!);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name, contributes: { bots: ['developer.yaml'] }, extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } } }));
        writeFileSync(join(dir, 'data.json'), content!);
      }
      const key = generateIndexKeyPair();
      const keyPath = join(root, 'key.pem');
      writeFileSync(keyPath, key.privateKeyPem);
      const result = spawnElanousSync(['--test', 'market', 'publish', '--dir', join(root, 'plugins'), '--out', join(root, 'out'), '--key', keyPath, '--key-id', key.keyId, '--json'], { stateDir: join(root, 'cli-state'), encoding: 'utf8', timeout: 60000 });
      equal(result.status, 1, 'private packs must make CLI fail');
      const output = JSON.parse(String(result.stdout));
      equal(output.ok, false);
      deepStrictEqual(output.skipped.map((x: {dir: string; reason: string}) => [x.dir, x.reason]), [['notes-pack', 'private-bot-data'], ['vault-pack', 'private-bot-data']]);
      deepStrictEqual(output.published.map((x: {name: string}) => x.name), ['clean-pack']);
      // SimKit's cache parent can itself be a symlink; installation intentionally rejects
      // symlinked ancestors. Resolve the already-created universe, not the safety guard.
      const originalRoot = join(realpathSync(root), 'original');
      mkdirSync(originalRoot, { recursive: true });
      const prior = await original[0]!.run({ ...ctx, universeRoot: originalRoot });
      equal(prior.ok, true, `original scene: ${'diff' in prior ? prior.diff : ''}`);
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}, {
  id: 'PROMISE-KEPT-BOT-TEMPLATES-ARE-PACKS',
  title: 'Publishing refuses notes and vault values in ordinary files',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const pluginsDir = join(root, 'plugins');
      const outDir = join(root, 'out');
      const packs: Array<readonly [string, string, string]> = [
        ['bot-notes-pack', 'bot-notes/developer.txt', 'private bot note'],
        ['clean-pack', 'persona.yaml', 'personaId: helper\nbot: {memory: true}\n'],
        ['notes-path-pack', 'memory/MEMORY.md', 'remembered fact'],
        ['ordinary-notes-field-pack', 'developer.yaml', 'personaId: dev\nbot-notes: "private user note"\n'],
        ['ordinary-vault-field-pack', 'config.json', JSON.stringify({ vault_value: 'secret-value-123' })],
        ['ordinary-vault-token-pack', 'persona.yaml', 'personaId: dev\napi_key: sk-proj-1234567890abcdef\n'],
        ['vault-path-pack', 'vault/value.json', '{"token":"example"}'],
      ];
      for (const [name, relPath, body] of packs) {
        const dir = join(pluginsDir, name);
        mkdirSync(join(dir, relPath, '..'), { recursive: true });
        writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
          name,
          version: '1.0.0',
          description: name,
          extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } },
        }));
        writeFileSync(join(dir, relPath), body);
      }

      const key = generateIndexKeyPair();
      const keyPath = join(root, 'index-key.pem');
      writeFileSync(keyPath, key.privateKeyPem);

      const cli = spawnElanousSync(
        [
          '--test',
          'market',
          'publish',
          '--dir',
          pluginsDir,
          '--out',
          outDir,
          '--key',
          keyPath,
          '--key-id',
          key.keyId,
          '--market-name',
          'test-market',
          '--display-name',
          'Test Market',
          '--json',
        ],
        { stateDir: join(root, 'state'), cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 },
      );

      equal(cli.status, 1, `expected exit 1, got ${cli.status}: ${cli.stderr}`);
      const parsed = JSON.parse(String(cli.stdout)) as {
        ok: boolean;
        published: Array<{ name: string }>;
        skipped: Array<{ dir: string; reason: string }>;
      };
      equal(parsed.ok, false);
      deepStrictEqual(parsed.published.map(x => x.name), ['clean-pack']);
      deepStrictEqual(
        parsed.skipped.map(x => [x.dir, x.reason]),
        [
          ['bot-notes-pack', 'private-bot-data'],
          ['notes-path-pack', 'private-bot-data'],
          ['ordinary-notes-field-pack', 'private-bot-data'],
          ['ordinary-vault-field-pack', 'private-bot-data'],
          ['ordinary-vault-token-pack', 'private-bot-data'],
          ['vault-path-pack', 'private-bot-data'],
        ],
      );
      equal(existsSync(join(outDir, 'plugins', 'clean-pack')), true);
      for (const refused of ['bot-notes-pack', 'notes-path-pack', 'ordinary-notes-field-pack', 'ordinary-vault-field-pack', 'ordinary-vault-token-pack', 'vault-path-pack']) {
        equal(existsSync(join(outDir, 'plugins', refused)), false);
        equal(existsSync(join(outDir, refused)), false);
      }

      ctx.recorder.event('publish.checked', {
        published: parsed.published.map(x => x.name),
        skipped: parsed.skipped.map(x => x.dir),
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];
