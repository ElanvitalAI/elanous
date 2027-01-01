import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRegistry } from '../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { runSubagentVerbMakeL2b } from '../ux-sim/sim-world/enterprise/subagent-verb-make-l2b.js';
import { exerciseRepair, checkRepair } from '../ux-sim/sim-world/supervisors/goal-case-repair-5ceef2c4-23897-2-proof.js';
import {
  collectCowVerificationTargets,
  commitCowPlumbing,
  diffCowTree,
  materializeCowTree,
} from './capsule-cow.js';
import { isolationTags, l2bPromotionReason, promoteIsolationStep, resolveCapsuleIsolation } from './capsule-isolation.js';
import { snapshotFs } from './capsule-snapshot-posix.js';
import { createWorkerFleet, type FleetDriver } from './fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { createSubagentCapsuleFleetDriver, liveSubagentCapsuleFleetDriver } from './fleet-subagent-capsule.js';
import {
  currentElanWorkdirFacts,
  loadElanWorkdirPolicy,
  resolveElanWorkdirContract,
} from './workdir-contract.js';

const inTemp = async (fn: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'l2b-make-'));
  try { await fn(root); } finally { snapshotFs.remove(root); }
};

test('promoteIsolationStep advances one step and l2bPromotionReason catches service starts', () => {
  expect(promoteIsolationStep('L0')).toBe('L1');
  expect(promoteIsolationStep('L1')).toBe('L2a');
  expect(promoteIsolationStep('L2a')).toBe('L2b');
  expect(promoteIsolationStep('L2b')).toBe('L3');
  expect(promoteIsolationStep('L3')).toBeNull();

  expect(l2bPromotionReason('Bash', { command: 'systemctl start nginx' })).toBe('service-start');
  expect(l2bPromotionReason('Bash', { command: 'service redis restart' })).toBe('service-start');
  expect(l2bPromotionReason('Bash', { command: 'launchctl bootstrap system /tmp/a.plist' })).toBe('service-start');
  expect(l2bPromotionReason('Bash', { command: 'docker compose up -d' })).toBe('service-start');
  expect(l2bPromotionReason('Bash', { command: 'bun test src/a.test.ts' })).toBeNull();
  expect(l2bPromotionReason('Write', { command: 'systemctl start nginx' })).toBeNull();
});

test('merged host-path isolation remains L3 while repository code can promote from L2b', () => {
  const read = () => undefined;
  const repoTags = isolationTags({ isolationTags: ['verb:verify'], files: ['src/example.ts'] }, read);
  expect(resolveCapsuleIsolation(repoTags, read)).toEqual({ level: 'L2b', tag: 'path:src' });
  expect(promoteIsolationStep('L2b')).toBe('L3');

  for (const file of ['/etc/hosts', 'C:\\Windows\\system.ini', '../outside']) {
    const tags = isolationTags({ isolationTags: ['verb:verify'], files: [file] }, read);
    expect(tags).toContain('risk:host-env');
    expect(resolveCapsuleIsolation(tags, read)).toEqual({ level: 'L3', tag: 'risk:host-env' });
  }
  expect(promoteIsolationStep('L3')).toBeNull();
});

test('merged isolation combines source and host paths without downgrading either tag order', () => {
  const read = () => undefined;
  for (const files of [['src/example.ts', '/etc/hosts'], ['/etc/hosts', 'src/example.ts']]) {
    const tags = isolationTags({ verb: 'make', files }, read);
    expect(tags).toContain('path:src');
    expect(tags).toContain('risk:host-env');
    const workspace = resolveCapsuleIsolation(tags, read);
    expect(workspace).toEqual({ level: 'L3', tag: 'risk:host-env' });
    expect(promoteIsolationStep(workspace.level)).toBeNull();
  }
});

test('merged isolation fails closed for missing and unknown tags before L2b promotion', () => {
  const read = () => undefined;
  for (const [tags, expectedTag] of [
    [[], 'missing-tags'],
    [['verb:verify', 'unknown:future'], 'unknown:unknown:future'],
    [['unknown:future', 'verb:verify'], 'unknown:unknown:future'],
    [['risk:host-env', 'unknown:future'], 'unknown:unknown:future'],
  ] as const) {
    const workspace = resolveCapsuleIsolation(tags, read);
    expect(workspace).toEqual({ level: 'L3', tag: expectedTag });
    expect(promoteIsolationStep(workspace.level)).toBeNull();
  }
});

