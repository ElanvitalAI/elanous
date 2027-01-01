import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskPackFiles } from '../../ux-sim/sim-world/world-registry.js';
import { sceneListStore } from './scene-index-file.js';
import { createSceneIndex } from './sim-evidence-scenes.js';

let dir = '', root = '', reads = 0;
const files = { ...diskPackFiles, read: (path: string) => { reads++; return diskPackFiles.read(path); } };
const put = (path: string, text: string) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
const packed = (id: string, more = '') => `schema: 1\nworld: judge\nscenarios:\n  - { id: ${id}, module: src/ux-sim/sim-world/judge/${id}.ts${more} }\n`;
const expected = (id: string) => JSON.stringify({ schema: 1, entries: { [`judge/${id}`]: { expect: 'green', greenSince: '2026-12-29', reason: 'a scene of this test' } } });
const kept = () => { try { return readdirSync(join(dir, 'state/cache/scene-list')); } catch { return []; } };
/** What a new process sees, and how many scene files it had to read for it. */
const ask = (own = files) => {
  reads = 0;
  const { failures: _, ...index } = createSceneIndex(root, () => ['judge'], own, Date.now, sceneListStore(root, () => join(dir, 'state')))();
  return { index, reads };
};
const afresh = () => { const { failures: _, ...index } = createSceneIndex(root, () => ['judge'], diskPackFiles)(); return index; };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'scene-list-'));
  root = join(dir, 'src/ux-sim/worlds');
  put('src/ux-sim/worlds/packs/judge/one.yaml', packed('SCENE-ONE', ', tools: [typst, convert]'));
  put('src/ux-sim/worlds/expect/judge/scene-two.json', expected('SCENE-TWO'));
  put('src/ux-sim/sim-world/judge/scene-two.ts', '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('the next process reads no scene file and sees the same scenes', () => {
  const first = ask();
  expect([...first.index.byId.keys()]).toEqual(['SCENE-ONE', 'SCENE-TWO']);
  expect(first.index.toolsOf.get('judge/SCENE-ONE')).toEqual(['convert', 'typst']);
  expect(first.reads).toBeGreaterThan(0);
  const next = ask();
  expect(next.reads).toBe(0);
  expect(next.index).toEqual(first.index);
  expect(next.index).toEqual(afresh());
});

const changes: Record<string, () => void> = {
  'a changed scene file': () => put('src/ux-sim/worlds/expect/judge/scene-two.json', expected('SCENE-NEW')),
  'a file rewritten with the same size and the same time': () => {
    const path = join(root, 'expect/judge/scene-two.json'), was = statSync(path);
    writeFileSync(path, expected('SCENE-TOO'));
    utimesSync(path, was.atime, was.mtime);
  },
  'an added scene': () => put('src/ux-sim/worlds/packs/judge/two.yaml', packed('SCENE-ADDED')),
  'a removed scene': () => rmSync(join(root, 'packs/judge/one.yaml')),
  'a renamed file': () => renameSync(join(root, 'packs/judge/one.yaml'), join(root, 'packs/judge/won.yaml')),
  'a module that is gone': () => rmSync(join(dir, 'src/ux-sim/sim-world/judge/scene-two.ts')),
};
for (const [name, change] of Object.entries(changes)) test(`${name} is read again`, () => {
  ask();
  change();
  const next = ask();
  expect(next.reads).toBeGreaterThan(0);
  expect(next.index).toEqual(afresh());
});

test('a list with a bad row, and files that change while they are read, are never kept', () => {
  put('src/ux-sim/worlds/packs/judge/bad.yaml', 'schema: 1\nworld: judge\nscenarios: []\n');
  ask();
  expect(kept()).toEqual([]);
  rmSync(join(root, 'packs/judge/bad.yaml'));
  let once = false;
  ask({ ...files, read: path => { if (!once) { once = true; put('src/ux-sim/worlds/packs/judge/late.yaml', packed('SCENE-LATE')); } return files.read(path); } });
  expect(kept()).toEqual([]);
  expect([...ask().index.byId.keys()]).toContain('SCENE-LATE');
  expect(kept()).toHaveLength(1);
  writeFileSync(join(dir, 'state/cache/scene-list', kept()[0]!), '{"mark":'); // half a file: read again, not an error
  expect(ask().index).toEqual(afresh());
});
