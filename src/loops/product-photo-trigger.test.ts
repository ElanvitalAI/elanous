import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listGraphRuns } from '../graph-runner/runner.js';
import { dispatchProductPhotos, productPhotoFolder } from './product-photo-trigger.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('only stable images in the selected folder dispatch, once per content through the real registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'photo-trigger-')); roots.push(root);
  const folder = join(root, 'photos'); mkdirSync(folder);
  const graphPath = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(graphPath, 'graph_id: photo-test\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  writeFileSync(join(folder, 'one.png'), 'photo');
  writeFileSync(join(folder, 'duplicate.jpg'), 'photo');
  writeFileSync(join(folder, 'notes.txt'), 'not an image');
  writeFileSync(join(folder, 'empty.png'), '');
  symlinkSync(graphPath, join(folder, 'link.png'));
  const options = { folder, graphPath, graphId: 'photo-test', registryRoot: root, stateRoot: root };
  const first = await dispatchProductPhotos(options);
  expect(first).toHaveLength(2);
  expect(first.filter(result => result.mode === 'start')).toHaveLength(1);
  await dispatchProductPhotos(options);
  expect(listGraphRuns(root).runs.filter(run => run.graphId === 'photo-test')).toHaveLength(1);
  writeFileSync(join(folder, 'one.png'), 'new photo');
  await dispatchProductPhotos(options);
  expect(listGraphRuns(root).runs.filter(run => run.graphId === 'photo-test')).toHaveLength(2);
});

test('deferred candidates do not enter the dedupe registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'photo-defer-')); roots.push(root);
  const folder = join(root, 'photos'); mkdirSync(folder);
  const graphPath = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(graphPath, 'graph_id: photo-test\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  writeFileSync(join(folder, 'one.png'), 'photo');
  const options = { folder, graphPath, graphId: 'photo-test', registryRoot: root, stateRoot: root };
  expect(await dispatchProductPhotos({ ...options, beforeDispatch: async () => false })).toHaveLength(0);
  expect(listGraphRuns(root).runs).toHaveLength(0);
  expect((await dispatchProductPhotos(options))[0].mode).toBe('start');
});

test('policy selects exactly one folder and rejects invalid values', () => {
  const root = mkdtempSync(join(tmpdir(), 'photo-policy-')); roots.push(root);
  const policy = join(root, 'policy.yaml');
  writeFileSync(policy, 'product_photo_folder: null\n');
  expect(productPhotoFolder(policy)).toBeUndefined();
  writeFileSync(policy, 'product_photo_folder: /chosen/photos\n');
  expect(productPhotoFolder(policy)).toBe('/chosen/photos');
  writeFileSync(policy, 'product_photo_folder: [one, two]\n');
  expect(() => productPhotoFolder(policy)).toThrow('Invalid product photo folder');
});

test('an unchosen folder causes no read or dispatch', async () => {
  const result = await dispatchProductPhotos({ graphPath: '/missing', graphId: 'missing', registryRoot: '/missing', stateRoot: '/missing' });
  expect(result).toEqual([]);
});