test('CoW materialization, diffing, target discovery, and git plumbing commit preserve sealed snapshot', () => inTemp(async root => {
  const repo = join(root, 'repo');
  const snap = join(root, 'snap');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(snap, 'src'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'src/mod.ts'), 'export const v = 1;\n');
  writeFileSync(join(repo, 'src/mod.test.ts'), "import { test, expect } from 'bun:test'; import { v } from './mod'; test('v', () => expect(v).toBe(2));\n");
  writeFileSync(join(repo, 'old.txt'), 'remove me\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  writeFileSync(join(snap, 'src/mod.ts'), 'export const v = 1;\n');
  writeFileSync(join(snap, 'src/mod.test.ts'), "import { test, expect } from 'bun:test'; import { v } from './mod'; test('v', () => expect(v).toBe(2));\n");
  writeFileSync(join(snap, 'old.txt'), 'remove me\n');
  snapshotFs.seal(snap);

  const cow = await materializeCowTree(snap, join(root, 'cow'));
  try {
    writeFileSync(join(cow.dir, 'src/mod.ts'), 'export const v = 2;\n');
    writeFileSync(join(cow.dir, 'src/added.ts'), 'export const added = true;\n');
    snapshotFs.remove(join(cow.dir, 'old.txt'));

    const changes = diffCowTree(snap, cow.dir);
    expect(changes).toEqual({
      added: ['src/added.ts'],
      modified: ['src/mod.ts'],
      deleted: ['old.txt'],
    });
    const targets = collectCowVerificationTargets(cow.dir, changes);
    expect(targets.testFiles).toEqual(['src/mod.test.ts']);
    expect(targets.tsFiles).toEqual(['src/added.ts', 'src/mod.ts']);

    const committed = commitCowPlumbing({
      repo,
      baseSha,
      branch: 'capsule/test-plumbing',
      cowDir: cow.dir,
      changes,
      message: 'test plumbing commit',
    });
    expect(git(repo, ['show', `${committed.commit}:src/mod.ts`])).toBe('export const v = 2;\n');
    expect(git(repo, ['show', `${committed.commit}:src/added.ts`])).toBe('export const added = true;\n');
    expect(() => git(repo, ['show', `${committed.commit}:old.txt`])).toThrow();
    expect(readFileSync(join(repo, 'src/mod.ts'), 'utf8')).toBe('export const v = 1;\n');
  } finally {
    await cow.cleanup();
    expect(existsSync(cow.dir)).toBe(false);
  }
}));

test('failing changed test blocks L2b commit', () => inTemp(async root => {
  const previous = getTestStateRoot();
  const state = join(root, 'state');
  setTestStateRoot(state);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', skipLibCheck: true } }));
  writeFileSync(join(repo, 'src/calc.ts'), 'export function mul(a: number, b: number): number { return a + b; }\n');
  writeFileSync(join(repo, 'src/calc.test.ts'), "import { expect, test } from 'bun:test'; import { mul } from './calc'; test('mul', () => expect(mul(3, 4)).toBe(12));\n");
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);

  let step = 0;
  const provider: LLMProvider = {
    name: 'fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *chat() {},
    async *streamChat() {
      if (step++ === 0) {
        yield { type: 'tool_call', id: 'c1', name: 'Write', args: {} } as LLMStreamEvent;
      } else {
        yield { type: 'text', delta: 'Edited.' } as LLMStreamEvent;
      }
    },
  };
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      body => ({
        definition: { name: 'l2b-fail-test', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true },
        provider,
        tools: [{ name: 'Write', description: 'Write', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          writeFileSync(join(body.cwd, 'src/calc.ts'), 'export function mul(a: number, b: number): number { return a - b; }\n');
          return 'written';
        },
      }),
      { git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      { read: () => undefined },
    );
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-fail', repo }),
      universe: 'sim',
      stateRoot: state,
      configDir: join(root, 'config'),
      prodRoot: join(root, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({
      goals: [{ id: 'fail-test', goal: 'Fix mul', base: 'main', isolationTags: ['verb:make', 'path:src'], files: ['src/calc.ts'], branch: 'capsule/should-not-commit' }],
      kind: 'subagent',
      params: { repo, workdir },
      owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 },
      sleep: () => Bun.sleep(10),
    });
    expect(result.envelopes[0]!.state).toBe('failed');
    expect(result.envelopes[0]!.summary).toContain('L2b tests failed');
    expect(() => git(repo, ['rev-parse', '--verify', 'refs/heads/capsule/should-not-commit'])).toThrow();
  } finally {
    store.close();
    setTestStateRoot(previous ?? null);
  }
}));

