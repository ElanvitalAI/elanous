import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkCoreEdgeProof, testStands, sceneImportsTarget, sceneReadCache, unsetDispatchKind } from './core-edge-proof.js';
import { simWorldScenarios as noKindScene } from '../../ux-sim/sim-world/supervisors/cell-door-no-kind-means-code.js';
import { door } from '../../ux-sim/sim-world/supervisors/judge-installed-finds-scenes.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

// CELL-DOOR-TEST-PROOF-REPO: an installed build has no *.test.ts — the door also looks in the repo the caller works in.
describe('a test proof exists in the working repo (on disk or on its main branch)', () => {
  test('on disk · only on main · nowhere · outside any repo', () => {
    const repo = mkdtempSync(join(tmpdir(), 'door-proof-repo-'));
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' });
    try {
      git('init', '-q', '-b', 'main');
      mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, 'src/a.test.ts'), 'export {};\n');
      writeFileSync(join(repo, 'src/landed.test.ts'), 'export {};\n');
      git('add', '.'); git('commit', '-q', '-m', 'c');
      git('checkout', '-q', '-b', 'work'); git('rm', '-q', 'src/landed.test.ts'); git('commit', '-q', '-m', 'drop on the work branch');
      expect(testStands('src/a.test.ts', repo)).toBe('found');
      expect(testStands('src/landed.test.ts', repo)).toBe('found');
      expect(testStands('src/nowhere.test.ts', repo)).toBe('not there');
      expect(testStands('src/a.test.ts', tmpdir())).toBe('not there');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

test('a partial copy at HQ is asked without downloading the file, and a copy that cannot answer says so', () => {
  const root = mkdtempSync(join(tmpdir(), 'door-proof-hq-')), full = join(root, 'full'), hq = join(root, 'hq'), before = process.env.ELANOUS_FED_GIT_DIR;
  const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  try {
    mkdirSync(join(full, 'src'), { recursive: true }); writeFileSync(join(full, 'src/a.test.ts'), 'export {};\n');
    git(full, 'init', '-q', '-b', 'main'); git(full, 'config', 'uploadpack.allowFilter', 'true'); git(full, 'add', '.'); git(full, 'commit', '-qm', 'c');
    expect(git(root, 'clone', '-q', '--no-checkout', '--filter=blob:none', `file://${full}`, hq).status).toBe(0);
    process.env.ELANOUS_FED_GIT_DIR = hq;
    renameSync(full, join(root, 'away'));   // a download would fail now
    expect([testStands('src/a.test.ts', root), testStands('src/b.test.ts', root)]).toEqual(['found', 'not there']);
    const missing = git(hq, 'rev-list', '--objects', '--missing=print', 'main').stdout.split('\n').filter(l => l.startsWith('?'));
    expect(missing).toHaveLength(1);        // the file itself was never fetched
    rmSync(join(hq, '.git/objects'), { recursive: true, force: true }); mkdirSync(join(hq, '.git/objects'));
    expect(testStands('src/a.test.ts', root)).toBe('could not ask');
    const proof = { kind: 'test' as const, ref: 'src/sim/only-here.test.ts', status: 'exists' as const };
    const said = checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'ASK', dispatchKind: 'code', contract: { contract: 'goal-contract@1', goal: 'ASK', sim: { device: 'land', status: 'exists' },
      core: [{ id: 'C1', claim: 'the share is kept', security4: 'none', proof }], edges: [], edges_none_reason: 'one row is enough here', universe: [{ id: 'U1', universe: 'test', event: 'a cell is written', proof: { kind: 'synthetic', ref: 'elanous sim run land/X', status: 'exists' } }] } }).error ?? '';
    expect(said).toContain('git gave no answer about src/sim/only-here.test.ts; ask again'); expect(said).not.toContain('missing');
  } finally { if (before === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = before; rmSync(root, { recursive: true, force: true }); }
}, 30_000);

describe('CELL-DOOR-NO-KIND-MEANS-CODE: a cell with no dispatchKind is a code cell at the door', () => {
  test('policy default = code (the conductor\'s unset_dispatch_kind) · a declared writer\'s kind-less contractless cell is refused · a store driver without origin and a non-code kind are not', () => {
    expect(unsetDispatchKind()).toBe('code');
    const hand = { by: 'hand' as const, via: 'cli' };
    expect(checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'NK', origin: hand }).error).toContain('Incomplete contract');
    expect(checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'NK', origin: { by: 'generator', generator: 'g', purpose: 'work' } }).error).toContain('Incomplete contract');
    expect(checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'NK', dispatchKind: 'ops', origin: hand })).toEqual({});
    expect(checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'NK' })).toEqual({});
    // an existing card (a set that keeps the kind) is not re-judged by the contract rule — the 957 contractless cells stay as they are
    expect(checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'NK', origin: hand, existingCard: true })).toEqual({});
  });

  test('scene supervisors/CELL-DOOR-NO-KIND-MEANS-CODE: real store door ⊕ conductor verify', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'cell-door-no-kind-'));
    try {
      const ctx = { universeRoot, seed: 1, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
      expect(await noKindScene[0]!.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
});

test('repeated scene proof lookups read a pack once and reload when its shard directory changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-pack-cache-'));
  const dir = join(root, 'src/ux-sim/worlds/packs/supervisors');
  const module = 'src/ux-sim/sim-world/supervisors/cache-fixture.ts';
  const proof = { kind: 'sim', ref: 'supervisors/CACHE-FIXTURE', status: 'exists' } as const;
  const first = join(dir, 'first.yaml');
  const second = join(dir, 'second.yaml');
  const packReads = spyOn(fs, 'readFileSync');
  try {
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
    writeFileSync(join(root, module), 'export {};');
    writeFileSync(first, `schema: 1\nworld: supervisors\nscenarios:\n  - id: CACHE-FIXTURE\n    module: ${module}\n`);
    for (const _ of [1, 2, 3]) expect(sceneImportsTarget(proof, [module], root)).toBe(true);
    expect(packReads.mock.calls.filter(([file]) => file === first)).toHaveLength(1);
    renameSync(first, second);
    expect(sceneImportsTarget(proof, [module], root)).toBe(true);
    expect(packReads.mock.calls.filter(([file]) => file === second)).toHaveLength(1);
  } finally {
    packReads.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unrelated unreadable shard does not change a missing scene result', () => {
  const root = mkdtempSync(join(tmpdir(), 'door-scenes-'));
  const dir = join(root, 'src/ux-sim/worlds/packs/graph');
  const contract = {
    contract: 'goal-contract@1' as const,
    core: [{ id: 'C1', claim: 'the scene exists', security4: 'none' as const, proof: { kind: 'sim' as const, ref: 'graph/NO-SUCH-SCENE', status: 'exists' as const } }],
    sim: { device: 'graph', status: 'exists' as const },
    edges: [], universe: [],
  };
  const check = () => checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'TEST', contract, repoRoot: root }).error ?? '';
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fixture.yaml'), 'schema: 1\nworld: graph\nscenarios: [{id: FIXTURE, module: src/ux-sim/sim-world/graph/fixture.ts}]\n');
    expect(check()).toContain('missing');
    writeFileSync(join(dir, 'fixture.yaml'), 'schema: broken\n');
    expect(check()).toContain('missing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('existing shipped and pre-installation scene packs pass the goal door', () => {
  const root = mkdtempSync(join(tmpdir(), 'door-existing-'));
  const dir = join(root, 'src/ux-sim/worlds/packs/graph');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'scene.yaml'), 'schema: 1\nworld: graph\nscenarios: [{id: LOCAL-SCENE, module: src/ux-sim/sim-world/graph/fixture.ts}]\n');
    expect(door('graph/WEAVE-SHIPPED-ALL-INSTALL')).toBe('accepted');
    expect(door('graph/WEAVE-FROM-OLD-FORM')).toBe('accepted');
    expect(door('graph/LOCAL-SCENE', root)).toBe('accepted');
    expect(door('graph/NO-SUCH-SCENE', root)).toContain('(missing)');
    writeFileSync(join(dir, 'scene.yaml'), 'broken');
    expect(door('graph/NO-SUCH-SCENE', root)).toContain('(missing)');
    writeFileSync(join(dir, 'scene.yaml'), 'schema: 1\nworld: graph\nscenarios: [{id: LOCAL-SCENE, module: src/ux-sim/sim-world/graph/fixture.ts}]\n');
    expect(door('graph/LOCAL-SCENE', root)).toBe('accepted');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// PROOF-READ-ON-MAIN: a checkout whose files are days old still names what main has.
