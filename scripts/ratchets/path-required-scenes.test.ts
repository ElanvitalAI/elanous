import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadRatchetPerTestTimeoutMs } from './always-ratchets.js';
import { simWorldScenarios } from '../../src/ux-sim/sim-world/supervisors/GOAL-FLEET-E2E-PREGATE-GATE-PROOF.js';
import { checkPolicyScenes } from '../../src/ux-sim/sim-world/land/A-CHANGED-POLICY-RUNS-ITS-SCENES.js';
import type { SimWorldScenarioContext } from '../../src/ux-sim/sim-world/types.js';
import {
  PATH_REQUIRED_SCENES_POLICY_PATH, parsePathRequiredScenesPolicy, resolveRequiredScenes, runPathRequiredScenesCli, inventoryPolicyScenes,
} from './path-required-scenes.js';

const shipped = readFileSync(resolve(import.meta.dir, '../..', PATH_REQUIRED_SCENES_POLICY_PATH), 'utf8');
const scene = 'src/ux-sim/sim-world/fleet/capsule-e2e-chain.sim.test.ts';
const repair = 'src/ux-sim/sim-world/fleet/capsule-e2e-repair.sim.test.ts';
const boot = 'apps/desktop/scripts/boot-smoke.test.ts';

test('shipped fleet policy covers each boundary and matches files exactly', () => {
  const policy = parsePathRequiredScenesPolicy(shipped);
  for (const missing of [scene, repair]) {
    expect(() => resolveRequiredScenes(policy, ['src/worker/fleet-batch.ts'], path => path !== missing))
      .toThrow('Missing required scene: ' + missing);
  }
  for (const file of [
    'src/worker/nested/a.ts', 'src/self-implement/seams.ts', 'src/kit/fleet-conductor/index.ts',
    'src/llm/brain-relay/policy.ts', 'src/kit/brain-supply/fleet.ts',
    'src/git-fs/worktree.ts', 'graphs/policies/fleet-conductor.yaml', 'graphs/policies/remote-universe.yaml',
  ]) {
    expect(resolveRequiredScenes(policy, [file], () => true)).toMatchObject({
      matched: ['fleet-capsule-chain', 'desktop-main-boot'], tests: [boot, scene, repair],
    });
  }
  const light = 'src/ux-sim/sim-world/ops/doctor-light-entry.sim.test.ts';
  for (const file of ['src/cli/universe-flags.ts', 'src/worker/fleet-capsule-brain.ts']) {
    expect(resolveRequiredScenes(policy, [file], () => true)).toMatchObject({
      matched: ['fleet-capsule-chain', 'light-cli-entry', 'desktop-main-boot'], tests: [boot, scene, repair, light],
    });
  }
  for (const file of ['src/light-cli.ts', 'src/cli/doctor-entry.ts', 'src/cli/test-live-llm.ts']) {
    expect(resolveRequiredScenes(policy, [file], () => true)).toMatchObject({ matched: ['light-cli-entry', 'desktop-main-boot'], tests: [boot, light] });
  }
  expect(resolveRequiredScenes(policy, ['src/workers/a.ts', 'src/git-fs/worktree.ts.bak'], () => true).tests).toEqual([boot]);
  // The change that stopped every desktop build (#50525) touched none of apps/desktop.
  expect(resolveRequiredScenes(policy, ['src/rtcu/office-recipe.ts', 'graphs/policies/office-recipe.yaml'], () => true).tests).toEqual([boot]);
  expect(resolveRequiredScenes(policy, ['docs/a.md', 'scripts/a.ts'], () => true).tests).toEqual([]);
});

const rule = { id: 'test', paths: ['src/'], scenes: [scene, 'a.test.ts'] };
const parseRules = (rules: unknown[], pending: unknown[] = []) =>
  parsePathRequiredScenesPolicy(JSON.stringify({ schema: 1, rules, pending }));

test('overlapping rules deduplicate and sort, pending is scoped to one scene', () => {
  const policy = parseRules([rule, { ...rule, id: 'also' }],
    [{ scene, cell: 'FLEET-E2E-INTEGRATION-SCENE', on_missing: 'skip-until-present' }]);
  const changed = ['src/a.ts', 'src/b.ts'];
  expect(resolveRequiredScenes(policy, changed, () => true).tests).toEqual(['a.test.ts', scene]);
  expect(resolveRequiredScenes(policy, changed, file => file !== scene).skipped).toEqual([scene]);
  expect(() => resolveRequiredScenes(policy, changed, () => false)).toThrow('Missing required scene: a.test.ts');
});

test('unsafe or malformed rules fail even before matching', () => {
  for (const path of ['/a', '../a', 'a/../b', 'a//b', 'a/./b', '-a', '.git/a', 'node_modules/x', 'a\\b', '**', 'a/*']) {
    expect(() => parseRules([{ ...rule, paths: [path] }])).toThrow();
    expect(() => parseRules([{ ...rule, scenes: [path + '/a.test.ts'] }])).toThrow();
  }
  for (const scenes of [[], ['x.ts'], ['*.test.ts'], ['a.spec.ts']]) {
    expect(() => parseRules([{ ...rule, scenes }])).toThrow();
  }
  expect(() => parseRules([rule], [{ scene: 'z.test.ts', cell: 'NEXT', on_missing: 'skip' }])).toThrow();
  expect(() => parseRules([rule, rule])).toThrow();
  expect(() => parsePathRequiredScenesPolicy('schema: 2')).toThrow();
});

