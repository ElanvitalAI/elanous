import { expect, spyOn, test } from 'bun:test';
import { debug } from '../../debug/log.js';
import { join } from 'node:path';
import { loadSimWorldPack, simPackCollisions, type SimPackProblem } from './pack-loader.js';
import type { PackFiles } from './world-registry.js';

const root = '/fixture/worlds';
const dir = join(root, 'packs/supervisors');
const pack = (id: string, module = 'src/ux-sim/sim-world/supervisors/scene.ts') =>
  `schema: 1\nworld: supervisors\nscenarios: [{id: ${id}, module: ${module}}]\n`;

test('case-only files and invalid rows are isolated while strict loading throws', () => {
  const data = new Map([
    [join(dir, 'scene.yaml'), pack('DUP')],
    [join(dir, 'SCENE.yaml'), pack('DUP')],
    [join(dir, 'bad.yaml'), pack('BAD', '../bad.ts')],
    [join(dir, 'empty.yaml'), 'schema: 1\nworld: supervisors\nscenarios: []\n'],
    [join(dir, 'good.yaml'), pack('GOOD')],
    [join(dir, 'unreadable.yaml'), 'unreadable'],
  ]);
  const files: PackFiles = { exists: p => [root, join(root, 'packs'), dir].includes(p) || data.has(p),
    list: p => p === root ? ['packs'] : p === join(root, 'packs') ? ['supervisors'] : [...data.keys()].map(file => file.slice(dir.length + 1)),
    isFile: p => data.has(p), read: p => { const value = data.get(p); if (value === undefined || value === 'unreadable') throw new Error('unreadable'); return value; } };
  const log = spyOn(debug, 'log');
  const problems: SimPackProblem[] = [];
  try {
  const rows = loadSimWorldPack('supervisors', root, undefined, files, p => problems.push(p)).scenarios;
  expect(rows.map(r => r.id)).toEqual(['GOOD']);
  expect(problems.find(p => p.id === 'DUP')?.files).toEqual([join(dir, 'SCENE.yaml'), join(dir, 'scene.yaml')]);
  expect(problems.find(p => p.id === 'BAD')?.files).toEqual([join(dir, 'bad.yaml')]);
  expect(problems.find(p => p.id === 'EMPTY')?.files).toEqual([join(dir, 'empty.yaml')]);
  expect(problems.find(p => p.id === 'UNREADABLE')?.files).toEqual([join(dir, 'unreadable.yaml')]);
  loadSimWorldPack('supervisors', root, undefined, files, () => {});
  expect(log.mock.calls.filter(call => call[0] === 'ux.sim.pack-loader' && call[1] === 'problem')).toHaveLength(problems.length);
  expect(() => loadSimWorldPack('supervisors', root, undefined, files)).toThrow();
  const collisions = simPackCollisions(root, new Set([join(dir, 'scene.yaml')]), files);
  expect(collisions.map(c => [c.kept.source, c.added.source])).toEqual([[join(dir, 'SCENE.yaml'), join(dir, 'scene.yaml')]]);
  expect(simPackCollisions(root, new Set([join(dir, 'good.yaml')]), files)).toEqual([]);
  } finally { log.mockRestore(); }
});

test('a broken expect file and a pair of names in other capitals stop only their own scene', () => {
  const repo = '/fixture2', packs = join(repo, 'src/ux-sim/worlds'), shard = join(packs, 'packs/supervisors'), expects = join(packs, 'expect/supervisors');
  const code = join(repo, 'src/ux-sim/sim-world/supervisors');
  const data = new Map([
    [join(shard, 'pair.yaml'), pack('PAIR')], [join(shard, 'PAIR.yaml'), pack('PAIR')], [join(shard, 'good.yaml'), pack('GOOD')],
    [join(expects, 'broken.json'), '{'], [join(code, 'broken.ts'), ''],
  ]);
  const under = (dir: string) => [...new Set([...data.keys()].filter(p => p.startsWith(`${dir}/`)).map(p => p.slice(dir.length + 1).split('/')[0]!))];
  const files: PackFiles = { exists: p => data.has(p) || under(p).length > 0, list: under, isFile: p => data.has(p),
    read: p => { const value = data.get(p); if (value === undefined) throw new Error('unreadable'); return value; } };
  const problems: SimPackProblem[] = [];
  expect(loadSimWorldPack('supervisors', packs, undefined, files, p => problems.push(p)).scenarios.map(r => r.id)).toEqual(['GOOD']);
  expect(problems.map(p => p.id).sort()).toEqual(['BROKEN', 'PAIR']);
  expect(problems.find(p => p.id === 'BROKEN')?.files).toEqual([join(expects, 'broken.json')]);
  expect(() => loadSimWorldPack('supervisors', packs, undefined, files)).toThrow();
  data.delete(join(expects, 'broken.json'));
  expect(loadSimWorldPack('supervisors', packs, undefined, files).scenarios.map(r => r.id)).toEqual(['GOOD', 'PAIR']);
});
