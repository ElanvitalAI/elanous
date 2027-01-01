import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parsePathRequiredScenesPolicy, PATH_REQUIRED_SCENES_POLICY_PATH, runPathRequiredScenesCli } from '../../../../scripts/ratchets/path-required-scenes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-E2E-PREGATE-GATE-PROOF', title: 'Fleet changes require the capsule chain as soon as it lands',
  async run(ctx) {
    const scene = chain;
    const repair = 'src/ux-sim/sim-world/fleet/capsule-e2e-repair.sim.test.ts';
    const change = 'src/worker/fleet-child-harness.ts';
    const shipped = readFileSync(resolve(import.meta.dir, '../../../..', PATH_REQUIRED_SCENES_POLICY_PATH), 'utf8');
    const policy = join(ctx.universeRoot, PATH_REQUIRED_SCENES_POLICY_PATH);
    mkdirSync(dirname(policy), { recursive: true });
    const run = (kind: string | null, file: string) => {
      const tests: string[] = [], errors: string[] = [];
      const code = runPathRequiredScenesCli(['--list', '--changed', file], ctx.universeRoot, {
        log: line => tests.push(line), error: line => errors.push(line),
      });
      const receipt = { code, tests, errors };
      if (kind !== null) ctx.recorder.event(kind, receipt);
      return receipt;
    };

    // Keep both absence cases reproducible after the integration cell retires pending.
    const rule = { id: 'capsule', paths: ['src/worker/'], scenes: [scene] };
    const base = { schema: 1, rules: [rule] };
    writeFileSync(policy, JSON.stringify(base));
    assert.deepEqual(run('missing', change), { code: 1, tests: [], errors: [`Missing required scene: ${scene}`] });
    writeFileSync(policy, JSON.stringify({ ...base, pending: [
      { scene, cell: 'FLEET-E2E-INTEGRATION-SCENE', on_missing: 'skip-until-present' },
    ] }));
    assert.deepEqual(run('pending', change), { code: 0, tests: [], errors: [] });
    writeFileSync(policy, JSON.stringify({ ...base, rules: [{ ...rule, scenes: ['../escape.test.ts'] }] }));
    assert.equal(run('unsafe', change).code, 1);

    // The traversal resolves to a real file: a missing-file error cannot mask a lost validator.
    const unsafe = 'present/../present.test.ts';
    mkdirSync(join(ctx.universeRoot, 'present'), { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'present.test.ts'), '');
    writeFileSync(policy, JSON.stringify({ ...base, rules: [{ ...rule, scenes: [unsafe] }] }));
    const expectedUnsafe = { code: 1, tests: [], errors: [`ALWAYS_RATCHETS_POLICY_INVALID: unsafe path segment in "${unsafe}"`] };
    // These assertions augment the existing unsafe event without changing its public sequence.
    const c1Unsafe = run(null, change);
    assert.deepEqual(c1Unsafe, expectedUnsafe, `C1: present unsafe scene must be rejected with ${JSON.stringify(expectedUnsafe)}; observed ${JSON.stringify(c1Unsafe)}`);
    const e1Unsafe = run(null, change);
    assert.deepEqual(e1Unsafe, expectedUnsafe, `E1: present unsafe scene must be rejected with ${JSON.stringify(expectedUnsafe)}; observed ${JSON.stringify(e1Unsafe)}`);

    writeFileSync(policy, shipped);
    for (const file of parsePathRequiredScenesPolicy(shipped).rules.flatMap(row => row.scenes)) {
      mkdirSync(dirname(join(ctx.universeRoot, file)), { recursive: true });
      writeFileSync(join(ctx.universeRoot, file), ''); // Resolver observes file presence only.
    }
    assert.deepEqual(run('fleet', change), { code: 0, tests: ['apps/desktop/scripts/boot-smoke.test.ts', scene, repair], errors: [] });
    assert.deepEqual(run('unrelated', 'docs/guide.md'), { code: 0, tests: [], errors: [] });
    for (const event of ['worker', 'policy', 'unrelated', 'missing', 'delta', 'mixed', 'rename'] as const) {
      ctx.recorder.event(event, checkLightPregate(event));
    }
    return { ok: true };
  },
}];

const chain = 'src/ux-sim/sim-world/fleet/capsule-e2e-chain.sim.test.ts';
const repair = 'src/ux-sim/sim-world/fleet/capsule-e2e-repair.sim.test.ts';

const policyFile = 'graphs/policies/fleet-conductor.yaml';
type Event = 'worker' | 'policy' | 'unrelated' | 'missing' | 'delta' | 'mixed' | 'rename';