test('changed-from reads CRLF and pending never permits a symlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'required-scenes-'));
  try {
    const policy = join(root, PATH_REQUIRED_SCENES_POLICY_PATH);
    mkdirSync(dirname(policy), { recursive: true });
    writeFileSync(policy, JSON.stringify(parseRules([{ ...rule, paths: ['src/a.ts'], scenes: [scene] }],
      [{ scene, cell: 'FLEET-E2E-INTEGRATION-SCENE', on_missing: 'skip-until-present' }])));
    const list = join(root, 'changed');
    writeFileSync(list, 'README.md\r\nsrc/a.ts\r\n');
    const lines: string[] = [];
    const run = () => runPathRequiredScenesCli(['--json', '--changed-from', list], root,
      { log: line => lines.push(line), error: line => lines.push(line) });
    expect(run()).toBe(0);
    expect(JSON.parse(lines[0]!)).toMatchObject({ tests: [], skipped: [scene] });
    // git diff -z: raw non-ASCII bytes, NUL-separated. The only matching path is non-ASCII and deleted (never on disk):
    // the resolver matches changed names, it never stats them.
    writeFileSync(policy, JSON.stringify(parseRules([{ ...rule, paths: ['src/'], scenes: [scene] }],
      [{ scene, cell: 'FLEET-E2E-INTEGRATION-SCENE', on_missing: 'skip-until-present' }])));
    writeFileSync(list, 'docs/x.md\0src/한글/지운 파일.ts\0');
    lines.length = 0;
    expect(run()).toBe(0);
    expect(JSON.parse(lines[0]!)).toMatchObject({ matched: ['test'], skipped: [scene] });
    lines.length = 0;
    writeFileSync(list, 'docs/title\nsrc/worker/fake.ts\0');
    expect(run()).toBe(0);
    expect(JSON.parse(lines[0]!)).toMatchObject({ matched: [], skipped: [] });
    lines.length = 0;
    mkdirSync(dirname(join(root, scene)), { recursive: true });
    symlinkSync('missing', join(root, scene));
    expect(run()).toBe(1);
    expect(lines[0]).toContain('Symlink');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervisors proof exercises the real resolver CLI in an isolated checkout', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'pregate-proof-'));
  try {
    const events: string[] = [];
    const ctx = { universeRoot, recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['missing', 'pending', 'unsafe', 'fleet', 'unrelated', 'worker', 'policy', 'unrelated', 'missing', 'delta', 'mixed', 'rename']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, loadRatchetPerTestTimeoutMs(resolve(import.meta.dir, '../..')));

test('policy inventory orders the narrowest scenes and names the overflow', () => {
  const root = mkdtempSync(join(tmpdir(), 'policy-inventory-'));
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  try {
    put('graphs/policies/a.yaml', ''); put('graphs/policies/b.yaml', '');
    put('src/ux-sim/sim-world/land/a.ts', 'a.yaml b.yaml');
    put('src/ux-sim/sim-world/land/b.ts', 'graphs/policies/a.yaml');
    put('src/ux-sim/sim-world/land/c.ts', 'a.yaml');
    put('src/ux-sim/sim-world/land/no.ts', 'not-a.yaml');
    put('src/ux-sim/sim-world/land/a-shared.ts', 'a.yaml');   // no pack names it: no scene
    put('src/ux-sim/worlds/packs/land/x.yaml', `world: land\nscenarios:\n${['a', 'b', 'c'].map(n => `  - id: ${n.toUpperCase()}\n    module: src/ux-sim/sim-world/land/${n}.ts\n`).join('')}`);
    expect(inventoryPolicyScenes(root, ['graphs/policies/a.yaml'], 2)).toEqual({
      references: { 'src/ux-sim/sim-world/land/b.ts': ['land/B'], 'src/ux-sim/sim-world/land/c.ts': ['land/C'] },
      selected: ['src/ux-sim/sim-world/land/b.ts', 'src/ux-sim/sim-world/land/c.ts'], omitted: ['src/ux-sim/sim-world/land/a.ts'],
    });
    expect(inventoryPolicyScenes(root, ['docs/readme.md'], 2)).toEqual({ references: {}, selected: [], omitted: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real desk checks policy scenes, names overflow and subtracts base red', () => {
  const root = mkdtempSync(join(tmpdir(), 'changed-policy-scene-'));
  try { expect(checkPolicyScenes(root)).toEqual([]); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('pending rejects an unrelated owner or scene', () => {
  const chain = 'src/ux-sim/sim-world/fleet/capsule-e2e-chain.sim.test.ts';
  for (const entry of [
    { scene: chain, cell: 'NEXT', on_missing: 'skip-until-present' },
    { scene: 'z.test.ts', cell: 'FLEET-E2E-INTEGRATION-SCENE', on_missing: 'skip-until-present' },
  ]) {
    expect(() => parseRules([{ ...rule, scenes: [entry.scene] }], [entry])).toThrow('Invalid pending scene');
  }
});