test('liveSubagentCapsuleFleetDriver constructs and SUBAGENT-VERB-MAKE-L2B passes both SimKit engines', async () => {
  const live = await liveSubagentCapsuleFleetDriver();
  expect(live.id).toBe('subagent');
  await inTemp(async root => {
    const direct = await runSubagentVerbMakeL2b(join(root, 'direct'));
    expect(direct.ok).toBe(true);
    const sim = await runSimWorlds({
      worldId: 'enterprise',
      seed: 1,
      engine: 'both',
      only: 'ENTERPRISE-SUBAGENT-VERB-MAKE-L2B',
      stateRoot: join(root, 'sim'),
      runId: 'l2b-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(sim.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  });
}, 60_000);

test('Finding 1: diffCowTree detects same-length edit with preserved mtime in L2b commit path', () => inTemp(async root => {
  const previous = getTestStateRoot();
  const state = join(root, 'state');
  setTestStateRoot(state);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', skipLibCheck: true } }));
  writeFileSync(join(repo, 'src/calc.ts'), 'export function add(a: number, b: number): number { return a - b; }\n');
  writeFileSync(join(repo, 'src/bun-test.d.ts'), "declare module 'bun:test' { export function test(name: string, fn: () => unknown): void; export function expect(value: unknown): { toBe(expected: unknown): void }; }\n");
  writeFileSync(join(repo, 'src/calc.test.ts'), "/// <reference path=\"./bun-test.d.ts\" />\nimport { expect, test } from 'bun:test'; import { add } from './calc'; test('add', () => expect(add(2, 3)).toBe(5));\n");
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);

  let step = 0;
  const provider: LLMProvider = {
    name: 'fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *chat() {},
    async *streamChat() {
      if (step++ === 0) yield { type: 'tool_call', id: 'c1', name: 'Write', args: {} } as LLMStreamEvent;
      else yield { type: 'text', delta: 'Edited.' } as LLMStreamEvent;
    },
  };
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      body => ({
        definition: { name: 'l2b-same-mtime', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true },
        provider,
        tools: [{ name: 'Write', description: 'Write', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          const target = join(body.cwd, 'src/calc.ts');
          const before = lstatSync(target);
          writeFileSync(target, 'export function add(a: number, b: number): number { return a + b; }\n');
          utimesSync(target, before.atime, before.mtime);
          return 'written';
        },
      }),
      { git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      { read: () => undefined },
    );
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-mtime', repo }),
      universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({
      goals: [{ id: 'same-mtime', goal: 'Fix add', base: 'main', isolationTags: ['verb:make', 'path:src'], files: ['src/calc.ts'], branch: 'capsule/same-mtime' }],
      kind: 'subagent',
      params: { repo, workdir },
      owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 },
      sleep: () => Bun.sleep(10),
    });
    expect(result.envelopes[0]!.state).toBe('done');
    expect(result.envelopes[0]!.summary).toContain('committed');
    expect(git(repo, ['show', 'refs/heads/capsule/same-mtime:src/calc.ts'])).toContain('a + b');
  } finally {
    store.close();
    setTestStateRoot(previous ?? null);
  }
}));

test('Finding 2: commitCowPlumbing enforces CAS and parent selection on existing/competing branches', () => inTemp(async root => {
  const repo = join(root, 'repo');
  const snap = join(root, 'snap');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(snap, 'src'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'src/mod.ts'), 'export const v = 1;\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  // Create an existing branch with prior work C1 != baseSha
  git(repo, ['checkout', '-qb', 'capsule/existing']);
  writeFileSync(join(repo, 'src/prior.ts'), 'export const prior = true;\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'prior work']);
  const priorSha = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['checkout', '-q', 'main']);

  writeFileSync(join(snap, 'src/mod.ts'), 'export const v = 1;\n');
  snapshotFs.seal(snap);
  const cow = await materializeCowTree(snap, join(root, 'cow'));
  try {
    writeFileSync(join(cow.dir, 'src/mod.ts'), 'export const v = 2;\n');
    const changes = diffCowTree(snap, cow.dir);

    // 1) Without expectedBranchSha, existing branch with different commit must be rejected, preserving priorSha
    expect(() => commitCowPlumbing({
      repo, baseSha, branch: 'capsule/existing', cowDir: cow.dir, changes, message: 'should reject',
    })).toThrow();
    expect(git(repo, ['rev-parse', 'refs/heads/capsule/existing']).trim()).toBe(priorSha);

    // 2) With stale expectedBranchSha (competing update), CAS must fail and preserve priorSha
    expect(() => commitCowPlumbing({
      repo, baseSha, branch: 'capsule/existing', cowDir: cow.dir, changes, message: 'stale cas', expectedBranchSha: baseSha,
    })).toThrow();
    expect(git(repo, ['rev-parse', 'refs/heads/capsule/existing']).trim()).toBe(priorSha);

    // 3) With matching expectedBranchSha = priorSha, parent is priorSha (not baseSha) and branch advances
    const advanced = commitCowPlumbing({
      repo, baseSha, branch: 'capsule/existing', cowDir: cow.dir, changes, message: 'advance', expectedBranchSha: priorSha,
    });
    expect(git(repo, ['rev-parse', `${advanced.commit}^1`]).trim()).toBe(priorSha);
    expect(git(repo, ['show', `${advanced.commit}:src/prior.ts`])).toBe('export const prior = true;\n');
    expect(git(repo, ['show', `${advanced.commit}:src/mod.ts`])).toBe('export const v = 2;\n');
    expect(git(repo, ['rev-parse', 'refs/heads/capsule/existing']).trim()).toBe(advanced.commit);
  } finally {
    await cow.cleanup();
  }
}));

test('Finding 3: runChangedTypecheck fails and blocks commit when changed export breaks untouched dependent file', () => inTemp(async root => {
  const previous = getTestStateRoot();
  const state = join(root, 'state');
  setTestStateRoot(state);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', skipLibCheck: true } }));
  writeFileSync(join(repo, 'src/api.ts'), 'export function greet(name: string): string { return name; }\n');
  writeFileSync(join(repo, 'src/consumer.ts'), "import { greet } from './api';\nexport const msg = greet('world');\n");
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);

  let step = 0;
  const provider: LLMProvider = {
    name: 'fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *chat() {},
    async *streamChat() {
      if (step++ === 0) yield { type: 'tool_call', id: 'c1', name: 'Write', args: {} } as LLMStreamEvent;
      else yield { type: 'text', delta: 'Edited.' } as LLMStreamEvent;
    },
  };
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      body => ({
        definition: { name: 'l2b-dep-typeerr', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true },
        provider,
        tools: [{ name: 'Write', description: 'Write', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          writeFileSync(join(body.cwd, 'src/api.ts'), 'export function greet(id: number): string { return String(id); }\n');
          return 'written';
        },
      }),
      { git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      { read: () => undefined },
    );
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-dep-err', repo }),
      universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({
      goals: [{ id: 'dep-err', goal: 'Change greet param', base: 'main', isolationTags: ['verb:make', 'path:src'], files: ['src/api.ts'], branch: 'capsule/dep-err-blocked' }],
      kind: 'subagent',
      params: { repo, workdir },
      owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 },
      sleep: () => Bun.sleep(10),
    });
    expect(result.envelopes[0]!.state).toBe('failed');
    expect(result.envelopes[0]!.summary).toContain('L2b typecheck failed');
    expect(result.envelopes[0]!.summary).toContain('consumer.ts');
    expect(() => git(repo, ['rev-parse', '--verify', 'refs/heads/capsule/dep-err-blocked'])).toThrow();
  } finally {
    store.close();
    setTestStateRoot(previous ?? null);
  }
}));

