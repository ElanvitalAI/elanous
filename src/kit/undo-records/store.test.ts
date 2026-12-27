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

test('finds a scene named only through a neighbour row module and rejects zero or duplicate exports', () => {
  const { root, put, git } = fixture();
  put('src/ux-sim/sim-world/demo/case.ts', "import './helper.js';\n// COMMENT_ONLY\nexport const simWorldScenarios = [\n  { id: 'CASE', run: async () => ({ ok: true }) },\n  { id: 'BY_MOD', run: async () => ({ ok: true }) },\n  { id: 'BY_MOD_EXTRA', run: async () => ({ ok: true }) },\n];\n");
  git('commit', '-qam', 'add neighbour export');
  const head = git('rev-parse', 'HEAD');
  const byMod = currentHashes(root, head, 'demo/BY_MOD', ['src/product.ts']);
  expect(Object.keys(byMod.sceneFiles).sort()).toEqual([
    'src/ux-sim/sim-world/demo/case.ts',
    'src/ux-sim/sim-world/demo/helper.ts',
    'src/ux-sim/worlds/packs/demo/CASE.yaml#CASE',
  ]);
  const own = currentHashes(root, head, 'demo/CASE', ['src/product.ts']);
  expect(Object.keys(own.sceneFiles).sort()).toEqual([
    'src/ux-sim/sim-world/demo/case.ts',
    'src/ux-sim/sim-world/demo/helper.ts',
    'src/ux-sim/worlds/packs/demo/CASE.yaml#CASE',
  ]);
  expect(() => currentHashes(root, head, 'demo/COMMENT_ONLY', ['src/product.ts'])).toThrow('demo/COMMENT_ONLY');
  expect(() => currentHashes(root, head, 'demo/NO_SUCH_SCENE', ['src/product.ts'])).toThrow('demo/NO_SUCH_SCENE');

  // Changing the neighbour pack row invalidates BY_MOD hashes
  put('src/ux-sim/worlds/packs/demo/CASE.yaml', 'scenarios:\n  - id: CASE\n    module: src/ux-sim/sim-world/demo/case.ts\n    faults: [slow]\n');
  git('commit', '-qam', 'change neighbour row');
  expect(currentHashes(root, git('rev-parse', 'HEAD'), 'demo/BY_MOD', ['src/product.ts']).sceneFiles).not.toEqual(byMod.sceneFiles);

  // Two modules exporting the same scene id are refused with the scene name
  put('src/ux-sim/sim-world/demo/second.ts', "export const simWorldScenarios = [{ id: 'BY_MOD', run: async () => ({ ok: true }) }];\n");
  put('src/ux-sim/worlds/packs/demo/SECOND.yaml', 'scenarios:\n  - id: SECOND\n    module: src/ux-sim/sim-world/demo/second.ts\n');
  git('add', '.'); git('commit', '-qm', 'duplicate export');
  expect(() => currentHashes(root, git('rev-parse', 'HEAD'), 'demo/BY_MOD', ['src/product.ts'])).toThrow('demo/BY_MOD');
});
