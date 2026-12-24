import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { currentHashes, readUndoStore, rowTextHash } from './store.js';

const temps: string[] = [];
const originalEnv = { ...process.env };
afterEach(() => { process.env = { ...originalEnv }; for (const path of temps.splice(0)) rmSync(path, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'undo-store-')); temps.push(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'a@b' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, body: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); };
  git('init', '-q');
  put('src/ux-sim/worlds/packs/demo/CASE.yaml', 'scenarios:\n  - id: CASE\n    module: src/ux-sim/sim-world/demo/case.ts\n');
  put('src/ux-sim/sim-world/demo/case.ts', "import './helper.js';\n");
  put('src/ux-sim/sim-world/demo/helper.ts', 'export const value = 1;\n');
  put('src/product.ts', 'export const product = 1;\n');
  git('add', '.'); git('commit', '-qm', 'initial');
  return { root, put, git, commit: git('rev-parse', 'HEAD') };
}

test('empty and corrupt stores are distinguished; row hash trims', () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-store-')); temps.push(root);
  expect(readUndoStore(root)).toEqual({ records: [], rows: [] });
  expect(rowTextHash('  row\n')).toBe(rowTextHash('row'));
  mkdirSync(join(root, 'undo-records')); writeFileSync(join(root, 'undo-records/records.jsonl'), '{broken\n');
  expect(() => readUndoStore(root)).toThrow();
});

test('hashes follow committed scene imports and products, not checkout changes', () => {
  const { root, put, git, commit } = fixture();
  const old = currentHashes(root, commit, 'demo/CASE', ['src/product.ts']);
  expect(() => currentHashes(root, commit, 'demo/CASE', ['src/product.ts', 'src/missing.ts'])).toThrow();
  expect(currentHashes(root, commit, 'demo/CASE', ['src/product.ts', 'src/missing.ts'], { omitUnreadableProducts: true })).toEqual(old);
  expect(Object.keys(old.sceneFiles).sort()).toEqual(['src/ux-sim/sim-world/demo/case.ts', 'src/ux-sim/sim-world/demo/helper.ts', 'src/ux-sim/worlds/packs/demo/CASE.yaml#CASE']);
  put('src/ux-sim/sim-world/demo/helper.ts', 'changed'); put('src/product.ts', 'changed');
  expect(currentHashes(root, commit, 'demo/CASE', ['src/product.ts'])).toEqual(old);
  git('add', '.'); git('commit', '-qm', 'changed');
  const now = currentHashes(root, git('rev-parse', 'HEAD'), 'demo/CASE', ['src/product.ts']);
  expect(now.sceneFiles['src/ux-sim/sim-world/demo/helper.ts']).not.toBe(old.sceneFiles['src/ux-sim/sim-world/demo/helper.ts']);
  expect(now.productFiles['src/product.ts']).not.toBe(old.productFiles['src/product.ts']);
  // the settings of the scene count; a neighbour in the same pack does not
  const pack = (own: string, next: string) => { put('src/ux-sim/worlds/packs/demo/CASE.yaml', `scenarios:\n  - id: CASE\n    module: src/ux-sim/sim-world/demo/case.ts\n${own}  - id: NEXT\n    module: ${next}\n`); git('commit', '-qam', 'pack'); return currentHashes(root, git('rev-parse', 'HEAD'), 'demo/CASE', ['src/product.ts']); };
  const neighbour = pack('', 'src/product.ts'); expect(neighbour).toEqual(now);
  expect(pack('    faults: [slow]\n', 'src/product.ts').sceneFiles).not.toEqual(now.sceneFiles);
  expect(() => currentHashes(root, commit, 'demo/MISSING', ['src/product.ts'])).toThrow();
});
