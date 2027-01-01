/// <reference types="bun" />
/// <reference types="node" />
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { publicStudios } from './studio-public-catalog';
import { bundledPublicStudios } from './studio-public-bundled';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() { const root = mkdtempSync(join(tmpdir(), 'studio-public-')); roots.push(root); mkdirSync(join(root, 'plugins')); return root; }
function put(root: string, dir: string, id: string, web: unknown = { pictures: ['https://example.org/picture.png'], availability: 'available' }) {
  const folder = join(root, 'plugins', dir); mkdirSync(folder);
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ studio: { id, name: { en: 'Declared name' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' }, web } }));
}

test('the bundled public studios all have a nonempty declared picture', () => {
  const studios = publicStudios(resolve(import.meta.dir, '../../../..'));
  expect(bundledPublicStudios()).toEqual(studios);
  expect(studios.map(s => s.id)).toEqual(['basic', 'atelier', 'developer']);
  expect(studios.map(s => s.web?.pictures.length)).toEqual([1, 1, 1]);
});

test('unavailable declarations remain in the public catalog', () => {
  const root = fixture(); put(root, 'old', 'old', { availability: 'unavailable', pictures: [] });
  expect(publicStudios(root).find(s => s.id === 'old')?.web?.availability).toBe('unavailable');
});

test('hidden and company declarations do not become public pages', () => {
  const root = fixture();
  const declare = (dir: string, id: string, mode: 'hidden' | 'company') => {
    put(root, dir, id, { pictures: [`https://example.org/${id}.png`], availability: 'available' });
    writeFileSync(join(root, 'plugins', dir, 'plugin.json'), JSON.stringify({ studio: { id, name: { en: id }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode }, web: { pictures: [`https://example.org/${id}.png`], availability: 'available' } } }));
  };
  declare('hidden', 'hidden', 'hidden');
  declare('company', 'company', 'company');
  expect(publicStudios(root).map(studio => studio.id)).toEqual(['basic']);
});

test('missing or corrupt declarations do not become successful empty catalogs', () => {
  const root = fixture(); put(root, 'bad', 'bad', { pictures: [], availability: 'available' });
  expect(() => publicStudios(root)).toThrow('needs web availability and pictures');
  writeFileSync(join(root, 'plugins', 'bad', 'plugin.json'), '{');
  expect(() => publicStudios(root)).toThrow();
  expect(() => publicStudios(join(root, 'missing'))).toThrow();
});

test('duplicate and unsafe ids fail the build instead of shadowing a page', () => {
  const root = fixture(); put(root, 'one', 'example'); put(root, 'two', 'example');
  expect(() => publicStudios(root)).toThrow('duplicate studio: example');
  const other = fixture(); put(other, 'bad', '../private');
  expect(() => publicStudios(other)).toThrow('invalid id');
});
