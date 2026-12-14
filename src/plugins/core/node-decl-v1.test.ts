import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { listWeavePaletteEntries } from '../../graph-v2/vocab-registry.js';
import { handleGraphKindsGet } from '../../nexus/api/graph-kinds.js';
import { installPlugin, removePlugin } from '../install/plugin-install.js';
import { compilePluginYaml } from './plugin-yaml.js';
import { loadPluginManifestFromDir, parsePluginManifest } from './manifest.js';

const nodes = ['extract', 'summarize'].map(name => ({ node: {
  id: `sample/${name}`, palette: 'skill', call: { kind: 'skill', ref: name },
  inputs: { text: 'text' }, outputs: { result: 'text' }, keys: ['sample-login'],
} }));

const expectedExtract = {
  id: 'sample/extract', palette: 'skill', call: { kind: 'skill', ref: 'extract' },
  inputs: { text: 'text' }, outputs: { result: 'text' }, keys: ['sample-login'],
} satisfies import('./manifest.js').NodeDeclaration;

test('an installed plugin exposes both declarations on the canvas palette', async () => {
  const root = mkdtempSync(join(tmpdir(), 'node-decl-'));
  try {
    const source = join(root, 'package');
    mkdirSync(source);
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({
      id: 'sample', version: '1.0.0', license: 'MIT', extensions: { 'ai.elanous': { nodes } },
    }));
    await installPlugin(source, { root, yes: true, allowUnsigned: true });
    const readPalette = async () => {
      const res = handleGraphKindsGet(new Request('http://localhost/v1/graph/kinds?graph=harness'), { noAuth: true }, root);
      const body = await res.json() as { kinds: { kind: string; plugin: string }[] };
      return body.kinds.filter(entry => entry.plugin === 'sample').map(entry => entry.kind);
    };
    expect(await readPalette()).toEqual(['sample/extract', 'sample/summarize']);
    removePlugin('sample', root);
    expect(await readPalette()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a credential value is rejected without echoing it', () => {
  const value = ['sk', 'x'.repeat(40)].join('-');
  expect(() => parsePluginManifest({ id: 'sample', extensions: { 'ai.elanous': {
    nodes: [{ node: { ...nodes[0].node, keys: [value] } }],
  } } })).toThrow(/keys.*names only/);
});

test('plugin.yaml and skill sidecars use the same declaration contract', () => {
  const root = mkdtempSync(join(tmpdir(), 'node-decl-yaml-'));
  try {
    const skills = join(root, 'skills');
    const skill = join(skills, 'category', 'extract');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), '# Extract');
    writeFileSync(join(skill, 'node-decl.yaml'), stringifyYaml(nodes[0]));
    expect(listWeavePaletteEntries([], skills)).toEqual([{ declaration: expectedExtract, plugin: null }]);

    writeFileSync(join(root, 'plugin.yaml'), stringifyYaml({
      apiVersion: 'elanous.dev/plugin/v2', id: 'sample', name: 'Sample', version: '1.0.0',
      extensions: { 'ai.elanous': { nodes } },
    }));
    writeFileSync(join(root, 'plugin.json'), compilePluginYaml(root));
    expect(loadPluginManifestFromDir(root, {}).manifest.contributes.nodeDeclarations).toEqual([
      expectedExtract,
      { ...expectedExtract, id: 'sample/summarize', call: { kind: 'skill', ref: 'summarize' } },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy node paths coexist with declarations and duplicate declarations fail closed', () => {
  const withNodes = (nodes: unknown[]) => parsePluginManifest({ id: 'sample', contributes: { nodes } });
  expect(withNodes(['./nodes/example.yaml', nodes[0]]).contributes).toEqual({
    nodes: ['./nodes/example.yaml'], nodeDeclarations: [expectedExtract],
  });
  expect(() => withNodes([nodes[0], nodes[0]])).toThrow(/duplicates/);
});
