import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPlugin, listInstalledPlugins, removePlugin } from './plugin-install.js';

const studio = { id: 'example', name: { en: 'Example' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } };
const action = (kind: string, part: string) => ({ id: 'one', title: { en: 'One', ko: '하나' }, kind, graph: { nodes: [{ id: 'outbound', kind: part }] } });

test('valid status action installs and removal removes the plugin', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-actions-'));
  try {
    const source = join(root, 'source'), state = join(root, 'state'); mkdirSync(source);
    writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'example', version: '1.0.0', studio, actions: [action('look', 'status')] }));
    await installPlugin(source, { root: state, yes: true });
    expect(listInstalledPlugins(state).map(p => p.name)).toEqual(['example']);
    expect(removePlugin('example', state)).toBe(1);
    expect(listInstalledPlugins(state)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sending and unknown parts are refused and named in both manifest forms', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-actions-'));
  try {
    const source = join(root, 'source'), state = join(root, 'state'); mkdirSync(source);
    for (const part of ['send-out', 'unknown']) for (const extension of [false, true]) {
      const declarations = { studio, actions: [action('look', part)] };
      writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'example', version: '1.0.0', ...(extension ? { extensions: { 'ai.elanous': declarations } } : declarations) }));
      await expect(installPlugin(source, { root: state, yes: true })).rejects.toThrow('part outbound');
      expect(listInstalledPlugins(state)).toEqual([]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
