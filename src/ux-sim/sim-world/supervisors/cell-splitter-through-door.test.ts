import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCellDoorPolicy, planCellNew, planSplitProofs, scaffoldSplitProofs, sceneRegistry, splitProofRefusal } from '../../../kit/cell-door/index.js';
import { writeSimKitScene } from '../../simkit/scaffold.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { simCli } from '../../in-process-cli.js';
import { splitFixture } from '../ops/fleet-decompose-launch-via-conductor.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';

test('the opt-in split fixture stops waiting when a child enters autopsy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-autopsy-'));
  try {
    const sub = { id: 'SPLIT-AUTOPSY', title: 'Child', doneWhen: 'Child works', files: ['src/child.ts'], dependsOn: [], sim: 'eln sim new supervisors/SPLIT-AUTOPSY' };
    const parent = { id: 'SPLIT-PARENT', goal: 'Parent works' };
    const plan = { subcells: [sub] };
    const { worker, d, trace } = await splitFixture(root, async () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: sub.id, state: 'failed', summary: 'unrecognized failure' }] }), true);
    expect((await worker.register(sub, parent, plan)).ok).toBe(true);
    const result = await worker.runSubCell(sub, 1, parent, plan);
    expect(result.ok).toBe(false);
    expect(result.pr).toBeNull();
    expect(result.summary).toContain('Conductor wait stopped');
    expect(readLedger(d).goals[sub.id]?.status).toBe('autopsy');
    expect(trace.filter(row => row.startsWith('sim-host:SPLIT-AUTOPSY:'))).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('the isolated tree CLI runs the split proof scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-cli-'));
  try {
    const result = await simCli(['sim', 'run', 'supervisors/CELL-SPLITTER-THROUGH-DOOR', '--cell', 'CELL-SPLITTER-THROUGH-DOOR', '--seeds', '1..3'], {
      mode: 'spawn', allowPaths: [['sim', 'run']], stateRoot: root, configRoot: join(root, 'config'), env: { HOME: root }, timeoutMs: loadSimKitPolicy().run.wallBudgetMs,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('GREEN');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, loadSimKitPolicy().run.wallBudgetMs);

test('ordinary cell creation preserves its output and no-scaffold side effects', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-e1-'));
  try {
    const out = join(root, 'normal.yaml');
    const result = await simCli(['work', 'cell', 'new', 'NORMAL', '--claim', 'ordinary', '--edge', 'boundary', '--proof', 'test:proof.test.ts', '--repo', root, '--out', out, '--no-scaffold', '--json'], {
      mode: 'spawn', allowPaths: [['work', 'cell', 'new']], stateRoot: root, configRoot: join(root, 'config'), env: { HOME: root }, timeoutMs: loadSimKitPolicy().run.wallBudgetMs,
    });
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.id).toBe('NORMAL');
    expect(output.contract).toBe(out);
    expect(output.newScenes).toEqual(['supervisors/NORMAL']);
    expect(output.prMustInclude).toEqual(['proof.test.ts']);
    expect(existsSync(out)).toBe(true);
    expect(parse(readFileSync(out, 'utf8')).core[0].proof).toEqual({ kind: 'test', ref: 'proof.test.ts', status: 'new', command: 'bun test proof.test.ts' });
    expect(existsSync(join(root, 'src/ux-sim/worlds/packs/supervisors/normal.yaml'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, loadSimKitPolicy().run.wallBudgetMs);

test('the isolated tree cell door scaffolds a split child contract and its PR files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-cell-cli-'));
  try {
    const out = join(root, 'child.yaml');
    const result = await simCli(['work', 'cell', 'new', 'SPLIT-1', '--claim', 'child behavior', '--edge', 'boundary', '--repo', root, '--out', out, '--json'], {
      mode: 'spawn', allowPaths: [['work', 'cell', 'new']], stateRoot: root, configRoot: join(root, 'config'), env: { HOME: root }, timeoutMs: loadSimKitPolicy().run.wallBudgetMs,
    });
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout);
    const files = ['src/ux-sim/sim-world/supervisors/split-1.ts', 'src/ux-sim/worlds/expect/supervisors/split-1.json', 'src/ux-sim/worlds/packs/supervisors/split-1.yaml'];
    expect(output.newScenes).toEqual(['supervisors/SPLIT-1']);
    expect(files.every(file => output.prMustInclude.includes(file) && existsSync(join(root, file)))).toBe(true);
    const contract = parse(readFileSync(out, 'utf8'));
    expect(contract.core[0].proof).toEqual({ kind: 'sim', ref: 'supervisors/SPLIT-1', status: 'new' });
    expect(splitProofRefusal(contract, root, output.prMustInclude, loadCellDoorPolicy())).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, loadSimKitPolicy().run.wallBudgetMs);

test('the real child driver writes planned shards before starting the child', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-capsule-'));
  const policy = loadWorkerFleetPolicy();
  const door = loadCellDoorPolicy();
  const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'] }, door, new Map()).contract;
  const files = planSplitProofs(contract, repo, door).files;
  let observed: boolean[] = [];
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => {
        if (args[0] === 'rev-parse') return args[1] === '--git-common-dir' ? `${repo}/.git\n` : 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n';
        if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
        return '';
      },
      start: (_argv, cwd) => {
        observed = files.map(file => existsSync(join(cwd, file)));
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const capsule = await driver.spawn({ goal: 'split child', owner: 'test', params: { repo, splitChild: { contract, files } } }, policy.drivers['child-harness']!, () => {}, policy);
    expect(observed).toEqual([true, true, true]);
    await driver.cleanup!(capsule.ref, policy.drivers['child-harness']!);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('the child driver refuses a bare proof before starting the child', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-refusal-'));
  const policy = loadWorkerFleetPolicy();
  const door = loadCellDoorPolicy();
  const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'] }, door, new Map()).contract;
  let started = false;
  let removed = false;
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => {
        if (args[0] === 'rev-parse') return args[1] === '--git-common-dir' ? `${repo}/.git\n` : 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n';
        if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
        if (args[0] === 'worktree' && args[1] === 'remove') removed = true;
        return '';
      },
      start: () => { started = true; throw new Error('child must not start'); },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    await expect(driver.spawn({ goal: 'split child', owner: 'test', params: { repo, splitChild: { contract, files: [] } } }, policy.drivers['child-harness']!, () => {}, policy)).rejects.toThrow('split proof scaffold is absent from the implementing PR file list');
    expect(started).toBe(false);
    expect(removed).toBe(true);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('an existing focused test can also prove the synthetic universe event', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-test-proof-'));
  try {
    const policy = loadCellDoorPolicy();
    writeFileSync(join(repo, 'proof.test.ts'), '');
    const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'], proofs: ['test:proof.test.ts'] }, policy, new Map()).contract;
    contract.core[0]!.proof = { kind: 'test', ref: 'proof.test.ts', status: 'exists' };
    contract.edges[0]!.proof = { kind: 'test', ref: 'proof.test.ts', status: 'exists' };
    contract.universe![0]!.proof = { kind: 'synthetic', ref: 'bun test proof.test.ts', status: 'exists' };
    expect(planSplitProofs(contract, repo, policy)).toEqual({ scenes: [], files: [] });
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('split proofs reject synthetic commands and directories presented as tests', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-invalid-'));
  try {
    const policy = loadCellDoorPolicy();
    const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'] }, policy, new Map()).contract;
    contract.core[0]!.proof = { kind: 'synthetic', ref: 'echo success', status: 'exists' };
    expect(() => planSplitProofs(contract, repo, policy)).toThrow('existing scene or test');
    contract.core[0]!.proof = { kind: 'test', ref: 'proof.test.ts', status: 'exists' };
    mkdirSync(join(repo, 'proof.test.ts'));
    expect(() => planSplitProofs(contract, repo, policy)).toThrow('test proof not found');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('a source file cannot stand in for an existing test proof', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-source-proof-'));
  try {
    const policy = loadCellDoorPolicy();
    writeFileSync(join(repo, 'source.ts'), 'export const value = true;');
    const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'], proofs: ['test:source.ts'] }, policy, new Map()).contract;
    expect(() => planSplitProofs(contract, repo, policy)).toThrow('test proof not found');
    expect(splitProofRefusal(contract, repo, [], policy)).toContain('test proof not found');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('a planned child scene is materialized only when its shards are in the PR list', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-scaffold-'));
  try {
    const policy = loadCellDoorPolicy();
    const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'] }, policy, new Map()).contract;
    const plan = planSplitProofs(contract, repo, policy);
    expect(plan.scenes).toEqual(['supervisors/SPLIT-1']);
    expect(plan.files.sort()).toEqual(['src/ux-sim/sim-world/supervisors/split-1.ts', 'src/ux-sim/worlds/expect/supervisors/split-1.json', 'src/ux-sim/worlds/packs/supervisors/split-1.yaml']);
    expect(() => scaffoldSplitProofs(contract, repo, policy, [])).toThrow('absent from the implementing PR file list');
    expect(scaffoldSplitProofs(contract, repo, policy, plan.files).sort()).toEqual(plan.files);
    expect(splitProofRefusal(contract, repo, plan.files, policy)).toBeNull();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('an existing registered scene remains usable without new PR files', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-existing-'));
  try {
    const policy = loadCellDoorPolicy();
    writeSimKitScene('supervisors/EXISTING', { repoRoot: repo, packRoot: join(repo, policy.sceneRegistry) });
    const registry = sceneRegistry(repo, policy);
    const plan = planCellNew({ id: 'SPLIT-3', claims: ['existing proof'], edges: ['boundary'], proofs: ['scene:supervisors/EXISTING'] }, policy, registry);
    expect(plan.contract.core[0]?.proof).toEqual({ kind: 'sim', ref: 'supervisors/EXISTING', status: 'exists' });
    expect(splitProofRefusal(plan.contract, repo, [], policy)).toBeNull();
    rmSync(join(repo, 'src/ux-sim/sim-world/supervisors/existing.ts'));
    expect(() => planSplitProofs(plan.contract, repo, policy)).toThrow('scene module not found');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('a previously scaffolded planned scene stays in the implementing PR list', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-planned-'));
  try {
    const policy = loadCellDoorPolicy();
    const contract = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'] }, policy, new Map()).contract;
    const made = writeSimKitScene('supervisors/SPLIT-1', { repoRoot: repo, packRoot: join(repo, policy.sceneRegistry) });
    const files = made.files.map(file => file.slice(repo.length + 1));
    expect(planSplitProofs(contract, repo, policy).files.sort()).toEqual(files.sort());
    expect(() => scaffoldSplitProofs(contract, repo, policy, [])).toThrow('split proof scaffold is absent');
    expect(splitProofRefusal(contract, repo, files, policy)).toBeNull();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('split proof must exist or have registered shards in the child PR list', () => {
  const repo = mkdtempSync(join(tmpdir(), 'split-door-'));
  try {
    const policy = loadCellDoorPolicy();
    const plan = planCellNew({ id: 'SPLIT-1', claims: ['child'], edges: ['boundary'] }, policy, new Map());
    expect(splitProofRefusal(plan.contract, repo, [], policy)).toContain('scene proof not registered');
    const made = writeSimKitScene('supervisors/SPLIT-1', { repoRoot: repo, packRoot: join(repo, policy.sceneRegistry) });
    const files = made.files.map(file => file.slice(repo.length + 1));
    expect(splitProofRefusal(plan.contract, repo, [], policy)).toContain('include them');
    expect(splitProofRefusal(plan.contract, repo, files, policy)).toBeNull();
    const testPlan = planCellNew({ id: 'SPLIT-2', claims: ['child'], edges: ['boundary'], proofs: ['test:proof.test.ts'] }, policy, new Map());
    expect(splitProofRefusal(testPlan.contract, repo, [], policy)).toContain('test proof not found');
    writeFileSync(join(repo, 'proof.test.ts'), '');
    expect(splitProofRefusal(testPlan.contract, repo, [], policy)).toContain('scene proof not registered');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
