import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PluginHost, type HostHooks } from './host.js';
import { installPlugin } from '../install/plugin-install.js';
import { isIsolatedStudioPlugin, StudioBoundaryUnavailable } from './isolated-studio-runtime.js';
import { resetPromptBankStoreForTests } from '../../prompt-bank/store.js';

const roots: string[] = [];
const previousData = process.env.XDG_DATA_HOME;
const previousSecret = process.env.HOST_ONLY;
const hooks: HostHooks = { log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} };
afterEach(() => {
  resetPromptBankStoreForTests();
  if (previousData === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = previousData;
  if (previousSecret === undefined) delete process.env.HOST_ONLY; else process.env.HOST_ONLY = previousSecret;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'isolated-studio-')); roots.push(root);
  process.env.XDG_DATA_HOME = join(root, 'host-keys');
  process.env.HOST_ONLY = 'host-environment-secret';
  return root;
}
function studioManifest(version: string) {
  return { id: 'outside-studio', version, main: './plugin.ts',
    studio: { id: 'outside-studio', name: { en: 'Outside Studio' }, packs: [] as string[], look: { theme: 'basic', icon: 'basic' }, home: 'home', menu: [{ id: 'home', label: { en: 'Home' }, open: 'home' }], elans: [], weaves: [], access: { mode: 'free' } } };
}
function makeHost(root: string, userDir = join(root, 'empty-user')) {
  return new PluginHost(hooks, null, { userDir, stateRoot: root, packsDir: join(root, 'packs') });
}

test('installed studios are discovered but lifecycle code runs closed with no host environment or files', async () => {
  const root = makeRoot();
  const source = join(root, 'source'); mkdirSync(source, { recursive: true });
  const outside = join(root, 'outside-secret'); writeFileSync(outside, 'host-file');
  const key = join(root, 'host-keys', 'host.key'); mkdirSync(join(root, 'host-keys')); writeFileSync(key, 'host-key');
  const marker = join(root, 'imported-in-host');
  writeFileSync(join(source, 'inside.txt'), 'studio-file');
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(studioManifest('1.0.0')));
  writeFileSync(join(source, 'plugin.ts'), `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    try { writeFileSync(${JSON.stringify(marker)}, 'imported'); } catch {}
    export default { name: 'outside-studio', version: '1.0.0', initialState: () => ({}), panes: {},
      onActivate() { const outside = existsSync(${JSON.stringify(outside)}); return { env: process.env.HOST_ONLY ?? null, outside, secret: outside ? readFileSync(${JSON.stringify(outside)}, 'utf8') : null, key: existsSync(${JSON.stringify(key)}), inside: readFileSync('/studio/inside.txt', 'utf8') }; } };`);
  await installPlugin(source, { root, yes: true });
  const host = new PluginHost(hooks, null, { userDir: join(root, 'empty-user'), stateRoot: root, packsDir: join(root, 'packs') });
  await host.discover();
  expect(host.listStudios().map(studio => studio.id)).toContain('outside-studio');
  const entry = host.list().find(item => item.manifest.id === 'outside-studio');
  expect(entry && isIsolatedStudioPlugin(entry.plugin)).toBe(true);
  if (!entry) throw new Error('outside studio was not discovered');
  await host.activate('outside-studio');
  const isolated = entry.plugin as typeof entry.plugin & { isolatedStudio: { lastResult: unknown; processPid: number | null } };
  expect(isolated.isolatedStudio.processPid).not.toBe(process.pid);
  expect(isolated.isolatedStudio.lastResult).toEqual({ env: null, outside: false, secret: null, key: false, inside: 'studio-file' });
  expect(existsSync(marker)).toBe(false);
  await host.deactivate();
});

test('user studio lifecycle runs through the same restricted proxy', async () => {
  const root = makeRoot();
  const userDir = join(root, 'user');
  const studio = join(userDir, 'outside-studio'); mkdirSync(studio, { recursive: true });
  const marker = join(root, 'host-import');
  writeFileSync(join(studio, 'plugin.json'), JSON.stringify(studioManifest('1.0.0')));
  writeFileSync(join(studio, 'plugin.ts'), `import { writeFileSync } from 'node:fs';
    try { writeFileSync(${JSON.stringify(marker)}, 'host'); } catch {}
    export default { onActivate() { return { env: process.env.HOST_ONLY ?? null }; } };`);
  const host = makeHost(root, userDir);
  await host.discover();
  const entry = host.list().find(item => item.manifest.id === 'outside-studio');
  expect(entry && isIsolatedStudioPlugin(entry.plugin)).toBe(true);
  if (!entry) throw new Error('outside user studio missing');
  await host.activate('outside-studio');
  const isolated = entry.plugin as typeof entry.plugin & { isolatedStudio: { lastResult: unknown; processPid: number | null } };
  expect(isolated.isolatedStudio.lastResult).toEqual({ env: null });
  expect(isolated.isolatedStudio.processPid).not.toBe(process.pid);
  expect(existsSync(marker)).toBe(false);
  await host.deactivate();
});

