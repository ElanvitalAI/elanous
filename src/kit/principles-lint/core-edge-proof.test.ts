import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkCoreEdgeProof, inWorkingRepo, sceneImportsTarget, unsetDispatchKind } from './core-edge-proof.js';
import { simWorldScenarios as noKindScene } from '../../ux-sim/sim-world/supervisors/cell-door-no-kind-means-code.js';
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
      expect(inWorkingRepo('src/a.test.ts', repo)).toBe(true);
      expect(inWorkingRepo('src/landed.test.ts', repo)).toBe(true);
      expect(inWorkingRepo('src/nowhere.test.ts', repo)).toBe(false);
      expect(inWorkingRepo('src/a.test.ts', tmpdir())).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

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
