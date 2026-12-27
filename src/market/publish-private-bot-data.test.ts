import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishMarket } from './publish.js';
import { generateIndexKeyPair } from './signed-index.js';

test('publishing refuses packs containing memory and vault files', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-private-'));
  try {
    for (const [name, path] of [['notes-pack', 'memory/MEMORY.md'], ['vault-pack', 'vault/value.json'], ['clean-pack', 'persona.yaml']]) {
      const dir = join(root, 'plugins', name!);
      mkdirSync(join(dir, path!, '..'), { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name, extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } } }));
      writeFileSync(join(dir, path!), 'example');
    }
    const result = publishMarket({ pluginsDir: join(root, 'plugins'), outDir: join(root, 'out'), market: { name: 'test', displayName: 'Test' }, key: generateIndexKeyPair() });
    expect(result.ok).toBe(false);
    expect(result.skipped.map(x => [x.dir, x.reason])).toEqual([['notes-pack', 'private-bot-data'], ['vault-pack', 'private-bot-data']]);
    expect(result.published.map(x => x.name)).toEqual(['clean-pack']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects structured notes and vault values regardless of filename', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-private-content-'));
  try {
    for (const [name, content] of [
      ['notes-pack', '{"bot":{"notes":["private appointment"]}}'],
      ['stored-note', '{"id":"appointment","text":"private appointment","source":"chat","roomOk":false}'],
      ['stored-vault', '{"version":1,"secrets":{"mail":"private value"}}'],
      ['vault-pack', 'settings:\n  vault:\n    token: private value\n'],
      ['clean-pack', '{"notes":[],"vault":{},"memory":true}'],
    ]) {
      const dir = join(root, 'plugins', name!);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name, contributes: { bots: ['developer.yaml'] }, extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } } }));
      writeFileSync(join(dir, 'data.yaml'), content!);
    }
    const result = publishMarket({ pluginsDir: join(root, 'plugins'), outDir: join(root, 'out'), market: { name: 'test', displayName: 'Test' }, key: generateIndexKeyPair() });
    expect(result.ok).toBe(false);
    expect(result.skipped.map(x => [x.dir, x.reason])).toEqual([['notes-pack', 'private-bot-data'], ['stored-note', 'private-bot-data'], ['stored-vault', 'private-bot-data'], ['vault-pack', 'private-bot-data']]);
    expect(result.published.map(x => x.name)).toEqual(['clean-pack']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('publishing refuses packs containing vault values or bot notes in ordinarily named files', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-private-content-'));
  try {
    const cases: Array<readonly [string, string, string]> = [
      ['bot-notes-pack', 'bot-notes/developer.txt', 'private note'],
      ['ordinary-token-pack', 'persona.yaml', 'sk-proj-1234567890abcdef\n'],
      ['ordinary-vault-json-pack', 'config.json', JSON.stringify({ vault_value: 'my-secret-val' })],
      ['ordinary-vault-yaml-pack', 'developer.yaml', 'vault:\n  token: ems_1234567890abcdef\n'],
      ['ordinary-notes-field-pack', 'developer.yaml', 'bot-notes: "private user note"\n'],
      ['clean-pack', 'persona.yaml', 'personaId: helper\nbot:\n  memory: true\n'],
    ];
    for (const [name, path, body] of cases) {
      const dir = join(root, 'plugins', name);
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name, extensions: { 'ai.elanous': { capabilities: [], connectors: [], category: 'Tools' } } }));
      writeFileSync(join(dir, path), body);
    }
    const result = publishMarket({ pluginsDir: join(root, 'plugins'), outDir: join(root, 'out'), market: { name: 'test', displayName: 'Test' }, key: generateIndexKeyPair() });
    expect(result.ok).toBe(false);
    expect(result.skipped.map(x => [x.dir, x.reason])).toEqual([
      ['bot-notes-pack', 'private-bot-data'],
      ['ordinary-notes-field-pack', 'private-bot-data'],
      ['ordinary-token-pack', 'private-bot-data'],
      ['ordinary-vault-json-pack', 'private-bot-data'],
      ['ordinary-vault-yaml-pack', 'private-bot-data'],
    ]);
    expect(result.published.map(x => x.name)).toEqual(['clean-pack']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
