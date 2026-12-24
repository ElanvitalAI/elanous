import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPluginManifestFromDir } from './manifest.js';

const root = join(import.meta.dir, '../../..');

test('booth manifest name follows the product file and rejects invalid policy', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'atelier-manifest-'));
  try {
    const plugin = join(fixture, 'plugins/booth-studio');
    const policy = join(fixture, 'graphs/policies/atelier-product.yaml');
    mkdirSync(plugin, { recursive: true });
    mkdirSync(join(fixture, 'graphs/policies'), { recursive: true });
    cpSync(join(root, 'plugins/booth-studio/plugin.json'), join(plugin, 'plugin.json'));
    const original = readFileSync(join(root, 'graphs/policies/atelier-product.yaml'), 'utf8');
    writeFileSync(policy, original);
    expect(loadPluginManifestFromDir(plugin, { id: 'booth-studio' }).manifest.name).toBe('Atelier · Pavilion');
    writeFileSync(policy, original.replace('en: Atelier, ko:', 'en: Zeta, ko:'));
    expect(loadPluginManifestFromDir(plugin, { id: 'booth-studio' }).manifest.name).toBe('Zeta · Pavilion');
    writeFileSync(policy, original.replace('en: Atelier, ko:', "en: '', ko:"));
    expect(() => loadPluginManifestFromDir(plugin, { id: 'booth-studio' })).toThrow('app.name.en');
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