test('Finding 4: runCapsule merges prevLeft from L2b promotion with L3 left and worktreesLeft', () => inTemp(async root => {
  const store = new WorkerRegistryStore(':memory:');
  const fakeSubagent: FleetDriver = {
    id: 'subagent',
    async spawn() { return { ref: 'l2b-1', registryId: 'sub:l2b-1', adopt: false }; },
    async collect() {
      return {
        result: { ok: false, summary: 'promotion-needed L2b->L3', promotion: { from: 'L2b', to: 'L3', reason: 'service-start', attemptBurned: false } },
      };
    },
    async cleanup() {
      return { salvaged: [], removed: [], left: [{ path: '/tmp/cow-leftover', reason: 'ebusy' }] };
    },
    async stop() { return 'stopped'; },
  };
  const fakeL3: FleetDriver = {
    id: 'child-harness',
    async spawn() { return { ref: 'l3-1', registryId: 'capsule:l3-1', adopt: false }; },
    async collect() {
      return {
        result: { ok: true, summary: 'L3 done' },
      };
    },
    async cleanup() {
      return { salvaged: [], removed: [], left: [{ path: '/tmp/wt-leftover', reason: 'locked' }] };
    },
    async stop() { return 'stopped'; },
  };
  try {
    const result = await runFleetBatch({
      goals: [{ id: 'promo-left', goal: 'Promote with cleanup residue', isolationTags: ['verb:make', 'path:src'], files: ['src/a.ts'] }],
      kind: 'subagent',
      params: { repo: root },
      owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [fakeSubagent, fakeL3] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 },
      sleep: () => Bun.sleep(10),
    });
    expect(result.envelopes[0]!.state).toBe('done');
    expect(result.envelopes[0]!.left).toEqual(['/tmp/cow-leftover (ebusy)', '/tmp/wt-leftover (locked)']);
    expect(result.worktreesLeft).toBe(2);
  } finally {
    store.close();
  }
}));

