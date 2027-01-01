import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginHost } from './host.js';
import { loadPluginManifestFromDir, parsePluginManifest } from './manifest.js';
import { knownPackIds } from './known-packs.js';
import { listStudios, parseStudio, studioProblems } from './studio.js';

const declaration = { id: 'example', name: { en: 'Example' }, packs: ['pavilion'], look: { theme: 'atelier', icon: 'atelier' }, home: 'canvas', menu: [{ id: 'canvas', label: { en: 'Canvas' }, open: 'canvas' }], elans: [], weaves: ['motion/*'], access: { mode: 'free' } };

test('manifest reads either declaration and keeps legacy shape', () => {
  const parsed = parseStudio(declaration, 'studio');
  expect(parsePluginManifest({ id: 'x', studio: declaration }).studio).toEqual(parsed);
  expect(parsePluginManifest({ id: 'x', extensions: { 'ai.elanous': { studio: declaration } } }).studio).toEqual(parsed);
  expect(parsePluginManifest({ id: 'x', studio: declaration, extensions: { 'ai.elanous': { studio: declaration } } }).studio).toEqual(parsed);
  expect(() => parsePluginManifest({ id: 'x', studio: declaration, extensions: { 'ai.elanous': { studio: { ...declaration, id: 'other' } } } })).toThrow('conflicts');
  expect('studio' in parsePluginManifest({ id: 'legacy' })).toBe(false);
});

test('studio action declarations remain identifiable without blocking manifest reads', () => {
  expect(parsePluginManifest({ id: 'x', studio: declaration, actions: [{ id: 'send', kind: 'look' }] }).studioActions).toEqual([{ id: 'send', kind: 'look' }]);
  expect(parsePluginManifest({ id: 'x', studio: declaration }).studioActions).toBeUndefined();
});

test('web metadata remains on the shelf declaration', () => {
  const web = { pictures: ['https://example.org/studio.png'], availability: 'unavailable' };
  expect(parsePluginManifest({ id: 'x', studio: { ...declaration, web } }).studio?.web).toEqual({ pictures: ['https://example.org/studio.png'], availability: 'unavailable' });
  expect(() => parseStudio({ ...declaration, web: { pictures: ['javascript:alert(1)'], availability: 'available' } })).toThrow('studio.web.pictures[0]');
  expect(() => parseStudio({ ...declaration, web: { pictures: [], availability: 'unknown' } })).toThrow('studio.web.availability');
});

test('refusals name the place and word', () => {
  expect(() => parseStudio({ ...declaration, access: { mode: 'freemium' } }, 'studio')).toThrow('studio.access.mode: "freemium" is not one of free, part, paid, company, hidden');
  expect(() => parseStudio({ ...declaration, access: { mode: 'paid', plans: ['gold'] } }, 'studio')).toThrow('studio.access.plans[0]: "gold" is not one of free, pro, advanced');
  expect(() => parseStudio({ ...declaration, access: { mode: 'paid', plans: [] } }, 'studio')).toThrow('studio.access.plans: [] names no plan');
  expect(() => parseStudio({ ...declaration, access: { mode: 'part', features: { export: { plan: 'gold' } } } }, 'studio')).toThrow('studio.access.features.export.plan: "gold"');
  expect(parseStudio({ ...declaration, access: { mode: 'part', plans: ['pro'], features: { canvas: 'free', export: { plan: 'pro' } } } }).access).toEqual({ mode: 'part', plans: ['pro'], features: { canvas: 'free', export: 'pro' } });
  expect(() => parseStudio({ ...declaration, surprise: true }, 'studio')).toThrow('studio.surprise');
  expect(() => parseStudio({ ...declaration, packs: ['bad pack'] }, 'studio')).toThrow('studio.packs[0]: invalid id "bad pack"');
  expect(() => parseStudio({ ...declaration, weaves: ['*/bad'] }, 'studio')).toThrow('studio.weaves[0]: invalid weave "*/bad"');
  const known = { packs: [], screens: ['canvas'], elans: [], themes: ['atelier'] };
  expect(studioProblems(parseStudio(declaration, 'studio'), known)).toEqual(['studio.packs[0]: unknown "pavilion"']);
});

