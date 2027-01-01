// SUBAGENT-VERB-MAKE-L2B — L2b subagent make in CoW tree: changed tests + changed-file typecheck + git plumbing commit,
// plus E1 (test peak over policy -> waits for test slot) and E2 (service start -> one-step promotion to L3, attempt not burned).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createTestSlotGate } from '../../../worker/capsule-cow.js';
import { snapshotFs } from '../../../worker/capsule-snapshot-posix.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import {
  currentElanWorkdirFacts,
  loadElanWorkdirPolicy,
  resolveElanWorkdirContract,
} from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function initSyntheticRepo(repo: string, remote: string, files: Record<string, string>) {
  mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repo, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-qu', 'origin', 'main']);
  return git;
}

function makeEditProvider(toolName: string, toolArgs: Record<string, unknown>, finalText: string): LLMProvider {
  let step = 0;
  return {
    name: 'fake',
    defaultModel: 'fake-model',
    available: () => true,
    async *chat() {},
    async *streamChat() {
      if (step++ === 0) {
        yield { type: 'tool_call', id: 'call-1', name: toolName, args: toolArgs } as LLMStreamEvent;
      } else {
        yield { type: 'text', delta: finalText } as LLMStreamEvent;
      }
    },
  };
}

export async function runSubagentVerbMakeL2b(universeRoot: string): Promise<{
  ok: boolean;
  reason?: string;
  c1: Record<string, unknown>;
  c1TypeError: Record<string, unknown>;
  e1: Record<string, unknown>;
  e2: Record<string, unknown>;
  overlayMacCheck: Record<string, unknown>;
}> {
  const previousStateRoot = getTestStateRoot();
  const basePolicy = loadFleetBatchPolicy();
  const savedToolCall = process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
  // The fenced SimKit brain follows the same external tool actions as the local fixture providers.
  process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify([
    { when: 'Fix add in src/calc.ts', name: 'Write', args: { path: 'src/calc.ts', content: 'export function add(a: number, b: number): number {\n  return a + b;\n}\n' } },
    { when: 'Introduce type error', name: 'Write', args: { path: 'src/calc.ts', content: 'export function add(a: number, b: number): number { return "wrong"; }\n' } },
    { when: 'Update src/a.ts', name: 'Write', args: { path: 'src/a.ts', content: 'export const a = 1;\n' } },
    { when: 'Update src/b.ts', name: 'Write', args: { path: 'src/b.ts', content: 'export const b = 2;\n' } },
    { when: 'Start service and verify', name: 'Bash', args: { command: 'systemctl start redis' } },
  ]);

  try {
    // ── C1 + U1: L2b make in CoW tree -> changed bun test + changed-file tsc -> plumbing commit (no worktree) ──
    const c1Root = join(universeRoot, 'c1');
    const c1State = join(c1Root, 'state');
    setTestStateRoot(c1State);
    const c1Repo = join(c1Root, 'repo');
    const c1Remote = join(c1Root, 'remote.git');
    const git = initSyntheticRepo(c1Repo, c1Remote, {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          skipLibCheck: true,
        },
        include: ['src/**/*.ts'],
      }, null, 2),
      'src/calc.ts': 'export function add(a: number, b: number): number {\n  return a - b;\n}\n',
      'src/calc.test.ts': "/// <reference path=\"./bun-test.d.ts\" />\nimport { expect, test } from 'bun:test';\nimport { add } from './calc';\ntest('add', () => expect(add(2, 3)).toBe(5));\n",
      'src/bun-test.d.ts': "declare module 'bun:test' {\n  export function test(name: string, fn: () => unknown): void;\n  export function expect(value: unknown): { toBe(expected: unknown): void };\n}\n",
      'src/unchanged.ts': 'export const untouched = 42;\n',
      'src/artifacts/report.ts': 'export const reportVersion = 1;\n',
    });

    const worktreeAdds: string[] = [];
    const trackedGit: ChildHarnessHost['git'] = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') worktreeAdds.push(args.join(' '));
      return git(cwd, args);
    };
    const host: ChildHarnessHost = {
      git: trackedGit,
      start() { throw new Error('C1 L2b subagent must not spawn child-harness'); },
      rssBytes: () => null,
      openDraftPr: (_cwd, pr) => `https://example.invalid/repo/pull/${pr.head.replace(/\W+/g, '-')}`,
      prExists: () => true,
    };

    const c1Records: Array<{ level: string; root: string | null; backend?: string }> = [];
    const c1Cwds: string[] = [];
    const c1Artifacts: string[] = [];
    const c1Store = new WorkerRegistryStore(':memory:');
    const c1Registry = new AgentRegistry();
    const c1Driver = createSubagentCapsuleFleetDriver(
      c1Registry,
      body => {
        c1Cwds.push(body.cwd);
        c1Artifacts.push(body.workdir.body!.artifactsDir);
        return {
          definition: { name: 'l2b-make', tools: ['Write'], systemPrompt: 'Fix src/calc.ts.', omitInheritedContext: true },
          provider: makeEditProvider('Write', { path: 'src/calc.ts', content: 'export function add(a: number, b: number): number {\n  return a + b;\n}\n' }, 'Fixed add.'),
          tools: [{ name: 'Write', description: 'Write file', parameters: { type: 'object', properties: {} } }],
          dispatchTool: async (_name, args) => {
            writeFileSync(join(body.cwd, String(args.path)), String(args.content));
            writeFileSync(join(body.cwd, 'src/artifacts/report.ts'), 'export const reportVersion = 2;\n');
            return 'written';
          },
        };
      },
      host,
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null },
      { read: () => undefined, record: row => { c1Records.push(row); } },
    );
    const c1Workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-c1', repo: c1Repo }),
      universe: 'sim',
      stateRoot: c1State,
      configDir: join(c1Root, 'config'),
      prodRoot: join(c1Root, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());

    let c1Result;
    try {
      c1Result = await runFleetBatch({
        goals: [{ id: 'c1-make', goal: 'Fix add in src/calc.ts', isolationTags: ['verb:make', 'path:src'], files: ['src/calc.ts'], branch: 'capsule/c1-fix' }],
        kind: 'subagent',
        params: { repo: c1Repo, workdir: c1Workdir },
        owner: 'sim',
        fleet: createWorkerFleet({ store: c1Store, drivers: [c1Driver] }),
        host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
        policy: { ...basePolicy, refuseLocalOnHq: false, pollMs: 10 },
        sleep: () => Bun.sleep(10),
      });
    } finally {
      c1Store.close();
    }

    const c1Env = c1Result.envelopes[0]!;
    let c1Committed = '';
    let c1ArtifactCommitted = '';
    try {
      c1Committed = git(c1Repo, ['show', 'refs/heads/capsule/c1-fix:src/calc.ts']).trim();
      c1ArtifactCommitted = git(c1Repo, ['show', 'refs/heads/capsule/c1-fix:src/artifacts/report.ts']).trim();
    } catch { /* captured in c1Ok */ }
    const c1RepoClean = readFileSync(join(c1Repo, 'src/calc.ts'), 'utf8').includes('a - b');
    const receiptPath = c1Artifacts[0] ? join(c1Artifacts[0], 'cow-make-receipt.json') : '';
    const c1Receipt = receiptPath && existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) as {
      backend: string; commit: string; branch: string; changedFiles: string[]; testFiles: string[]; tsFiles: string[]; testsOk: boolean; typecheckOk: boolean;
    } : { backend: '', commit: '', branch: '', changedFiles: [], testFiles: [], tsFiles: [], testsOk: false, typecheckOk: false };
    const c1Ok = c1Env.state === 'done'
      && worktreeAdds.length === 0
      && c1Cwds.length === 1 && c1Cwds[0] !== c1Repo && !existsSync(c1Cwds[0]!)
      && c1Records.some(r => r.level === 'L2b' && r.root === c1Cwds[0] && Boolean(r.backend))
      && c1Committed.includes('return a + b;')
      && c1ArtifactCommitted.includes('reportVersion = 2')
      && c1RepoClean
      && c1Receipt.testsOk === true
      && c1Receipt.typecheckOk === true
      && c1Receipt.changedFiles.includes('src/artifacts/report.ts')
      && c1Receipt.testFiles.includes('src/calc.test.ts')
      && c1Receipt.tsFiles.includes('src/calc.ts')
      && c1Env.summary.includes('tests GREEN')
      && c1Env.summary.includes('tsc GREEN')
      && c1Env.left.length === 0;

    // ── C1 negative check: TypeScript error blocks commit (never commits broken code) ──
    const badRoot = join(universeRoot, 'c1-bad');
    const badState = join(badRoot, 'state');
    setTestStateRoot(badState);
    const badRepo = join(badRoot, 'repo');
    const badGit = initSyntheticRepo(badRepo, join(badRoot, 'remote.git'), {
      'tsconfig.json': JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true },
        include: ['src/**/*.ts'],
      }),
      'src/calc.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
    });
    const badStore = new WorkerRegistryStore(':memory:');
    const badDriver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      body => ({
        definition: { name: 'l2b-bad', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true },
        provider: makeEditProvider('Write', { path: 'src/calc.ts', content: 'export function add(a: number, b: number): number { return "wrong"; }\n' }, 'Edited.'),
        tools: [{ name: 'Write', description: 'Write file', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async (_name, args) => { writeFileSync(join(body.cwd, String(args.path)), String(args.content)); return 'written'; },
      }),
      { git: badGit, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      { read: () => undefined },
    );
    const badWorkdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-bad', repo: badRepo }),
      universe: 'sim',
      stateRoot: badState,
      configDir: join(badRoot, 'config'),
      prodRoot: join(badRoot, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    let badResult;
    try {
      badResult = await runFleetBatch({
        goals: [{ id: 'bad-type', goal: 'Introduce type error', isolationTags: ['verb:make', 'path:src'], files: ['src/calc.ts'], branch: 'capsule/bad-type' }],
        kind: 'subagent',
        params: { repo: badRepo, workdir: badWorkdir },
        owner: 'sim',
        fleet: createWorkerFleet({ store: badStore, drivers: [badDriver] }),
        host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
        policy: { ...basePolicy, refuseLocalOnHq: false, pollMs: 10 },
        sleep: () => Bun.sleep(10),
      });
    } finally {
      badStore.close();
    }
    let badBranchExists = true;
    try { badGit(badRepo, ['rev-parse', '--verify', 'refs/heads/capsule/bad-type']); } catch { badBranchExists = false; }
    const badEnv = badResult.envelopes[0]!;
    const badOk = badEnv.state === 'failed' && badEnv.summary.includes('typecheck failed') && !badBranchExists;

    // ── E1: Test peak over policy -> second L2b subagent waits for test slot (never overlaps tests) ──
    const e1Root = join(universeRoot, 'e1');
    const e1State = join(e1Root, 'state');
    setTestStateRoot(e1State);
    const e1Repo = join(e1Root, 'repo');
    const e1Git = initSyntheticRepo(e1Repo, join(e1Root, 'remote.git'), {
      'tsconfig.json': JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true },
        include: ['src/**/*.ts'],
      }),
      'src/a.ts': 'export const a = 0;\n',
      'src/a.test.ts': "/// <reference path=\"./bun-test.d.ts\" />\nimport { expect, test } from 'bun:test';\nimport { a } from './a';\ntest('a', async () => { await Bun.sleep(120); expect(a).toBe(1); });\n",
      'src/b.ts': 'export const b = 0;\n',
      'src/b.test.ts': "/// <reference path=\"./bun-test.d.ts\" />\nimport { expect, test } from 'bun:test';\nimport { b } from './b';\ntest('b', async () => { await Bun.sleep(120); expect(b).toBe(2); });\n",
      'src/bun-test.d.ts': "declare module 'bun:test' {\n  export function test(name: string, fn: () => unknown): void;\n  export function expect(value: unknown): { toBe(expected: unknown): void };\n}\ndeclare namespace Bun { function sleep(ms: number): Promise<void>; }\n",
    });
    const e1Store = new WorkerRegistryStore(':memory:');
    const e1Gate = createTestSlotGate();
    const e1WaitEvents: string[] = [];
    const e1Driver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      body => {
        const isA = body.goal.includes('src/a.ts');
        const targetFile = isA ? 'src/a.ts' : 'src/b.ts';
        const val = isA ? 1 : 2;
        return {
          definition: { name: 'l2b-slot', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true },
          provider: makeEditProvider('Write', { path: targetFile, content: `export const ${isA ? 'a' : 'b'} = ${val};\n` }, 'Updated.'),
          tools: [{ name: 'Write', description: 'Write file', parameters: { type: 'object', properties: {} } }],
          dispatchTool: async (_name, args) => { writeFileSync(join(body.cwd, String(args.path)), String(args.content)); return 'written'; },
        };
      },
      { git: e1Git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      {
        read: () => undefined,
        // Usable RAM 6000 MiB with testPeakMb 3100 MiB -> only 1 test slot fits at once.
        measureHost: () => ({ hostname: 'synthetic', totalRamMb: 10096, freeRamMb: 6000, cpus: 8 }),
        testPeakMb: 3100,
        testSlotWaitMs: { maxWaitMs: 15_000, pollMs: 25 },
        testSlotGate: e1Gate,
      },
    );
    const e1Fleet = createWorkerFleet({ store: e1Store, drivers: [e1Driver] });
    const e1Workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-e1', repo: e1Repo }),
      universe: 'sim',
      stateRoot: e1State,
      configDir: join(e1Root, 'config'),
      prodRoot: join(e1Root, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    let e1Result;
    try {
      e1Result = await runFleetBatch({
        goals: [
          { id: 'e1-a', goal: 'Update src/a.ts', isolationTags: ['verb:make', 'path:src'], files: ['src/a.ts'], branch: 'capsule/e1-a' },
          { id: 'e1-b', goal: 'Update src/b.ts', isolationTags: ['verb:make', 'path:src'], files: ['src/b.ts'], branch: 'capsule/e1-b' },
        ],
        kind: 'subagent',
        params: { repo: e1Repo, workdir: e1Workdir },
        owner: 'sim',
        fleet: e1Fleet,
        host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
        policy: { ...basePolicy, capsuleRssMb: 160, testPeakMb: 0, refuseLocalOnHq: false, pollMs: 10 },
        sleep: () => Bun.sleep(10),
      });
    } finally {
      for (const w of e1Fleet.list()) {
        const obs = e1Fleet.observe(w.workerId);
        if (!('refused' in obs)) {
          for (const rec of obs.events) {
            if (rec.event.kind === 'state' && rec.event.message?.includes('test-slot-wait')) {
              e1WaitEvents.push(rec.event.message);
            }
          }
        }
      }
      e1Store.close();
    }
    const e1Ok = e1Result.envelopes.length === 2
      && e1Result.envelopes.every(e => e.state === 'done' && e.summary.includes('tests GREEN'))
      && e1WaitEvents.length >= 1;

    // ── E2: Promotion needed (service start) -> one-step promotion to L3 (child-harness), attempt not burned ──
    const e2Root = join(universeRoot, 'e2');
    const e2State = join(e2Root, 'state');
    setTestStateRoot(e2State);
    const e2Repo = join(e2Root, 'repo');
    const e2Git = initSyntheticRepo(e2Repo, join(e2Root, 'remote.git'), {
      'src/service.ts': 'export const started = false;\n',
    });
    const e2Store = new WorkerRegistryStore(':memory:');
    const l3Spawns: Array<{ tags: unknown; promotedFrom: unknown; attemptBurned: unknown; workspaceLevel: unknown }> = [];
    const l2bDriver = createSubagentCapsuleFleetDriver(
      new AgentRegistry(),
      () => ({
        definition: { name: 'l2b-promote', tools: ['Bash'], systemPrompt: 'Start service.', omitInheritedContext: true },
        provider: makeEditProvider('Bash', { command: 'systemctl start redis' }, 'Done.'),
        tools: [{ name: 'Bash', description: 'Run command', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => ({ code: 'should-not-run' }),
      }),
      { git: e2Git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null },
      { read: () => undefined },
    );
    const fakeL3Driver: FleetDriver = {
      id: 'child-harness',
      async spawn(input) {
        const p = input.params ?? {};
        const wd = p.workdir as { workspace?: { level?: string } } | undefined;
        l3Spawns.push({
          tags: p.isolationTags,
          promotedFrom: p.promotedFrom,
          attemptBurned: p.attemptBurned,
          workspaceLevel: wd?.workspace?.level,
        });
        return { ref: 'l3-1', registryId: 'capsule:l3-1', adopt: false };
      },
      async collect() {
        return { result: { ok: true, summary: 'L3 child-harness completed service start' } };
      },
      async stop() { return 'stopped'; },
    };
    const e2Workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'l2b-e2', repo: e2Repo }),
      universe: 'sim',
      stateRoot: e2State,
      configDir: join(e2Root, 'config'),
      prodRoot: join(e2Root, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());
    let e2Result;
    try {
      e2Result = await runFleetBatch({
        goals: [{ id: 'e2-svc', goal: 'Start service and verify', isolationTags: ['verb:make', 'path:src'], files: ['src/service.ts'] }],
        kind: 'subagent',
        params: { repo: e2Repo, workdir: e2Workdir },
        owner: 'sim',
        fleet: createWorkerFleet({ store: e2Store, drivers: [l2bDriver, fakeL3Driver] }),
        host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
        policy: { ...basePolicy, refuseLocalOnHq: false, pollMs: 10 },
        sleep: () => Bun.sleep(10),
      });
    } finally {
      e2Store.close();
    }
    const e2Env = e2Result.envelopes[0]!;
    const e2Ok = e2Env.state === 'done'
      && e2Env.promotedFrom === 'L2b'
      && e2Env.promotion?.from === 'L2b'
      && e2Env.promotion?.to === 'L3'
      && e2Env.promotion?.reason === 'service-start'
      && e2Env.attemptBurned === false
      && l3Spawns.length === 1
      && l3Spawns[0]!.promotedFrom === 'L2b'
      && l3Spawns[0]!.attemptBurned === false
      && l3Spawns[0]!.workspaceLevel === 'L3';

    // ── macOS bun test entrance check: Linux-only overlay tests must not fail on macOS ──
    const repoRoot = join(import.meta.dir, '../../../..');
    let overlayMacOk = true;
    let overlayMacCheck: Record<string, unknown> = { ok: true, platform: process.platform, skipped: process.platform !== 'darwin' };
    if (process.platform === 'darwin') {
      const overlayRun = spawnSync('bun', ['test', 'src/worker/capsule-cow-overlay.test.ts'], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      overlayMacOk = overlayRun.status === 0;
      overlayMacCheck = {
        ok: overlayMacOk,
        platform: process.platform,
        exitCode: overlayRun.status,
        stderr: (overlayRun.stderr ?? '').slice(-400),
      };
    }

    const ok = c1Ok && badOk && e1Ok && e2Ok && overlayMacOk;
    return {
      ok,
      ...(!ok ? { reason: `failed: c1=${c1Ok} bad=${badOk} e1=${e1Ok} e2=${e2Ok} overlayMac=${overlayMacOk}` } : {}),
      c1: { ok: c1Ok, state: c1Env.state, summary: c1Env.summary, worktreeAdds: worktreeAdds.length, backend: c1Receipt.backend, commit: c1Receipt.commit, testFiles: c1Receipt.testFiles, tsFiles: c1Receipt.tsFiles },
      c1TypeError: { ok: badOk, state: badEnv.state, summary: badEnv.summary, branchExists: badBranchExists },
      e1: { ok: e1Ok, states: e1Result.envelopes.map(e => e.state), waitEvents: e1WaitEvents.length },
      e2: { ok: e2Ok, state: e2Env.state, promotedFrom: e2Env.promotedFrom, promotion: e2Env.promotion, attemptBurned: e2Env.attemptBurned, l3Spawns },
      overlayMacCheck,
    };
  } finally {
    for (const sub of ['c1', 'c1-bad', 'e1', 'e2']) {
      const ws = join(universeRoot, sub, 'state', 'capsule-ws');
      if (existsSync(ws)) snapshotFs.seal(ws, true);
    }
    setTestStateRoot(previousStateRoot ?? null);
    if (savedToolCall === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
    else process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = savedToolCall;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ENTERPRISE-SUBAGENT-VERB-MAKE-L2B',
    title: 'L2b subagent make in CoW tree runs changed tests, typecheck, and plumbing commit',
    async run(ctx) {
      const outcome = await runSubagentVerbMakeL2b(ctx.universeRoot);
      ctx.recorder.event('subagent.make.l2b', outcome);
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: outcome.ok ? 4 : 0,
        hints: 0,
      });
      return outcome.ok
        ? { ok: true }
        : simWorldFailure(`${outcome.reason ?? 'SUBAGENT-VERB-MAKE-L2B failed'}: ${String(outcome.c1.summary).slice(0, 400)}`, JSON.stringify(outcome));
    },
  },
];