test('failed installed update restores the proven previous version', async () => {
  const root = makeRoot();
  const source = join(root, 'source'); mkdirSync(source);
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(studioManifest('1.0.0')));
  writeFileSync(join(source, 'plugin.ts'), `export default { onActivate() { return 'version-one'; } };`);
  await installPlugin(source, { root, yes: true });
  const host = makeHost(root);
  await host.discover();
  await host.activate('outside-studio');
  await host.deactivate();
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(studioManifest('2.0.0')));
  writeFileSync(join(source, 'plugin.ts'), `export default { onActivate() { throw new Error('bad update'); } };`);
  await installPlugin(source, { root, yes: true });
  await host.discover();
  await expect(host.activate('outside-studio')).rejects.toThrow('bad update');
  await host.activate('outside-studio');
  const entry = host.list().find(item => item.manifest.id === 'outside-studio');
  expect(entry?.manifest.version).toBe('1.0.0');
  if (!entry) throw new Error('restored studio missing');
  const isolated = entry.plugin as typeof entry.plugin & { isolatedStudio: { lastResult: unknown } };
  expect(isolated.isolatedStudio.lastResult).toBe('version-one');
  await host.deactivate();
});

test('missing pack diagnostics precede a closed studio during dependency preflight', async () => {
  const root = makeRoot();
  const userDir = join(root, 'user');
  const source = join(userDir, 'outside-studio');
  mkdirSync(source, { recursive: true });
  const manifest = studioManifest('1.0.0');
  manifest.studio.packs = ['absent-one'];
  manifest.studio.access = { mode: 'hidden' };
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(source, 'plugin.ts'), 'export default {};');
  const host = makeHost(root, userDir);
  await host.discover();
  await expect(host.activate('outside-studio')).rejects.toThrow('This studio needs a pack that is not installed: absent-one\nstudio.packs[0]: unknown "absent-one"');
  expect(host.activePlugins()).toEqual([]);
});

test('missing packs are reported before the unavailable boundary and the boundary still fails closed', async () => {
  const root = makeRoot();
  const userDir = join(root, 'user');
  const source = join(userDir, 'outside-studio');
  mkdirSync(source, { recursive: true });
  const manifest = studioManifest('1.0.0');
  manifest.studio.packs = ['absent-one', 'absent-two'];
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest));
  const marker = join(root, 'host-import');
  writeFileSync(join(source, 'plugin.ts'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'host'); export default {};`);
  const host = makeHost(root, userDir);
  await host.discover();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('platform descriptor missing');
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const message = 'This studio needs a pack that is not installed: absent-one, absent-two\nstudio.packs[0]: unknown "absent-one"\nstudio.packs[1]: unknown "absent-two"';
    await expect(host.activate('outside-studio')).rejects.toThrow(message);
    await expect(host.activate('outside-studio')).rejects.toThrow(message);
    expect(host.activePlugins()).toEqual([]);
    for (const pack of ['absent-one', 'absent-two']) {
      mkdirSync(join(root, 'packs', pack), { recursive: true });
      writeFileSync(join(root, 'packs', pack, 'plugin.json'), '{}');
    }
    await expect(host.activate('outside-studio')).rejects.toBeInstanceOf(StudioBoundaryUnavailable);
    expect(host.activePlugins()).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

test('unsupported boundary fails closed without marking an installed version defective', async () => {
  const root = makeRoot();
  const source = join(root, 'source'); mkdirSync(source);
  const marker = join(root, 'host-import');
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(studioManifest('1.0.0')));
  writeFileSync(join(source, 'plugin.ts'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'host'); export default {};`);
  await installPlugin(source, { root, yes: true });
  const host = makeHost(root);
  await host.discover();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('platform descriptor missing');
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    await expect(host.activate('outside-studio')).rejects.toBeInstanceOf(StudioBoundaryUnavailable);
    await expect(host.activate('outside-studio')).rejects.toBeInstanceOf(StudioBoundaryUnavailable);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(join(root, 'plugins', 'studio-health.json'))).toBe(false);
});