test('loader judges packs only for a caller that supplies them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-manifest-'));
  try {
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: 'x', studio: declaration }));
    expect(() => loadPluginManifestFromDir(dir, { id: 'x', knownPacks: [] })).toThrow('studio.packs[0]: unknown "pavilion"');
    expect(loadPluginManifestFromDir(dir, { id: 'x', knownPacks: ['pavilion'] }).manifest.studio?.id).toBe('example');
    expect(loadPluginManifestFromDir(dir, { id: 'x' }).manifest.studio?.packs).toEqual(['pavilion']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('basic comes first and declared studios follow', () => {
  expect(listStudios([{}, { studio: parseStudio(declaration, 'studio') }]).map(s => s.id)).toEqual(['basic', 'example']);
  expect(listStudios([])[0].menu.map(row => row.label.en)).toEqual(['Chat', 'Terminal', 'Browser', 'Automations']);
});

test('market packs need a version directory and disappear when removed', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-market-packs-'));
  try {
    const market = join(root, 'knowledge-packs', 'market-a');
    mkdirSync(join(market, 'facts-pack', '1.0.0'), { recursive: true });
    mkdirSync(join(market, 'empty-pack'), { recursive: true });
    mkdirSync(join(root, 'knowledge-packs', 'market-b', 'facts-pack', '2.0.0'), { recursive: true });
    mkdirSync(join(market, 'invalid-pack', 'not-a-version'), { recursive: true });
    const known = () => knownPackIds(join(root, 'absent'), root);
    expect(known().filter(id => id === 'facts-pack')).toEqual(['facts-pack']);
    expect(known()).not.toContain('empty-pack');
    expect(known()).not.toContain('invalid-pack');
    rmSync(join(market, 'facts-pack', '1.0.0'), { recursive: true });
    expect(known()).toContain('facts-pack');
    rmSync(join(root, 'knowledge-packs', 'market-b', 'facts-pack', '2.0.0'), { recursive: true });
    expect(known()).not.toContain('facts-pack');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a directory without a pack file is not a pack', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-packs-'));
  try {
    mkdirSync(join(dir, 'empty-pack'));
    mkdirSync(join(dir, 'real-pack'));
    writeFileSync(join(dir, 'real-pack', 'plugin.json'), '{}');
    expect(knownPackIds(dir)).toContain('real-pack');
    expect(knownPackIds(dir)).not.toContain('empty-pack');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('studio samples parse as independent data and refuse bad rows', () => {
  const row = { id: 'one', name: { en: 'One' }, input: { title: 'a' } };
  const parsed = parseStudio({ ...declaration, samples: [row] });
  expect(parsed.samples).toEqual([row]);
  expect(parsed.samples![0]!.input).not.toBe(row.input);
  expect(() => parseStudio({ ...declaration, samples: [row, row] })).toThrow('studio.samples[1].id: duplicate "one"');
  expect(() => parseStudio({ ...declaration, samples: [{ ...row, input: [] }] })).toThrow('studio.samples[0].input');
  expect(() => parseStudio({ ...declaration, samples: [{ ...row, run: 'x' }] })).toThrow('studio.samples[0].run');
  expect('samples' in parseStudio(declaration)).toBe(false);
});

test('shipped atelier studio declares three samples', () => {
  const manifest = loadPluginManifestFromDir(join(import.meta.dir, '../../../plugins/atelier-studio'), {}).manifest;
  expect(manifest.studio?.samples?.map(s => s.id)).toEqual(['small-exhibition', 'neighborhood-bookshop', 'spring-walk']);
});

test('host hands out fresh copies of declared samples', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-samples-'));
  cpSync(join(import.meta.dir, '../../../plugins/atelier-studio'), join(root, 'atelier-studio'), { recursive: true });
  const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: root, packsDir: join(root, 'packs') });
  await host.discover();
  const first = host.studioSamples('atelier');
  expect(first.length).toBe(3);
  first[0]!.input.title = 'changed';
  expect(host.studioSamples('atelier')[0]!.input.title).toBe('작은 전시 안내');
  expect(host.studioSamples('basic')).toEqual([]);
  expect(host.studioSamples('nope')).toEqual([]);
  rmSync(root, { recursive: true, force: true });
});