test('with a main ref, main says which proofs exist: a scene that landed later counts, one taken off main does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'door-main-')), at = (path: string) => join(root, path);
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' });
  const put = (id: string, body: string) => {
    for (const dir of ['src/ux-sim/worlds/packs/graph', 'src/ux-sim/sim-world/graph', 'src/kit']) mkdirSync(at(dir), { recursive: true });
    writeFileSync(at(`src/ux-sim/worlds/packs/graph/${id}.yaml`), `schema: 1\nworld: graph\nscenarios:\n  - { id: ${id}, module: src/ux-sim/sim-world/graph/${id}.ts }\n`);
    writeFileSync(at(`src/ux-sim/sim-world/graph/${id}.ts`), body);
  };
  const check = (id: string, mainRef?: string, targetPaths: string[] = [], proof: object = { kind: 'sim', ref: `graph/${id}`, status: 'exists' }) => checkCoreEdgeProof('launch', { subject: 'goal', id: 'T', evidenceTags: [], repoRoot: root, targetPaths, ...(mainRef ? { mainRef } : {}),
    contract: { value: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'it holds', security4: 'none', proof }], sim: { device: 'graph', status: 'exists' }, edges: [], universe: [] } } } as never).error ?? '';
  try {
    git('init', '-q', '-b', 'main'); put('OLD-ONE', "import '../../../kit/part.js';\n"); writeFileSync(at('src/kit/part.ts'), 'export {};\n'); writeFileSync(at('src/kit/other.ts'), 'export {};\n');
    git('add', '.'); git('commit', '-qm', 'old'); git('branch', 'standing');
    put('NEW-ONE', "import '../../../kit/part.js';\n"); writeFileSync(at('src/kit/new.test.ts'), 'export {};\n'); rmSync(at('src/ux-sim/worlds/packs/graph/OLD-ONE.yaml'));
    git('add', '-A'); git('commit', '-qm', 'new'); git('checkout', '-q', 'standing');
    const test = { kind: 'test', ref: 'src/kit/new.test.ts', status: 'exists' };
    expect([check('NEW-ONE'), check('OLD-ONE')].map(e => e.includes('proof unavailable'))).toEqual([true, false]);
    expect([check('NEW-ONE', 'main'), check('OLD-ONE', 'main')].map(e => e.includes('proof unavailable'))).toEqual([false, true]);
    expect([check('', undefined, [], test), check('', 'main', [], test)].map(e => e.includes('proof unavailable'))).toEqual([true, false]);
    // what the scene imports is read on main too
    expect([check('NEW-ONE', 'main', ['src/kit/part.ts']), check('NEW-ONE', 'main', ['src/kit/other.ts'])].map(e => e.includes('must import'))).toEqual([false, true]);
    // no such ref: the files answer, as before
    expect(check('OLD-ONE', 'refs/remotes/origin/none')).not.toContain('proof unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('round scene cache reuses expectations and imports but invalidates both on file changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-round-'));
  const worlds = join(root, 'src/ux-sim/worlds');
  const packs = join(worlds, 'packs/graph');
  const module = 'src/ux-sim/sim-world/graph/fixture.ts';
  const expectFile = join(worlds, 'sim-world-expect.json');
  const source = join(root, module);
  const proof = { kind: 'sim', ref: 'graph/ROUND-FIXTURE', status: 'exists' } as const;
  const table = (productFiles: string[]) => JSON.stringify({ schema: 1, entries: { 'graph/ROUND-FIXTURE': { expect: 'green', reason: 'fixture', greenSince: 'today', productFiles } } });
  mkdirSync(packs, { recursive: true }); mkdirSync(join(root, 'src/ux-sim/sim-world/graph'), { recursive: true });
  writeFileSync(join(packs, 'fixture.yaml'), `schema: 1\nworld: graph\nscenarios:\n  - id: ROUND-FIXTURE\n    module: ${module}\n`);
  writeFileSync(source, "import '../../../kit/a.js';");
  writeFileSync(expectFile, table(['src/kit/b.ts']));
  const reads = spyOn(fs, 'readFileSync');
  try {
    const cache = sceneReadCache();
    for (let i = 0; i < 3; i++) {
      expect(sceneImportsTarget(proof, ['src/kit/a.ts'], root, cache)).toBe(true);
      expect(sceneImportsTarget(proof, ['src/kit/b.ts'], root, cache)).toBe(true);
    }
    expect(reads.mock.calls.filter(([path]) => path === source)).toHaveLength(1);
    expect(reads.mock.calls.filter(([path]) => path === expectFile)).toHaveLength(1);
    writeFileSync(source, "import '../../../kit/c.js';");
    writeFileSync(expectFile, table(['src/kit/different.ts']));
    expect(sceneImportsTarget(proof, ['src/kit/a.ts'], root, cache)).toBe(false);
    expect(sceneImportsTarget(proof, ['src/kit/b.ts'], root, cache)).toBe(false);
    expect(sceneImportsTarget(proof, ['src/kit/c.ts'], root, cache)).toBe(true);
    expect(sceneImportsTarget(proof, ['src/kit/different.ts'], root, cache)).toBe(true);
    expect(reads.mock.calls.filter(([path]) => path === source)).toHaveLength(2);
    expect(reads.mock.calls.filter(([path]) => path === expectFile)).toHaveLength(2);
  } finally { reads.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});