export function checkLightPregate(event: Event) {
  // Keep delta's independent git grep fallback from selecting either marker test.
  const worker = event === 'delta' ? 'src/worker/unique-delta-input.ts' : 'src/worker/x.ts';
  const repo = mkdtempSync(join(tmpdir(), 'fleet-light-'));
  try {
    const root = resolve(import.meta.dir, '../../../..');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
    const put = (file: string, body: string) => {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), body);
    };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'sim@example.invalid');
    for (const file of ['scripts/ratchets/path-required-scenes.ts', 'scripts/ratchets/always-ratchets.ts']) {
      put(file, readFileSync(join(root, file), 'utf8'));
    }
    put(PATH_REQUIRED_SCENES_POLICY_PATH, JSON.stringify({
      schema: 1, rules: [{ id: 'fleet', paths: ['src/worker/', policyFile], scenes: [chain, repair] }],
    }));
    const marker = (name: string) => `import { expect, test } from 'bun:test';
test('${name}', () => { require('node:fs').appendFileSync('ran', '${name}\\n'); expect(1).toBe(1); });\n`;
    put(chain, marker('chain'));
    if (event !== 'missing') put(repair, marker('repair'));
    put('scripts/ci-typecheck-changed.ts', 'export {};\n');
    put('src/self-implement/pwa-import-graph.ts', 'export const reverseImportAffectedRoots = () => ({receiptScope:true, roots:new Set()});\n');
    put('src/ux-sim/worlds/packs/fleet/example.yaml', 'scenarios:\n  - { id: EXAMPLE, module: src/ux-sim/sim-world/fleet/example.ts }\n');
    put('bin/elanous.mjs', `console.log(JSON.stringify({schema:'simkit-receipt@1',verdict:'green',totals:{pass:1,failures:0}}));\n`);
    put(worker, 'export const x = 0;\n');
    git('add', '-A'); git('commit', '-qm', 'base');
    const measuredMain = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', measuredMain);
    if (event === 'unrelated') put('docs/guide.md', 'change\n');
    else if (event === 'rename') git('mv', worker, 'moved.ts');
    else if (event === 'policy' || event === 'mixed') {
      put(policyFile, 'enabled: true\n');
      if (event === 'mixed') put('src/ux-sim/sim-world/fleet/example.ts', 'export {};\n');
    } else put(worker, 'export const x = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    symlinkSync(join(root, 'node_modules'), join(repo, 'node_modules'), 'dir');
    // Feed the same synthetic PR to the detached Python worker's focused selector.
    if (['policy', 'rename', 'unrelated', 'missing'].includes(event)) {
      const probe = spawnSync('python3', ['-B', '-c', `
import json, runpy, sys
select = runpy.run_path(sys.argv[1])['required_scene_focus']
receipt = {}
tests = select('.', sys.argv[2], sys.argv[3], ['bun'], receipt, json.loads(sys.argv[4]))
print(json.dumps([tests, receipt['requiredScenes']]))
`, join(root, 'seat-state/RES/tools/pregate.py'), measuredMain, head,
        JSON.stringify(event === 'rename' ? [chain] : [])], { cwd: repo, encoding: 'utf8' });
      if (event === 'missing') {
        assert.equal(probe.status, 1);
        assert.match(probe.stderr, /REQUIRED_SCENES_RESOLVE_FAILED:Missing required scene/);
      } else {
        assert.equal(probe.status, 0, probe.stderr);
        const expected = event === 'unrelated' ? [] : [chain, repair];
        assert.deepEqual(JSON.parse(probe.stdout), [expected, expected]);
      }
    }
    const job = { schema: 1, key: 'fleet', kind: 'pregate-light', by: 'test', params: { pr: '1', head },
      status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'test' };
    const result = runPregateLightJob(job, {
      stateRoot: repo, seatState: repo, ratchet: null, timeoutMs: 0, ensureCommit: () => ({ ok: true }),
      delta: () => event === 'delta' ? { parentHead: measuredMain, measuredMain, files: [worker],
        focused: [chain], parentLane: 'test', parentDigest: 'test' } : null,
      runRemote: (_, script) => {
        const run = spawnSync('bun', ['-e', script], { cwd: repo, encoding: 'utf8' });
        return { kind: 'done', rc: run.status ?? 1, stdout: run.stdout, stderr: run.stderr };
      },
    });
    if (!('receiptPath' in result && result.receiptPath)) throw new Error(JSON.stringify(result));
    const receipt = JSON.parse(readFileSync(result.receiptPath, 'utf8'));
    const { status, failure, grade, requiredScenes, focused, delta } = receipt;
    if (event === 'missing') {
      assert.equal(status, 'RED');
      assert.equal(failure, 'required-scenes');
      assert.match(receipt.failureTail, /Missing required scene/);
    } else {
      assert.equal(status, 'LIGHT_PASS_NOT_FULL_GATE', receipt.failureTail);
      const expected = event === 'unrelated' ? [] : [chain, repair];
      assert.deepEqual(focused, event === 'mixed' ? ['fleet/example', ...expected] : expected);
      assert.deepEqual(requiredScenes, expected);
      if (event === 'policy') assert.equal(grade, 'L0');
      if (event === 'delta') assert.equal(delta?.parentHead, measuredMain);
      if (expected.length) assert.deepEqual(readFileSync(join(repo, 'ran'), 'utf8').trim().split('\n').sort(), ['chain', 'repair']);
    }
    return { status, failure, grade, requiredScenes, focused };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}