test('Finding 5: walkTree tracks edits and deletions of Git-tracked files in artifacts/ and .elanous/', () => inTemp(async root => {
  const repo = join(root, 'repo');
  const snap = join(root, 'snap');
  mkdirSync(join(repo, 'src/artifacts'), { recursive: true });
  mkdirSync(join(repo, 'docs/.elanous'), { recursive: true });
  mkdirSync(join(snap, 'src/artifacts'), { recursive: true });
  mkdirSync(join(snap, 'docs/.elanous'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'src/artifacts/report.ts'), 'export const r = 1;\n');
  writeFileSync(join(repo, 'docs/.elanous/cfg.json'), '{"v":1}\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  writeFileSync(join(snap, 'src/artifacts/report.ts'), 'export const r = 1;\n');
  writeFileSync(join(snap, 'docs/.elanous/cfg.json'), '{"v":1}\n');
  snapshotFs.seal(snap);

  const cow = await materializeCowTree(snap, join(root, 'cow'));
  try {
    writeFileSync(join(cow.dir, 'src/artifacts/report.ts'), 'export const r = 2;\n');
    snapshotFs.remove(join(cow.dir, 'docs/.elanous/cfg.json'));
    // Unrelated top-level internal scratch should still be ignored when not in lower snapshot
    mkdirSync(join(cow.dir, '.elanous'), { recursive: true });
    writeFileSync(join(cow.dir, '.elanous/scratch.log'), 'internal\n');

    const changes = diffCowTree(snap, cow.dir);
    expect(changes).toEqual({
      added: [],
      modified: ['src/artifacts/report.ts'],
      deleted: ['docs/.elanous/cfg.json'],
    });
    const committed = commitCowPlumbing({
      repo, baseSha, branch: 'capsule/tracked-artifacts', cowDir: cow.dir, changes, message: 'update tracked artifacts',
    });
    expect(git(repo, ['show', `${committed.commit}:src/artifacts/report.ts`])).toBe('export const r = 2;\n');
    expect(() => git(repo, ['show', `${committed.commit}:docs/.elanous/cfg.json`])).toThrow();
  } finally {
    await cow.cleanup();
  }
}));

test('Finding 6: L2b fleet entry rejects blocked agent response and does not commit', () => inTemp(async root => {
  const previous = getTestStateRoot();
  const state = join(root, 'state');
  setTestStateRoot(state);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(join(repo, 'src/calc.ts'), 'export const v = 1;\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);

  let step = 0;
  const provider: LLMProvider = {
    name: 'fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *chat() {},
    async *streamChat() {
      if (step++ === 0) yield { type: 'tool_call', id: 'c1', name: 'Write', args: {} } as LLMStreamEvent;
      else yield { type: 'text', delta: 'CHILD_HARNESS_END blocked missing credentials' } as LLMStreamEvent;
    },
  };
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      body => ({
        definition: { name: 'l2b-blocked', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true },
        provider,
        tools: [{ name: 'Write', description: 'Write', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          writeFileSync(join(body.cwd, 'src/calc.ts'), 'export const v = 2;\n');
          return 'written';
        },
      }),
      { git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      { read: () => undefined },
    );
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-blocked', repo }),
      universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({
      goals: [{ id: 'blocked-l2b', goal: 'Edit calc', base: 'main', isolationTags: ['verb:make', 'path:src'], files: ['src/calc.ts'], branch: 'capsule/blocked-should-not-commit' }],
      kind: 'subagent',
      params: { repo, workdir },
      owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 },
      sleep: () => Bun.sleep(10),
    });
    expect(result.envelopes[0]!.state).toBe('failed');
    expect(() => git(repo, ['rev-parse', '--verify', 'refs/heads/capsule/blocked-should-not-commit'])).toThrow();
  } finally {
    store.close();
    setTestStateRoot(previous ?? null);
  }
}));

test('a copied-folder body that hands over to HQ says its start and its own words, and no security file leaves it', () => inTemp(async root => {
  const previous = getTestStateRoot();
  setTestStateRoot(join(root, 'state'));
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const policy = { env: 'SIM_SHIP', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' };
  let tags = ['verb:make', 'path:src'], sawGit = false;
  const run = async (name: string, ...files: string[]) => {
    const repo = join(root, name);
    for (const dir of ['src/auth', 'docs']) mkdirSync(join(repo, dir), { recursive: true });
    for (const f of ['src/part.py', 'src/auth/session.py']) writeFileSync(join(repo, f), 'one\n');
    writeFileSync(join(repo, '.gitignore'), 'log/\n');
    git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']); git(repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
    let step = files.length ? 0 : 1;
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake-model', available: () => true,
      async *chat() {},
      async *streamChat() {
        if (step++ === 0) yield { type: 'tool_call', id: 'c1', name: 'Write', args: {} } as LLMStreamEvent;
        else yield { type: 'text', delta: 'REST: the second half is still open' } as LLMStreamEvent;
      },
    };
    const store = new WorkerRegistryStore(':memory:');
    try {
      const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => ({
        definition: { name, tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true }, provider,
        tools: [{ name: 'Write', description: 'Write', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => { try { git(body.cwd, ['rev-parse', 'HEAD']); sawGit = true; } catch { sawGit = false; } mkdirSync(join(body.cwd, 'log'), { recursive: true }); for (const file of files) writeFileSync(join(body.cwd, file), 'two\n'); return 'written'; },
      }), { git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: policy, spotCheckpointPolicy: null, salvagePushPolicy: null, env: { ...process.env, SIM_SHIP: '1' } }, { read: () => undefined });
      const workdir = resolveElanWorkdirContract({
        ...currentElanWorkdirFacts({ run: name, repo }), universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim',
      }, loadElanWorkdirPolicy());
      const r = await runFleetBatch({
        goals: [{ id: name, goal: 'Edit one file', base: 'main', isolationTags: tags, files: ['src/part.py'] }], kind: 'subagent', params: { repo, workdir }, owner: 'sim',
        fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
        policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 }, sleep: () => Bun.sleep(10),
      });
      return { base: git(repo, ['rev-parse', 'main']).trim(), state: r.envelopes[0]!.state, summary: r.envelopes[0]!.summary };
    } finally { store.close(); }
  };
  try {
    const plain = await run('plain', 'src/part.py');
    expect([plain.state, plain.summary]).toEqual(['done', expect.stringMatching(new RegExp(`^started-from=${plain.base}\n[^]*REST: the second half is still open[^]*\nCAPSULE_SHIP plain branch=capsule/\\S+ head=[a-f0-9]{40}$`))]);
    const same = await run('same');
    expect([same.state, same.summary]).toEqual(['done', expect.stringMatching(new RegExp(`REST: the second half is still open[^]*\nCAPSULE_NO_CHANGE same base=${same.base}$`))]);
    // ONLY-THE-WORK-IS-COMMITTED: its own logs and a key file are no change.
    const noise = await run('noise', 'log/latest', 'docs/desktop-secret-7.json');
    expect([noise.state, noise.summary]).toEqual(['done', expect.stringMatching(new RegExp(`\nCAPSULE_NO_CHANGE noise base=${noise.base}$`))]);
    const guarded = await run('guarded', 'src/auth/session.py');
    expect([guarded.state, guarded.summary]).toEqual(['failed', expect.stringContaining('security files changed: auth:src/auth/session.py')]);
    expect(guarded.summary).not.toContain('CAPSULE_SHIP');
    expect(sawGit).toBe(false);
    // A goal of the code kind is told to take main in and to commit: it stands in a checkout with git, and its logs stay there.
    tags = ['verb:make', 'kind:code'];
    const code = await run('code', 'src/part.py', 'log/latest');
    expect(sawGit).toBe(true);
    expect(code.summary).not.toContain('L2b CoW');
  } finally { setTestStateRoot(previous ?? null); }
}));

test('L2b repair receipt pins the actual start for HQ ticket verification', () => inTemp(async root => {
  checkRepair(await exerciseRepair(root));
}));
