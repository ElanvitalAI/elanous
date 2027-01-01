import { afterAll, afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../src/elanous-config-dir.js';
import { acquireOpSeatFlock, opSeatFlockPath, resyncTickWithReleaseProbe } from '../../src/steward/resync-tick.js';
import { planResumeReleaseRun, recoverLandingPartialOption, recoverReleaseRun, resumeReleaseRun, type RecoverReleaseDeps, type RecoverReleaseResult } from './resume-release.js';
import { type CutBranchOptions } from './cut-branch.js';
import { Command } from 'commander';
import { registerReleaseCommands } from '../../src/cli/release-cli.js';
import { runHandResponseNode } from './hand-response-node.js';
import { reserveReleaseResumeAttempt } from './resume-cap.js';
import { partialPlanPath } from './gate-partial.js';
import { DecisionLedger } from '../../src/decisions/decision-ledger.js';
import { runGraph, verifyReleaseCommandRoot } from '../../src/graph-runner/runner.js';
import { main as versionNodeMain } from './version-node.js';
import { writeValidTrafficPrep } from './traffic-prep-fixture.js';
import { createGateRunner, gateReceiptReuseKey, judgeGate, runGateNode, type GateRunner } from './gate-node.js';
import { gateEnvFingerprint, gateSourcePins } from './gate-baseline-receipt.js';
import { inspectGateShardReceipts, markGateShardUnmeasured, saveGateShardResult } from './gate-shard-receipts.js';
import { gateShardRuntimeIdentityKey, planGateShardDispatch } from './gate-shard-dispatch.js';
import { gateImagePinPath, writeGateImagePin } from './gate-image-pin.js';
import { gateLockfileHashAtCommit, gateTestedFileHashesAtCommit } from './gate-reuse-identity.js';
import { prepareSameRunGateRecheck } from './gate-same-run-recheck-node.js';
import { PodPoolScheduler } from '../../src/task-orchestrator/surfaces/pod-pool.js';
import { withSimClock } from '../../src/ux-sim/fake-clock.js';
import { createFakeCloudVm } from '../../src/ux-sim/fake-cloud-vm.js';

// SIGTERM lifecycle fixtures launch a real Bun child and can exceed Bun's 5 s default under parallel gate-test load.
setDefaultTimeout(15_000);

const SHA = 'a'.repeat(40);
const VERSION = '0.2.19';
const releaseGraphDir = join(import.meta.dir, '../../graphs/release');

// Async test finalizers can run after Bun's timeout cleanup. Keep cwd restoration at
// the test boundary so one interrupted resume simulation cannot contaminate later tests.
const resumeTestCwd = process.cwd();
afterEach(() => {
  if (process.cwd() !== resumeTestCwd) process.chdir(resumeTestCwd);
});

// The Pod gate checkout installs root packages but intentionally omits apps/pwa dependencies. Most resume tests use
// the real checkout as commandRoot while stubbing graph execution; provide the directory-only preflight fixture they
// require, then remove only the directory this module created. The explicit missing-dependencies case below uses its
// own temp commandRoot and continues to exercise the fail-closed production check.
const podPwaNodeModules = join(process.cwd(), 'apps', 'pwa', 'node_modules');
const createdPodPwaNodeModules = !existsSync(podPwaNodeModules);
if (createdPodPwaNodeModules) mkdirSync(podPwaNodeModules, { recursive: true });
afterAll(() => {
  if (createdPodPwaNodeModules) rmdirSync(podPwaNodeModules);
});

function configureTraffic(root: string): void {
  const trafficFile = join(root, 'release-traffic.json');
  writeFileSync(trafficFile, '{}\n');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { loop: { trafficFile } } }));
}

function installReleaseRecipes(checkout: string): void {
  const target = join(checkout, 'graphs/release');
  mkdirSync(target, { recursive: true });
  for (const name of ['release-loop.yaml', 'recipes.yaml', 'plugin.json', 'desktop-feed-publish.yaml', 'release-graph.schema.yaml',
    'release-edge-vocabulary.yaml', 'release-gate-domain-pack.yaml']) copyFileSync(join(releaseGraphDir, name), join(target, name));
}

function createPreflightCommandRoot(root: string): string {
  const checkout = join(root, 'checkout');
  mkdirSync(checkout, { recursive: true });
  mkdirSync(join(checkout, 'node_modules'));
  mkdirSync(join(checkout, 'apps', 'pwa', 'node_modules'), { recursive: true });
  installReleaseRecipes(checkout);
  return checkout;
}

function installCutCommitResumeSimulation(checkout: string): string {
  const graphDir = join(checkout, 'graphs', 'release');
  mkdirSync(graphDir, { recursive: true });
  const graphPath = join(graphDir, 'release-loop.yaml');
  writeFileSync(graphPath, [
    'graph_id: release-loop', 'version: 1', 'entry_node: version-release', 'terminal_nodes: [done, failed]', 'max_parallel_nodes: 1', 'nodes:',
    "  - { node_id: version-release, kind: git, recipe: 'cmd:version-release', max_visits: 1 }",
    "  - { node_id: cutoff, kind: judge, recipe: 'cmd:cutoff', max_visits: 1 }",
    "  - { node_id: gate, kind: gate, recipe: 'cmd:gate', max_visits: 1 }",
    "  - { node_id: tui, kind: gate, recipe: 'cmd:docs', max_visits: 1 }",
    "  - { node_id: known-issues, kind: agent, recipe: 'cmd:known-issues', max_visits: 1 }",
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:',
    '  - { from: version-release, on: outcome, map: { ok: cutoff, fail: failed, error: failed } }',
    '  - { from: cutoff, on: outcome, map: { ok: gate, fail: failed, error: failed } }',
    '  - { from: gate, on: outcome, map: { ok: tui, fail: failed, error: failed } }',
    '  - { from: tui, on: outcome, map: { ok: known-issues, fail: failed, error: failed } }',
    '  - { from: known-issues, on: outcome, map: { ok: done, fail: failed, error: failed } }',
    'loop: { trigger: { events: [] } }', '',
  ].join('\n'));
  writeFileSync(join(graphDir, 'recipes.yaml'), [
    "version-release: { command: 'bun scripts/release-loop/version-node.ts release --json' }",
    "cutoff: { command: 'bun scripts/release-loop/node-verdict.ts cutoff' }",
    "gate: { command: 'bun scripts/release-loop/gate-node.ts --json' }",
    "docs: { command: 'bun scripts/release-loop/docs-node.ts --json' }",
    "known-issues: { command: 'bun scripts/release-loop/known-issues-node.ts' }", '',
  ].join('\n'));
  writeFileSync(join(graphDir, 'plugin.json'), JSON.stringify({
    name: 'release-loop-resume-sim', version: '0.3.8', extensions: { 'ai.elanous': {
      identity: 'elanous-0.x-release', inputs: [], graphs: ['./release-loop.yaml'], graphSchema: './release-graph.schema.yaml',
      edgeVocabulary: './release-edge-vocabulary.yaml', domainPackFiles: [],
      graphManifests: { 'release-loop': { purpose: 'Resume lifecycle simulation fixture.',
        allow: { recipes: ['version-release', 'cutoff', 'gate', 'docs', 'known-issues'], skills: [], domainPacks: [] },
        policy: {}, hitl: [], terminal: { done: 'success', failed: 'failure' }, observe: { categories: [] } } },
    } },
  }, null, 2));
  writeFileSync(join(graphDir, 'release-graph.schema.yaml'), [
    'apiVersion: elanous.dev/release-graph-schema/v1', 'graphId: release-loop',
    'requiredGraphFields: [graph_id, version, entry_node, terminal_nodes, nodes, edges]',
    'nodeKinds: [git, judge, gate, agent]', 'edgeTriggers: [outcome]', 'terminalStates: [done, failed]',
    'recipePrefixes: [cmd]', '',
  ].join('\n'));
  writeFileSync(join(graphDir, 'release-edge-vocabulary.yaml'), 'apiVersion: elanous.dev/release-graph-edges/v1\nedges:\n  outcome: { terminal: true }\n');
  return graphPath;
}

function writeFailedRun(root: string, runId = 'r', gateOutput = '{"outcome":"ok"}', cutCommit = SHA): { statePath: string; original: string } {
  configureTraffic(root);
  const statePath = join(root, 'graph-runs', 'release-loop', `${runId}.json`);
  mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
  // Source: the live release graph inserts readiness-countdown and traffic-cut-start before cutoff.
  const outcome = (JSON.parse(gateOutput) as { outcome?: string }).outcome;
  const path = outcome === 'ok'
    ? ['version-release', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'gate', 'receipt-audit', 'traffic-gate-passed', 'pre-prepare-join', 'prepare', 'upgrade', 'tui', 'traffic-failed-restore', 'failed']
    : ['version-release', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'gate'];
  const nodes = path.map((nodeId) => {
    const terminal = nodeId === 'failed';
    const failedTui = nodeId === 'tui';
    const output = nodeId === 'version-release'
      ? JSON.stringify({ outcome: 'ok', version: VERSION, commit: cutCommit, branch: `release/${VERSION}` })
      : nodeId === 'cutoff'
        ? JSON.stringify({ baseline: { sha: 'b'.repeat(40) }, cutoff: { sha: cutCommit } })
        : nodeId === 'gate' ? gateOutput : failedTui ? '{"outcome":"fail"}' : terminal ? undefined : '{"outcome":"ok"}';
    return { nodeId, ok: !failedTui && !(nodeId === 'gate' && outcome !== 'ok'),
      exit: terminal ? null : failedTui || (nodeId === 'gate' && outcome !== 'ok') ? 1 : 0,
      executed: !terminal, ...(output === undefined ? {} : { output }) };
  });
  const state = {
    graphId: 'release-loop', runId, status: 'failed',
    graphPath: join(releaseGraphDir, 'release-loop.yaml'), input: { version: VERSION, branchCut: true },
    path, nodes, executed: nodes.filter((node) => node.executed).length, dryRun: false, statePath,
    graphSnapshot: {
      graphSha: createHash('sha256').update(readFileSync(join(releaseGraphDir, 'release-loop.yaml'))).digest('hex'),
      recipesSha: createHash('sha256').update(readFileSync(join(releaseGraphDir, 'recipes.yaml'))).digest('hex'),
    },
  };
  writeFileSync(statePath, JSON.stringify(state));
  return { statePath, original: readFileSync(statePath, 'utf8') };
}

function gitStub(args: string[]): string {
  if (args[0] === 'ls-remote') return `${SHA}\trefs/heads/release/${VERSION}`;
  if (args[0] === 'rev-parse') return SHA;
  return '';
}

function writeInterruptedShardReceipts(root: string, runtimeEnvFingerprint = gateEnvFingerprint(process.env)): void {
  const receiptRoot = join(root, 'release', VERSION, 'gate-logs', 'cut', 'receipts');
  mkdirSync(receiptRoot, { recursive: true });
  const lockfileHash = '9'.repeat(64), imageDigest = `sha256:${'c'.repeat(64)}`;
  const runtimeIdentity = { bunVersion: '1.4.2', platform: 'linux', architecture: 'x64', envFingerprint: runtimeEnvFingerprint, baseImageDigest: 'sha256:' + 'a'.repeat(64) };
  const files = ['src/complete.test.ts'];
  const testedFileHashes = Object.fromEntries(files.map((file) => [file, createHash('sha256').update(file).digest('hex')]));
  const envKey = gateShardRuntimeIdentityKey(runtimeIdentity, lockfileHash)!;
  saveGateShardResult(receiptRoot, { receipt: { version: VERSION, graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000, id: 'pod-0', files, head40: SHA,
    base40: 'b'.repeat(40), host: 'msb1', envKey, envFingerprint: runtimeEnvFingerprint, imageDigest, lockfileHash, testedFileHashes, runtimeIdentity,
    executions: [{ branch: '', attemptId: 'attempt-1', host: 'msb1', imageDigest, runtimeIdentity }], status: 'complete', failureIds: [], errorIds: [],
    evidencePath: 'pending', evidenceSha256: '0'.repeat(64), measuredAt: '2026-10-29T02:00:00.000Z', attempt: 1 },
    runs: [{ output: '1 pass', rc: 0, pass: 1, fail: 0, errors: 0, ran: 1, files: 1, passedIds: ['src/complete.test.ts > ok'] }] });
  markGateShardUnmeasured(receiptRoot, { version: VERSION, graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000, id: 'pod-1', files: ['src/stalled.test.ts'], head40: SHA,
    base40: 'b'.repeat(40), host: 'pending', envKey: `${gateEnvFingerprint(process.env)}:unmeasured`, status: 'unmeasured',
    failureIds: [], errorIds: [], evidencePath: 'pending', evidenceSha256: '0'.repeat(64),
    measuredAt: '2026-10-29T02:00:00.000Z', attempt: 1 });
  const cutLogs = join(root, 'release', VERSION, 'gate-logs', 'cut');
  writeFileSync(join(cutLogs, 'pod-0.json'), JSON.stringify({
    commit: SHA, files: ['src/complete.test.ts'], imageDigest: `sha256:${'c'.repeat(64)}`,
  }));
  writeFileSync(join(cutLogs, 'pod-1.json'), JSON.stringify({
    commit: SHA, files: ['src/stalled.test.ts'], imageDigest: `sha256:${'c'.repeat(64)}`,
  }));
  writeFileSync(join(cutLogs, 'shards.json'), JSON.stringify({ v: 1, version: VERSION, updatedAt: '2026-10-29T02:00:00.000Z',
    shards: [{ id: 'pod-0', state: 'done' }, { id: 'pod-1', state: 'timeout' }] }));
}

function writeCompletedShardReceipts(root: string, files: string[], runtimeEnvFingerprint = gateEnvFingerprint(process.env)): void {
  const receiptRoot = join(root, 'release', VERSION, 'gate-logs', 'cut', 'receipts');
  mkdirSync(receiptRoot, { recursive: true });
  const lockfileHash = '9'.repeat(64), imageDigest = `sha256:${'c'.repeat(64)}`;
  const runtimeIdentity = { bunVersion: '1.4.2', platform: 'linux', architecture: 'x64', envFingerprint: runtimeEnvFingerprint, baseImageDigest: 'sha256:' + 'a'.repeat(64) };
  const envKey = gateShardRuntimeIdentityKey(runtimeIdentity, lockfileHash)!;
  files.forEach((file, index) => {
    const testedFileHashes = { [file]: createHash('sha256').update(file).digest('hex') };
    saveGateShardResult(receiptRoot, { receipt: { version: VERSION, graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000,
      id: `pod-${index}`, files: [file], head40: SHA, base40: 'b'.repeat(40), host: 'msb1', envKey, envFingerprint: runtimeEnvFingerprint,
      imageDigest, lockfileHash, testedFileHashes, runtimeIdentity, executions: [{ branch: '', attemptId: `attempt-${index}`, host: 'msb1', imageDigest, runtimeIdentity }],
      status: 'complete', failureIds: [], errorIds: [], evidencePath: 'pending', evidenceSha256: '0'.repeat(64), measuredAt: '2026-10-29T02:00:00.000Z', attempt: 1 },
      runs: [{ output: '1 pass', rc: 0, pass: 1, fail: 0, errors: 0, ran: 1, files: 1, passedIds: [`${file} > fixture pass`] }] });
  });
}

async function sigtermActualGate(root: string): Promise<void> {
  const gateUrl = new URL('./gate-node.js', import.meta.url).href;
  const poolUrl = new URL('../../src/task-orchestrator/surfaces/pod-pool.js', import.meta.url).href;
  const script = `import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createGateRunner, runGateNode } from ${JSON.stringify(gateUrl)};
import { PodPoolScheduler } from ${JSON.stringify(poolUrl)};
import { setElanousConfigDir } from ${JSON.stringify(new URL('../../src/elanous-config-dir.js', import.meta.url).href)};
import { gateImagePinPath, writeGateImagePin } from ${JSON.stringify(new URL('./gate-image-pin.js', import.meta.url).href)};
import { gateEnvFingerprint } from ${JSON.stringify(new URL('./gate-baseline-receipt.js', import.meta.url).href)};
import { readGateShardManifest } from ${JSON.stringify(new URL('./gate-shard-receipts.js', import.meta.url).href)};
const root = ${JSON.stringify(root)}, base40 = 'b'.repeat(40);
const repo = join(root, 'fixture-repo');
const files = ['src/complete.test.ts', 'src/stalled.test.ts'], imageDigest = 'sha256:' + 'c'.repeat(64);
delete process.env.ELANOUS_CONFIG_DIR;
setElanousConfigDir(root);
process.env.ELANOUS_STATE_DIR = root;
mkdirSync(repo, { recursive: true });
const sourceFiles = {
  'bun.lock': 'lockfileVersion = 1\\n',
  'apps/pwa/bun.lock': 'lockfileVersion = 1\\n',
  'package.json': '{"name":"gate-runtime-source-fixture","version":"1.0.0"}\\n',
  'apps/pwa/package.json': '{"name":"gate-runtime-source-pwa-fixture","version":"1.0.0"}\\n',
  'docker/harness/Dockerfile': 'FROM ubuntu:24.04\\n',
};
for (const [path, contents] of Object.entries(sourceFiles)) {
  const target = join(repo, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}
for (const file of files) {
  const target = join(repo, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, "import { expect, test } from 'bun:test'; test('fixture shard', () => expect(true).toBe(true));\\n");
}
const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Gate fixture', '-c', 'user.email=gate-fixture@example.invalid', 'commit', '-qm', 'runtime source fixture']]) {
  const result = git(args);
  if (result.status !== 0) throw new Error('fixture source commit failed: ' + result.stderr);
}
const head40 = git(['rev-parse', 'HEAD']).stdout.trim();
if (!/^[a-f0-9]{40}$/.test(head40)) throw new Error('fixture source commit was not measured');
writeFileSync(join(root, 'fixture-head'), head40 + '\\n');
writeGateImagePin(gateImagePinPath(root, ${JSON.stringify(VERSION)}, 'r'), 'r', imageDigest, 'elanous-harness:' + head40.slice(0, 12), head40);
const context = JSON.stringify({ runId: 'r', nodeId: 'gate', input: { version: ${JSON.stringify(VERSION)}, previousVersion: '0.2.18', gatePodPool: 'pool-test', gatePodShards: 2, gateImagePin: 'cut-commit' },
  outputs: { 'version-release': { commit: head40 }, cutoff: { baseline: { sha: base40 } } } });
mkdirSync(join(root, 'release', '0.2.18'), { recursive: true });
writeFileSync(join(root, 'release', '0.2.18', 'release.json'), JSON.stringify({ version: '0.2.18', sourceCommit: base40 }));
writeFileSync(join(root, 'release', '0.2.18', 'gate-failures.json'), JSON.stringify({ commit: base40, failures: [], errors: [] }));
const command = async (cmd, args) => cmd === 'git' && args[0] === 'rev-parse' ? { rc: 0, output: head40 + '\\n' }
  : cmd === 'git' && args[0] === 'ls-files' ? { rc: 0, output: files.join('\\n') + '\\n' }
    : cmd === 'git' && args[0] === 'show' ? (() => { const result = spawnSync(cmd, args, { cwd: repo, encoding: 'utf8' }); return { rc: result.status ?? 2, output: result.stdout ?? '' }; })()
    : cmd === 'rg' ? { rc: 1, output: '' } : { rc: 0, output: '' };
const kubectl = (args) => args.includes('get') && args.includes('ns')
  ? { status: 0, stdout: '{}', stderr: '' }
  : args.includes('get') && args.includes('pods')
    ? { status: 0, stdout: JSON.stringify({ items: [{ status: { containerStatuses: [{ name: 'child', imageID: 'registry.local/elanous@' + imageDigest }] } }] }), stderr: '' }
    : { status: 0, stdout: '{}', stderr: '' };
let job = 0;
const podCommand = async (options) => {
  job++;
  const lease = await options.poolScheduler.tryAcquire();
  if (!lease) throw new Error('fixture pool did not grant the shard slot');
  const text = options.command[2] || '';
  if (options.provenance.shard === '2-of-2') {
    const receiptRoot = join(root, 'release', ${JSON.stringify(VERSION)}, 'gate-logs', 'cut', 'receipts');
    const receiptDeadline = Date.now() + 10_000;
    let complete = false;
    while (Date.now() < receiptDeadline) {
      try { complete = readGateShardManifest(receiptRoot, 'pod-0')?.status === 'complete'; } catch { /* receipt append may be in progress */ }
      if (complete) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!complete) throw new Error('completed shard receipt did not appear before the stalled shard signal');
    writeFileSync(join(root, 'receipt-writer-ready'), 'ready');
    await new Promise(() => {});
  }
  const assigned = files.filter((file) => text.includes("'./" + file + "'"));
  if (!assigned.length) throw new Error('gate shard shell did not name its assigned test files');
  const artifactsDir = join(root, 'artifacts-' + job);
  mkdirSync(artifactsDir, { recursive: true });
  writeFileSync(join(artifactsDir, 'install.rc'), '0\\n');
  writeFileSync(join(artifactsDir, 'install.log'), '');
  writeFileSync(join(artifactsDir, 'runtime-identity.json'), JSON.stringify({ bunVersion: '1.4.2', platform: 'linux', architecture: 'x64', envFingerprint: gateEnvFingerprint(process.env), baseImageDigest: 'sha256:' + 'a'.repeat(64) }));
  writeFileSync(join(artifactsDir, 'part-0.rc'), '0\\n');
  const suites = assigned.map((file) => '<testsuite file="' + file + '" tests="1"><testcase name="ok" file="' + file + '"/></testsuite>').join('');
  const log = assigned.map((file) => file + ':\\n(pass) ok [1.00ms]').join('\\n')
    + '\\n' + assigned.length + ' pass\\n0 fail\\nRan ' + assigned.length + ' tests across ' + assigned.length + ' files.\\n';
  writeFileSync(join(artifactsDir, 'part-0.log'), log);
  writeFileSync(join(artifactsDir, 'part-0.junit.xml'), '<testsuites tests="' + assigned.length + '">' + suites + '</testsuites>');
  options.poolScheduler.release(lease);
  return { exitCode: 0, artifactsDir, job: 'gate-' + job };
};
const runner = createGateRunner(repo, undefined, command, podCommand, undefined, undefined, { kubectl, graphRecipePins: () => ({ graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000 }) });
await runGateNode(['--json'], { ELANOUS_GRAPH_CONTEXT: context, ELANOUS_STATE_DIR: root }, runner, undefined, () => imageDigest);`;
  const childEnv = { ...process.env };
  delete childEnv.ELANOUS_CONFIG_DIR;
  const child = Bun.spawn([process.execPath, '-e', script], { env: childEnv, stdout: 'ignore', stderr: 'pipe' });
  const deadline = Date.now() + 10_000;
  while (!existsSync(join(root, 'receipt-writer-ready')) && Date.now() < deadline) await Bun.sleep(10);
  if (!existsSync(join(root, 'receipt-writer-ready'))) { child.kill('SIGKILL'); await child.exited; throw new Error('receipt writer child did not become ready: ' + String(await new Response(child.stderr).text()).slice(-1200)); }
  child.kill('SIGTERM');
  await child.exited;
}

test('resume dry-run checks the saved cut and checkout without running nodes or changing release state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-run-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const priorPlanPath = partialPlanPath(root, VERSION);
  mkdirSync(join(root, 'release', VERSION), { recursive: true });
  const priorPlan = '{"sentinel":"preserve-existing-plan"}\n';
  writeFileSync(priorPlanPath, priorPlan);
  try {
    let graphCalls = 0;
    const gitCalls: string[] = [];
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'tui', partial: false }, {
      root, git: (args) => { gitCalls.push(args[0]!); return gitStub(args); }, graph: async () => { graphCalls++; return { status: 'done' } as never; },
    });
    expect(plan).toMatchObject({ runId: 'r', version: VERSION, fromNode: 'tui', nextAttempt: 1, priorCountKnown: true, preflight: 'passed', gatePlan: { mode: 'not-run' },
      tip: { changed: false, from: SHA, to: SHA } });
    expect(graphCalls).toBe(0);
    expect(gitCalls).not.toContain('fetch');
    expect(readFileSync(saved.statePath, 'utf8')).toBe(saved.original);
    expect(readFileSync(priorPlanPath, 'utf8')).toBe(priorPlan);
    expect(existsSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'))).toBe(false);
    expect(readdirSync(join(root, 'graph-runs', 'release-loop'))).toEqual(['r.json']);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume plan automatically reroutes a failed shard when the saved gate recommends a bounded retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-autoheal-'));
  setElanousConfigDir(root);
  const autoheal = { action: 'retry-shard', cause: 'timeout', signature: 'sig-1', reason: 'retry the timed-out shard within its budget', shardElapsedMs: 100, overallElapsedMs: 100, shardKey: 'pod-2' };
  const saved = writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', autoheal,
    stalledShards: [{ shard: 2, files: ['src/a.test.ts'], reason: 'timeout' }] }));
  const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { input: Record<string, unknown> };
  state.input.gatePodPool = 'pool-test';
    state.input.previousVersion = '0.2.18';
  writeFileSync(saved.statePath, JSON.stringify(state));
  const commandRoot = createPreflightCommandRoot(root);
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate', commandRoot }, {
      root, git: (args) => gitStub(args), graph: async () => { throw new Error('dry run must not execute graph'); },
    });
    expect(plan).toMatchObject({ autoheal, autohealReroute: 'pod-2', gatePlan: { mode: 'full' } });
    expect(plan.commandRoot).toBe(realpathSync(commandRoot));
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('host-down from runGateNode is preserved through resume and switches the saved pool host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-host-switch-'));
  setElanousConfigDir(root);
  const oldLog = console.log;
  let output = '';
  console.log = (...args: unknown[]) => { output = args.map(String).join(' '); };
  const commandRoot = createPreflightCommandRoot(root);
  try {
    const rc = await runGateNode(['--commit', SHA, '--version', VERSION, '--executor', 'pod', '--pod-pool', 'pool-test', '--json'], process.env,
      undefined, async () => ({ outcome: 'error', commit: SHA, introduced: [], preexisting: 0, fixed: 0, knownEnv: 0, knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 10,
        error: 'ssh host unreachable', stalledShards: [{ shard: 2, files: ['src/a.test.ts'], reason: 'job-failed' }] }));
    expect(rc).toBe(2);
    const gateOutput = JSON.parse(output) as Record<string, unknown>;
    expect(gateOutput.autoheal).toMatchObject({ action: 'host-switch', cause: 'host-down', shardKey: 'pod-2' });
    expect(existsSync(join(root, 'release', VERSION, 'gate-autoheal', 'direct.json'))).toBe(true);
    const saved = writeFailedRun(root, 'r', JSON.stringify(gateOutput));
    const snapshotDir = `${saved.statePath}.graph`;
    mkdirSync(snapshotDir, { recursive: true });
    copyFileSync(join(releaseGraphDir, 'release-loop.yaml'), join(snapshotDir, 'graph.yaml'));
    copyFileSync(join(releaseGraphDir, 'recipes.yaml'), join(snapshotDir, 'recipes.yaml'));
    const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { input: Record<string, unknown>; path: string[]; nodes: Array<Record<string, unknown>>; executed: number };
    state.input.gatePodPool = 'pool-test';
    state.input.gateImagePin = 'cut-commit';
    state.input.previousVersion = '0.2.18';
    // Source: release-loop.yaml enters at traffic-prep and routes pre-gate-join through cloud approval/join and pod reuse before gate.
    state.path = ['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate'];
    state.nodes = state.path.map((nodeId) => ({ nodeId, ok: true, exit: 0, executed: true,
      output: nodeId === 'cut-branch' ? JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` })
        : nodeId === 'gate' ? JSON.stringify(gateOutput) : JSON.stringify({ outcome: nodeId === 'pod-reuse-prep' ? 'skip' : 'ok' }) }));
    const gateRecord = state.nodes.at(-1)!;
    gateRecord.ok = false;
    gateRecord.exit = 2;
    state.executed = state.nodes.length;
    writeFileSync(saved.statePath, JSON.stringify(state));
    let gateInput: Record<string, unknown> | undefined;
    let resumedPlacement: ReturnType<typeof planGateShardDispatch> | undefined;
    let acquiredHost: string | undefined;
    let inventoryCalls = 0;
    await resumeReleaseRun({ runId: 'r', from: 'gate', commandRoot }, { root, git: gitStub, isAncestor: () => true,
      macrophageInventory: () => { inventoryCalls += 1; return []; },
      runBash: async (_body, runOptions) => {
        const contextPath = runOptions.env?.ELANOUS_GRAPH_CONTEXT;
        if (contextPath) {
          const context = JSON.parse(readFileSync(contextPath, 'utf8')) as { nodeId?: string; input?: Record<string, unknown> };
          if (context.nodeId === 'gate') {
            const old = console.log;
            let line = '';
            console.log = (...args: unknown[]) => { line = args.map(String).join(' '); };
            try {
              const rc = await runGateNode(['--json'], runOptions.env!, undefined, async (opts) => {
                gateInput = { gateRerouteShard: opts.pod?.rerouteShard, gatePodPool: opts.pod?.pool };
                resumedPlacement = planGateShardDispatch({ head40: SHA, base40: SHA,
                  shards: [{ id: 'pod-2', files: ['src/a.test.ts'] }],
                  receipts: [{ id: 'pod-2', files: ['src/a.test.ts'], version: VERSION, graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), head40: SHA, base40: SHA, host: 'old-host', envKey: 'env',
                    status: 'unmeasured', failureIds: [], errorIds: [], evidencePath: 'old.json', evidenceSha256: 'f'.repeat(64),
                    measuredAt: '2026-10-29T00:00:00.000Z', attempt: 1 }],
                  hosts: [{ id: 'old-host', platform: 'linux', available: true, reserved: false },
                    { id: 'replacement-host', platform: 'linux', available: true, reserved: false }],
                  rerouteShard: String(opts.pod?.rerouteShard) });
                // Exercise the real scheduler acquire path after the resume plan excludes
                // the failed host, and record the member that would receive the replacement.
                const pool = new PodPoolScheduler([
                  { context: 'old-host', capacity: 1, k3dCluster: 'old' },
                  { context: 'replacement-host', capacity: 1, k3dCluster: 'replacement' },
                ]);
                const acquired = await pool.tryAcquire(new Set(['old-host']));
                acquiredHost = acquired?.context;
                if (acquired) pool.release(acquired);
                return { outcome: 'ok', commit: SHA, introduced: [], preexisting: 0, fixed: 0, knownEnv: 0, knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 1 };
              });
              return { exitCode: rc, stdout: line, stderr: '' };
            } finally { console.log = old; }
          }
        }
        return { exitCode: 0, stdout: '{"outcome":"ok"}', stderr: '' };
      } });
    // Source: macrophage-heal-node.ts inventories PHASE_WAKE_NODES only; gate resumes after pre-gate-join.
    expect(inventoryCalls).toBe(0);
    expect(gateInput).toMatchObject({ gateRerouteShard: 'auto', gatePodPool: 'pool-test' });
    expect(resumedPlacement?.[0]).toMatchObject({ kind: 'run', host: 'replacement-host', replacing: { host: 'old-host' } });
    expect(acquiredHost).toBe('replacement-host');
  } finally { console.log = oldLog; resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('interference partial-resume rechecks only affected files at the same cut', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-interference-recheck-'));
  setElanousConfigDir(root);
  const oldLog = console.log;
  let gateLine = '';
  console.log = (...args: unknown[]) => { gateLine = args.map(String).join(' '); };
  let gateOutput: Record<string, unknown>;
  try {
    const rc = await runGateNode(['--commit', SHA, '--version', VERSION, '--baseline-version', '0.2.18', '--json'], process.env,
      undefined, async () => ({ outcome: 'error', commit: SHA, introduced: [], preexisting: 0, fixed: 0, knownEnv: 0,
        knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 10,
        interferenceErrors: ['src/affected.test.ts > transient runtime error'], partialFailures: { failures: [], errors: ['src/affected.test.ts > transient runtime error'] } }));
    expect(rc).toBe(2);
    gateOutput = JSON.parse(gateLine) as Record<string, unknown>;
    expect(gateOutput).toMatchObject({ outcome: 'error', interferenceErrors: ['src/affected.test.ts > transient runtime error'],
      autoheal: { cause: 'interference', action: 'partial-resume' } });
  } finally { console.log = oldLog; }
  const saved = writeFailedRun(root, 'r', JSON.stringify(gateOutput));
  const tests = ['src/affected.test.ts', 'src/untouched.test.ts'];
  gateOutput.partialSummary = { pass: 2, fail: 0, errors: 0, ran: 2, files: 2 };
  gateOutput.partialFailures = { failures: [], errors: [] };
  writeCompletedShardReceipts(root, tests);
  const snapshotDir = `${saved.statePath}.graph`;
  mkdirSync(snapshotDir, { recursive: true });
  copyFileSync(join(releaseGraphDir, 'release-loop.yaml'), join(snapshotDir, 'graph.yaml'));
  copyFileSync(join(releaseGraphDir, 'recipes.yaml'), join(snapshotDir, 'recipes.yaml'));
  const runState = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { input: Record<string, unknown>; path: string[]; nodes: Array<Record<string, unknown>>; executed: number };
  runState.input.commit = SHA;
  runState.input.baselineVersion = '0.2.18';
  runState.input.previousVersion = '0.2.18';
  // Source: release-loop.yaml enters at traffic-prep and routes pre-gate-join through cloud approval/join and pod reuse before gate.
  runState.path = ['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate'];
  runState.nodes = runState.path.map((nodeId) => ({ nodeId, ok: nodeId !== 'gate', exit: nodeId === 'gate' ? 2 : 0, executed: true,
    output: nodeId === 'cut-branch' ? JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` })
      : nodeId === 'cutoff' ? JSON.stringify({ baseline: { sha: 'b'.repeat(40) }, cutoff: { sha: SHA } })
        : nodeId === 'gate' ? JSON.stringify(gateOutput)
        : JSON.stringify({ outcome: nodeId === 'pod-reuse-prep' ? 'skip' : 'ok' }) }));
  runState.executed = runState.nodes.length;
  writeFileSync(saved.statePath, JSON.stringify(runState));
  mkdirSync(join(root, 'release', '0.2.18'), { recursive: true });
  writeFileSync(join(root, 'release', '0.2.18', 'release.json'), JSON.stringify({ sourceCommit: SHA }));
  try {
    const swept: Array<readonly string[] | undefined> = [];
    const runner: GateRunner = {
      command: async () => ({ rc: 0, output: '' }), localCommand: async () => ({ rc: 0, output: '' }),
      sweep: async (_tree, _logDir, _pod, only) => { swept.push(only); return { rc: 0, output: '1 pass\n0 fail\n0 errors\nRan 1 tests across 1 files.\n' }; },
      add: async () => {}, remove: async () => {}, snapshot: async () => {}, removeSnapshot: async () => {},
    };
    let gateResult: Record<string, unknown> | undefined;
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      macrophageInventory: () => [],
      gateTestsAtCommit: () => tests, closureTree: () => ({ files: tests }) as never,
      runBash: async (_body, runOptions) => {
        const contextPath = runOptions.env?.ELANOUS_GRAPH_CONTEXT;
        const context = contextPath ? JSON.parse(readFileSync(contextPath, 'utf8')) as { nodeId?: string } : undefined;
        if (context?.nodeId === 'gate') {
          const old = console.log;
          let line = '';
          console.log = (...args: unknown[]) => { line = args.map(String).join(' '); };
          try {
            const rc = await runGateNode(['--json'], runOptions.env!, runner);
            gateResult = JSON.parse(line) as Record<string, unknown>;
            return { exitCode: rc, stdout: line, stderr: '' };
          } finally { console.log = old; }
        }
        return { exitCode: 0, stdout: '{"outcome":"ok"}', stderr: '' };
      } });
    expect(resumed.partial).toMatchObject({ requested: true, applied: true, files: 1, priorCommit: SHA });
    expect(JSON.parse(readFileSync(join(root, 'release', VERSION, 'gate-partial.json'), 'utf8')))
      .toMatchObject({ kind: 'recheck', forCommit: SHA, files: ['src/affected.test.ts'], stalledFiles: ['src/affected.test.ts'] });
    expect(swept).toEqual([['src/affected.test.ts']]);
    expect(gateResult).toMatchObject({ outcome: 'ok', partial: { priorCommit: SHA, files: 1 } });
    const finalGate = resumed.state.nodes.find((node) => node.nodeId === 'gate');
    expect(finalGate).toMatchObject({ ok: true, exit: 0 });
    expect(JSON.parse(String(finalGate?.output))).toMatchObject({ outcome: 'ok', partial: { priorCommit: SHA, files: 1 } });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('load-flaky autoheal without explicit interference evidence falls back instead of partial recheck', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-load-flaky-recheck-'));
  setElanousConfigDir(root);
  const oldLog = console.log;
  let gateLine = '';
  console.log = (...args: unknown[]) => { gateLine = args.map(String).join(' '); };
  let gateOutput: Record<string, unknown>;
  try {
    const rc = await runGateNode(['--commit', SHA, '--version', VERSION, '--baseline-version', '0.2.18', '--json'], process.env,
      undefined, async () => ({ outcome: 'error', commit: SHA, introduced: [], preexisting: 0, fixed: 0, knownEnv: 0,
        knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 10,
        loadFlaky: ['src/affected.test.ts > timed out'], partialFailures: { failures: [], errors: ['src/affected.test.ts > timed out'] } }));
    expect(rc).toBe(2);
    gateOutput = JSON.parse(gateLine) as Record<string, unknown>;
    expect(gateOutput).toMatchObject({ outcome: 'error', loadFlaky: ['src/affected.test.ts > timed out'],
      autoheal: { cause: 'interference', action: 'partial-resume' } });
  } finally { console.log = oldLog; }
  const saved = writeFailedRun(root, 'r', JSON.stringify(gateOutput));
  const snapshotDir = `${saved.statePath}.graph`;
  mkdirSync(snapshotDir, { recursive: true });
  copyFileSync(join(releaseGraphDir, 'release-loop.yaml'), join(snapshotDir, 'graph.yaml'));
  copyFileSync(join(releaseGraphDir, 'recipes.yaml'), join(snapshotDir, 'recipes.yaml'));
  const runState = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { input: Record<string, unknown>; path: string[]; nodes: Array<Record<string, unknown>>; executed: number };
  runState.input.commit = SHA;
  runState.input.baselineVersion = '0.2.18';
  runState.input.previousVersion = '0.2.18';
  // Source: the current graph enters at traffic-prep and adds readiness-countdown before traffic-cut-start.
  runState.path = ['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start', 'cutoff', 'pre-gate-join', 'gate'];
  runState.nodes = runState.path.map((nodeId) => ({ nodeId, ok: nodeId !== 'gate', exit: nodeId === 'gate' ? 2 : 0, executed: true,
    output: nodeId === 'cut-branch' ? JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` })
      : nodeId === 'gate' ? JSON.stringify(gateOutput) : JSON.stringify({ outcome: 'ok' }) }));
  runState.executed = runState.nodes.length;
  writeFileSync(saved.statePath, JSON.stringify(runState));
  mkdirSync(join(root, 'release', '0.2.18'), { recursive: true });
  writeFileSync(join(root, 'release', '0.2.18', 'release.json'), JSON.stringify({ sourceCommit: SHA }));
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true });
    expect(plan.partial).toMatchObject({ requested: true, applied: false });
    expect(existsSync(join(root, 'release', VERSION, 'gate-partial.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume preflight matches owned docs and prepared paths by realpath while rejecting another worktree', async () => {
  const run = async (wrongListedWorktree = false) => {
    const root = mkdtempSync(join(tmpdir(), 'release-resume-realpath-'));
    setElanousConfigDir(root);
    const saved = writeFailedRun(root);
    const commandRoot = createPreflightCommandRoot(root);
    const branch = `release-docs/${VERSION}`;
    const tree = join(root, 'docs-tree'); mkdirSync(tree);
    const receiptTree = join(root, 'docs-tree-alias'); symlinkSync(tree, receiptTree, 'dir');
    const listedPath = realpathSync(tree);
    const listed = wrongListedWorktree ? join(root, 'other-tree') : listedPath;
    if (wrongListedWorktree) mkdirSync(listed);
    const prepared = join(root, 'release', VERSION, 'prepared');
    mkdirSync(prepared, { recursive: true });
    writeFileSync(join(prepared, 'release.json'), JSON.stringify({ version: VERSION, sourceCommit: SHA }));
    const preparedAlias = join(root, 'prepared-alias'); symlinkSync(prepared, preparedAlias, 'dir');
    const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { nodes: Array<Record<string, unknown>> };
    // Source: prepare is already present in the current saved graph path; update its receipt instead of appending a duplicate.
    const prepareRecord = state.nodes.find((record) => record.nodeId === 'prepare')!;
    prepareRecord.ok = true;
    prepareRecord.output = JSON.stringify({ outcome: 'ok', out: preparedAlias, commit: SHA });
    state.nodes.push(
      { nodeId: 'docs', ok: true, output: JSON.stringify({ outcome: 'ok', branch, worktree: receiptTree, artifactOwner: { runId: 'r', attempt: 0 } }) },
    );
    writeFileSync(saved.statePath, JSON.stringify(state));
    writeFileSync(join(root, 'release', VERSION, 'docs-branch-owner.json'), JSON.stringify({
      owner: { runId: 'r', attempt: 0 }, branch, worktree: receiptTree, outcome: 'built',
    }));
    const git = (args: string[]) => {
      if (args[0] === 'show-ref' && args.at(-1) === `refs/heads/${branch}`) return SHA;
      if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${listed}\nbranch refs/heads/${branch}\n`;
      if (args[0] === 'ls-remote' && args.at(-1) === `refs/heads/${branch}`) return `${SHA}\trefs/heads/${branch}`;
      return gitStub(args);
    };
    try {
      return await planResumeReleaseRun({ runId: 'r', from: 'tui', commandRoot }, { root, git });
    } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  };

  const plan = await run();
  expect(plan.preflight).toBe('passed');
  await expect(run(true)).rejects.toThrow('docs branch/worktree is outside');
});

test('resume preflight rejects each environment/artifact mismatch before graph or attempt/state writes', async () => {
  const cases: Array<{ name: string; expected: string; prepare: (root: string) => { commandRoot: string; git?: (args: string[]) => string; isAncestor?: () => boolean } }> = [
    { name: 'traffic file', expected: 'traffic file is missing or not writable', prepare: (root) => ({ commandRoot: createPreflightCommandRoot(root) }) },
    { name: 'prepared ownership', prepare: (root) => {
      mkdirSync(join(root, 'release', VERSION, 'prepared'), { recursive: true });
      writeFileSync(join(root, 'release', VERSION, 'prepared', 'release.json'), JSON.stringify({ version: VERSION, sourceCommit: SHA }));
      return { commandRoot: createPreflightCommandRoot(root) };
    }, expected: 'prepared artifact is outside' },
    { name: 'docs branch ownership', expected: 'docs branch/worktree is outside', prepare: (root) => ({ commandRoot: createPreflightCommandRoot(root), git: (args) => {
      if (args[0] === 'ls-remote' && args.at(-1) === `refs/heads/release-docs/${VERSION}`) return `${SHA}\trefs/heads/release-docs/${VERSION}`;
      return gitStub(args);
    } }) },
    { name: 'docs remote tip moved after pushed receipt', expected: 'docs branch tip differs', prepare: (root) => {
      const branch = `release-docs/${VERSION}`;
      const tree = join(root, 'docs-tree'); mkdirSync(tree);
      const statePath = join(root, 'graph-runs', 'release-loop', 'r.json');
      const state = JSON.parse(readFileSync(statePath, 'utf8')) as { nodes: Array<Record<string, unknown>> };
      state.nodes.push({ nodeId: 'docs', ok: true, output: JSON.stringify({ outcome: 'ok', branch, worktree: tree,
        artifactOwner: { runId: 'r', attempt: 0 } }) });
      writeFileSync(statePath, JSON.stringify(state));
      const releaseDir = join(root, 'release', VERSION);
      mkdirSync(releaseDir, { recursive: true });
      writeFileSync(join(releaseDir, 'docs-branch-owner.json'), JSON.stringify({
        owner: { runId: 'r', attempt: 0 }, branch, worktree: tree, outcome: 'pushed', head: SHA,
      }));
      return { commandRoot: createPreflightCommandRoot(root), git: (args) => {
        if (args[0] === 'show-ref' && args.at(-1) === `refs/heads/${branch}`) return SHA;
        if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${tree}\nbranch refs/heads/${branch}\n`;
        if (args[0] === 'ls-remote' && args.at(-1) === `refs/heads/${branch}`) return `${'b'.repeat(40)}\trefs/heads/${branch}`;
        return gitStub(args);
      } };
    } },
    { name: 'release tip ownership', expected: 'does not descend from the recorded release commit', prepare: (root) => ({ commandRoot: createPreflightCommandRoot(root), git: (args) => args[0] === 'ls-remote'
      ? `${'b'.repeat(40)}\trefs/heads/release/${VERSION}` : gitStub(args), isAncestor: () => false }) },
    { name: 'root and PWA dependencies', expected: 'release resume dependencies missing', prepare: (root) => {
      const commandRoot = join(root, 'checkout'); mkdirSync(commandRoot);
      installReleaseRecipes(commandRoot);
      mkdirSync(join(commandRoot, 'node_modules'));
      return { commandRoot, git: (args) => args[0] === 'rev-parse' ? SHA : args[0] === 'ls-remote' ? gitStub(args) : '' };
    } },
  ];
  for (const item of cases) {
    const root = mkdtempSync(join(tmpdir(), 'resume-wide-preflight-'));
    setElanousConfigDir(root);
    const saved = writeFailedRun(root);
    let graphCalls = 0;
    const extra = item.prepare(root);
    const stateAfterFixtureSetup = readFileSync(saved.statePath, 'utf8');
    const deps: NonNullable<Parameters<typeof resumeReleaseRun>[1]> = {
      root, git: gitStub, ...extra, graph: async () => { graphCalls++; return { status: 'done' } as never; },
    };
    try {
      if (item.name === 'traffic file') deps.trafficFile = join(root, 'missing-traffic.json');
      await expect(planResumeReleaseRun({ runId: 'r', from: 'tui', partial: false,
        commandRoot: extra.commandRoot }, deps)).rejects.toThrow(item.expected);
      await expect(resumeReleaseRun({ runId: 'r', from: 'tui', partial: false,
        commandRoot: extra.commandRoot }, deps).then(() => 'passed', (error) => String(error)))
        .resolves.toContain(item.expected);
      expect(graphCalls).toBe(0);
      expect(readFileSync(saved.statePath, 'utf8')).toBe(stateAfterFixtureSetup);
      expect(existsSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'))).toBe(false);
    } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  }
});

test('resume refuses to cross a rejected publish approval after an appended cut, before dry-run or mutation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-rejected-approval-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const state = JSON.parse(saved.original) as Record<string, any>;
  const decidedAt = '2026-10-26T07:00:00.000Z';
  state.path = ['version-release', 'gate', 'auto-approve', 'approve-publish', 'failed'];
  state.nodes = [
    { nodeId: 'version-release', ok: true, exit: 0, executed: true,
      output: JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` }) },
    { nodeId: 'gate', ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' },
    { nodeId: 'auto-approve', ok: false, exit: 1, executed: true, output: '{"outcome":"fail"}' },
    { nodeId: 'approve-publish', ok: false, exit: 1, executed: true, decidedAt },
    { nodeId: 'failed', ok: true, exit: 0, executed: false },
  ];
  state.executed = 4;
  writeFileSync(saved.statePath, JSON.stringify(state));
  writeFileSync(`${saved.statePath}.4.decision.json`, JSON.stringify({
    nodeId: 'approve-publish', decision: 'rejected', decidedAt,
  }));
  const appended = 'b'.repeat(40);
  const git = (args: string[]) => {
    if (args[0] === 'ls-remote') return `${appended}\trefs/heads/release/${VERSION}`;
    if (args[0] === 'rev-parse') return appended;
    return '';
  };
  let graphCalls = 0;
  const deps = { root, git, isAncestor: () => true, repo: process.cwd() };
  try {
    await expect(planResumeReleaseRun({ runId: 'r', from: 'gate', partial: false }, deps))
      .rejects.toThrow('cannot restart across an approval decision');
    await expect(resumeReleaseRun({ runId: 'r', from: 'gate', partial: false }, {
      ...deps, graph: async () => { graphCalls++; throw new Error('graph should not run'); },
    })).rejects.toThrow('cannot restart across an approval decision');
    expect(readFileSync(saved.statePath, 'utf8')).toBe(JSON.stringify(state));
    expect(readdirSync(join(root, 'graph-runs', 'release-loop')).some((name) => name.includes('.before-tip-'))).toBe(false);
    expect(graphCalls).toBe(0);
    expect(existsSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume dry-run marks an explicit no-partial gate restart as a full gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-run-full-gate-'));
  setElanousConfigDir(root);
  writeFailedRun(root);
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate', partial: false }, { root, git: gitStub });
    expect(plan.gatePlan).toEqual({ mode: 'full', reason: 'partial recheck disabled' });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume dry-run on a moved cut reports the fail-closed full-gate fallback without writing a partial plan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-run-moved-tip-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const moved = 'b'.repeat(40), gitCalls: string[] = [];
  const git = (args: string[]) => {
    gitCalls.push(args[0]!);
    if (args[0] === 'ls-remote') return `${moved}\trefs/heads/release/${VERSION}`;
    if (args[0] === 'rev-parse') return moved;
    return '';
  };
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git, isAncestor: () => true });
    expect(plan.tip).toMatchObject({ changed: true, from: SHA, to: moved });
    expect(plan.partial).toMatchObject({ requested: true, applied: false, auto: true });
    expect(plan.gatePlan).toMatchObject({ mode: 'full', reason: expect.stringContaining('no complete gate record') });
    expect(readFileSync(saved.statePath, 'utf8')).toBe(saved.original);
    expect(readdirSync(join(root, 'graph-runs', 'release-loop'))).toEqual(['r.json']);
    expect(gitCalls).not.toContain('fetch');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-RESUME-STALLED-ONLY: moved-tip resume refuses partial reuse when a formal receipt set is incomplete', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-moved-stall-receipts-'));
  setElanousConfigDir(root);
  const moved = 'b'.repeat(40);
  await sigtermActualGate(root);
  const head40 = readFileSync(join(root, 'fixture-head'), 'utf8').trim();
  const receiptDir = join(root, 'release', VERSION, 'gate-logs', 'cut', 'receipts');
  const { readGateShardManifest } = await import('./gate-shard-receipts.js');
  const completed = readGateShardManifest(receiptDir, 'pod-0')!;
  const stalled = readGateShardManifest(receiptDir, 'pod-1')!;
  expect(completed.status).toBe('complete');
  expect(stalled.status).toBe('unmeasured');
  writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: head40,
    stalledShards: [{ shard: 1, files: stalled.files, reason: 'job-failed' }],
    partialSummary: { pass: 1, fail: 0, errors: 0, ran: 1, files: 1 },
    partialFailures: { failures: [], errors: [] }, preservedShardCount: 1 }), head40);
  const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'release-loop', 'r.json'), 'utf8')) as { input: Record<string, unknown> };
  state.input.gatePodPool = 'pool-test';
  writeFileSync(join(root, 'graph-runs', 'release-loop', 'r.json'), JSON.stringify(state));
  const git = (args: string[]) => args[0] === 'ls-remote' ? `${moved}\trefs/heads/release/${VERSION}`
    : args[0] === 'rev-parse' ? moved : args[0] === 'diff' ? 'src/changed.test.ts\n' : '';
  try {
    const resumed = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git, isAncestor: () => true,
      gateTestsAtCommit: () => [...completed.files, ...stalled.files],
      closureTree: () => ({ files: ['src/complete.test.ts', 'src/stalled.test.ts', 'src/changed.test.ts',
        'src/other-1.test.ts', 'src/other-2.test.ts'] }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: false, auto: true,
      reason: expect.stringContaining('receipt') });
    expect(resumed.gatePlan).toMatchObject({ mode: 'full' });
    expect(resumed.tip).toMatchObject({ changed: true, from: head40, to: moved });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('RELEASE-GATE-POD-RADIUS-REUSE: production resume plan trusts complete receipts, reruns only import-radius shard, and rejects tampering', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-formal-radius-'));
  setElanousConfigDir(root);
  const moved = 'b'.repeat(40), tests = ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts'];
  const gateOutput = JSON.stringify({ outcome: 'error', commit: SHA, partialFailures: { failures: [], errors: [] } });
  const saved = writeFailedRun(root, 'r', gateOutput);
  const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { input: Record<string, unknown> };
  state.input.gatePodPool = 'pool-test';
  writeFileSync(saved.statePath, JSON.stringify(state));
  const releaseDir = join(root, 'release', VERSION);
  const cutLogs = join(releaseDir, 'gate-logs', 'cut');
  const receiptRoot = join(cutLogs, 'receipts');
  const fingerprint = gateEnvFingerprint(process.env), imageDigest = `sha256:${'c'.repeat(64)}`;
  const lockfileHash = '9'.repeat(64);
  const runtimeIdentity = { bunVersion: '1.4.2', platform: 'linux', architecture: 'x64', envFingerprint: fingerprint, baseImageDigest: 'sha256:' + 'a'.repeat(64) };
  const shards = tests.map((file, index) => ({ id: `pod-${index}`, files: [file] }));
  const testedHashesByShard = Object.fromEntries(shards.map((shard) => [shard.id, Object.fromEntries(shard.files.map((file) => [file, 'a'.repeat(64)]))]));
  mkdirSync(cutLogs, { recursive: true });
  writeFileSync(join(releaseDir, 'gate-failures.json'), JSON.stringify({ commit: SHA, failures: [], errors: [] }));
  writeFileSync(join(cutLogs, 'shards.json'), JSON.stringify({ v: 1, version: VERSION, updatedAt: new Date().toISOString(),
    shards: shards.map((shard) => ({ id: shard.id, state: 'done', host: 'aws2' })) }));
  for (const shard of shards) {
    writeFileSync(join(cutLogs, `${shard.id}.json`), JSON.stringify({ commit: SHA, files: shard.files, imageDigest }));
    saveGateShardResult(receiptRoot, { receipt: { ...shard, version: VERSION, graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000, head40: SHA, base40: 'b'.repeat(40), host: 'aws2',
      envKey: gateShardRuntimeIdentityKey(runtimeIdentity, lockfileHash)!, envFingerprint: fingerprint, imageDigest, lockfileHash, runtimeIdentity,
      testedFileHashes: Object.fromEntries(shard.files.map((file) => [file, 'a'.repeat(64)])),
      executions: [{ branch: '', attemptId: `attempt-${shard.id}`, host: 'aws2', imageDigest, runtimeIdentity }], status: 'complete', failureIds: [], errorIds: [],
      evidencePath: 'pending', evidenceSha256: '0'.repeat(64), measuredAt: new Date().toISOString(), attempt: 1 },
      runs: [{ output: `${shard.files.length} pass`, rc: 0, pass: shard.files.length, fail: 0, errors: 0,
        ran: shard.files.length, files: shard.files.length, passedIds: shard.files.map((file) => `${file} > passes`) }] });
  }
  const git = (args: string[]) => args[0] === 'ls-remote' ? `${moved}\trefs/heads/release/${VERSION}`
    : args[0] === 'rev-parse' ? moved : args[0] === 'diff' ? 'src/shared.ts\n' : '';
  const deps = { root, git, isAncestor: () => true, gateTestsAtCommit: () => tests, gateGraphPinsAtCommit: () => ({ graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64) }), gateShardRecipeAtCommit: () => ({ graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000 }),
    gateExecutionIdentityAtPool: () => ({ ...runtimeIdentity, imageDigest }), gateLockHashAtCommit: () => lockfileHash,
    closureTree: () => ({ files: [...tests, 'src/shared.ts'], preload: [],
      read: (path: string) => path === 'src/a.test.ts' ? "import './shared.ts';" : path === 'src/shared.ts' ? 'export const value = 1;' : '' }) };
  try {
    const planned = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, deps);
    expect(planned.partial).toMatchObject({ requested: true, applied: true, plannedFiles: ['src/a.test.ts'], priorCommit: SHA });
    expect(planned.gatePlan).toEqual({ mode: 'partial' });
    const crossPoolReceipts = shards.map((shard) => JSON.parse(readFileSync(join(receiptRoot, `${shard.id}.receipt.json`), 'utf8')) as import('./gate-shard-dispatch.js').GateShardReceipt);
    const currentIdentity = { imageDigest, ...runtimeIdentity };
    expect(crossPoolReceipts.map((receipt) => gateReceiptReuseKey(receipt, VERSION, SHA, fingerprint, imageDigest,
      currentIdentity, { graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64), graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000 }).envKey))
      .toEqual(tests.map(() => gateShardRuntimeIdentityKey(runtimeIdentity, lockfileHash)!));
    const unrelatedCommit = 'd'.repeat(40);
    const allReusable = planGateShardDispatch({ head40: unrelatedCommit, base40: 'b'.repeat(40), shards, receipts: crossPoolReceipts,
      hosts: [{ id: 'msb1', platform: 'linux', available: true, reserved: false }], graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000, environmentIdentity: currentIdentity, lockfileHash, testedFileHashesByShard: testedHashesByShard, radiusUnchangedShardIds: ['pod-0', 'pod-1', 'pod-2'] });
    expect(allReusable.filter((action) => action.kind === 'reuse')).toHaveLength(3);
    const dispatched = planGateShardDispatch({ head40: unrelatedCommit, base40: 'b'.repeat(40), shards, receipts: crossPoolReceipts,
      invalidatedShardIds: ['pod-0'], radiusUnchangedShardIds: ['pod-1', 'pod-2'], hosts: [{ id: 'msb1', platform: 'linux', available: true, reserved: false }], graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000, environmentIdentity: currentIdentity, lockfileHash, testedFileHashesByShard: testedHashesByShard });
    if (planned.partial?.requested !== true || planned.partial.applied !== true) throw new Error('expected an applied partial plan');
    const changedFiles = planned.partial.plannedFiles;
    const rerunShardIds = dispatched.filter((action) => action.kind === 'run' && action.files.some((file) => changedFiles.includes(file)));
    const reusedShardIds = dispatched.filter((action) => action.kind === 'reuse' && !action.files.some((file) => changedFiles.includes(file)));
    expect(rerunShardIds.map((action) => action.shardId)).toEqual(['pod-0']);
    expect(reusedShardIds.map((action) => action.shardId)).toEqual(['pod-1', 'pod-2']);
    expect(reusedShardIds).toHaveLength(2);
    const environmentDrift = planGateShardDispatch({ head40: unrelatedCommit, base40: 'b'.repeat(40), shards, receipts: crossPoolReceipts,
      hosts: [{ id: 'msb1', platform: 'linux', available: true, reserved: false }], graphEntry: 'gate-entry-v1',
      recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000, environmentIdentity: { ...currentIdentity, bunVersion: '1.4.3' }, lockfileHash, testedFileHashesByShard: testedHashesByShard, radiusUnchangedShardIds: ['pod-0', 'pod-1', 'pod-2'] });
    expect(environmentDrift.map((action) => action.kind)).toEqual(['run', 'run', 'run']);
    expect(environmentDrift.map((action) => action.kind === 'run' ? action.reason : '')).toEqual(tests.map(() => 'environment-bunVersion-mismatch'));
    const recipeDrift = planGateShardDispatch({ head40: unrelatedCommit, base40: 'b'.repeat(40), shards, receipts: crossPoolReceipts,
      hosts: [{ id: 'msb1', platform: 'linux', available: true, reserved: false }], graphEntry: 'gate-entry-v1',
      recipeCommand: 'bun scripts/release-loop/gate-node.ts --json --strict', recipeTimeoutMs: 14400000, environmentIdentity: currentIdentity, lockfileHash, testedFileHashesByShard: testedHashesByShard,
      radiusUnchangedShardIds: ['pod-0', 'pod-1', 'pod-2'] });
    expect(recipeDrift.map((action) => action.kind)).toEqual(['run', 'run', 'run']);
    expect(recipeDrift.map((action) => action.kind === 'run' ? action.reason : '')).toEqual(tests.map(() => 'recipe-command-mismatch')); // 2/3 aws2→msb1 receipts reused; only the changed import-radius shard reruns.
    const damagedReceipt = crossPoolReceipts[2]!;
    const payloadPath = join(receiptRoot, damagedReceipt.evidencePath);
    writeFileSync(payloadPath, `${readFileSync(payloadPath, 'utf8')}corrupt`);
    const sim = parseYaml(readFileSync(join(import.meta.dir, '../../scenarios/ux-sim/gate-shard-receipt-payload-corrupt.yaml'), 'utf8')) as {
      cases: Array<{ id: string; expect: { invalidatedShardIds: string[]; invalidatedFiles: string[]; remeasureFiles: string[]; reusableShardIds: string[] } }>;
    };
    const simCase = sim.cases.find((item) => item.id === 'one-payload-corrupt')!;
    const inspected = inspectGateShardReceipts(receiptRoot, { version: VERSION, commit: SHA, base40: 'b'.repeat(40),
      envFingerprint: fingerprint, runtimeIdentity, lockHash: lockfileHash,
      graphPins: { graphSha: '1'.repeat(64), recipeSha: '2'.repeat(64) },
      graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14400000,
      shards: shards.map((shard) => ({ id: shard.id, files: shard.files })), tests });
    expect(inspected).toMatchObject({ kind: 'valid', invalidatedShardIds: simCase.expect.invalidatedShardIds,
      invalidatedFiles: simCase.expect.invalidatedFiles });
    if (inspected.kind === 'valid') expect(inspected.receipts.map((item) => item.id)).toEqual(simCase.expect.reusableShardIds);
    const damaged = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, deps);
    expect(damaged.partial).toMatchObject({ requested: true, applied: true, plannedFiles: simCase.expect.remeasureFiles,
      invalidatedShardIds: simCase.expect.invalidatedShardIds });
    expect(damaged.gatePlan).toEqual({ mode: 'partial' });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-RESUME-STALLED-ONLY: moved tip falls back to full gate when a shard receipt baseline differs from cutoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-moved-stall-baseline-'));
  setElanousConfigDir(root);
  const moved = 'b'.repeat(40);
  writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: SHA,
    stalledShards: [{ shard: 1, files: ['src/stalled.test.ts'], reason: 'job-failed' }],
    partialSummary: { pass: 1, fail: 0, errors: 0, ran: 1, files: 1 },
    partialFailures: { failures: [], errors: [] }, preservedShardCount: 1 }));
  const statePath = join(root, 'graph-runs', 'release-loop', 'r.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8')) as { input: Record<string, unknown>; nodes: Array<{ nodeId: string; output?: string }> };
  state.input.gatePodPool = 'pool-test';
  const cutoff = state.nodes.find((node) => node.nodeId === 'cutoff')!;
  cutoff.output = JSON.stringify({ baseline: { sha: 'd'.repeat(40) }, cutoff: { sha: SHA } });
  writeFileSync(statePath, JSON.stringify(state));
  writeInterruptedShardReceipts(root);
  const git = (args: string[]) => args[0] === 'ls-remote' ? `${moved}\trefs/heads/release/${VERSION}`
    : args[0] === 'rev-parse' ? moved : args[0] === 'diff' ? 'src/changed.test.ts\n' : '';
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git, isAncestor: () => true,
      gateTestsAtCommit: () => ['src/complete.test.ts', 'src/stalled.test.ts'],
      closureTree: () => ({ files: ['src/complete.test.ts', 'src/stalled.test.ts', 'src/changed.test.ts'] }) as never });
    expect(plan.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('baseline differs from saved cutoff') });
    expect(plan.gatePlan.mode).toBe('full');
    expect(existsSync(join(root, 'release', VERSION, 'gate-partial.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-RESUME-STALLED-ONLY: moved tip falls back to full gate when a shard receipt fingerprint differs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-moved-stall-fingerprint-'));
  setElanousConfigDir(root);
  const moved = 'b'.repeat(40);
  writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: SHA,
    stalledShards: [{ shard: 1, files: ['src/stalled.test.ts'], reason: 'job-failed' }],
    partialSummary: { pass: 1, fail: 0, errors: 0, ran: 1, files: 1 },
    partialFailures: { failures: [], errors: [] }, preservedShardCount: 1 }));
  const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'release-loop', 'r.json'), 'utf8')) as { input: Record<string, unknown> };
  state.input.gatePodPool = 'pool-test';
  writeFileSync(join(root, 'graph-runs', 'release-loop', 'r.json'), JSON.stringify(state));
  writeInterruptedShardReceipts(root, 'f'.repeat(64));
  const git = (args: string[]) => args[0] === 'ls-remote' ? `${moved}\trefs/heads/release/${VERSION}`
    : args[0] === 'rev-parse' ? moved : args[0] === 'diff' ? 'src/changed.test.ts\n' : '';
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git, isAncestor: () => true,
      gateTestsAtCommit: () => ['src/complete.test.ts', 'src/stalled.test.ts'],
      closureTree: () => ({ files: ['src/complete.test.ts', 'src/stalled.test.ts', 'src/changed.test.ts',
        'src/other-1.test.ts', 'src/other-2.test.ts'] }) as never });
    expect(plan.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('identity mismatch') });
    expect(plan.gatePlan.mode).toBe('full');
    expect(existsSync(join(root, 'release', VERSION, 'gate-partial.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-GATE-RADIUS-POD-IMAGE: missing or mismatched Pod shard digests force a full resume gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-pod-image-missing-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const state = JSON.parse(saved.original) as { input: { gatePodPool?: string } };
  state.input.gatePodPool = 'pool-msb1';
  writeFileSync(saved.statePath, JSON.stringify(state));
  const moved = 'b'.repeat(40);
  const git = (args: string[]) => args[0] === 'ls-remote' ? `${moved}\trefs/heads/release/${VERSION}`
    : args[0] === 'rev-parse' ? moved : args[0] === 'diff' ? 'src/x.test.ts\n' : '';
  const releaseDir = join(root, 'release', VERSION);
  mkdirSync(releaseDir, { recursive: true });
  writeFileSync(join(releaseDir, 'gate-failures.json'), JSON.stringify({ commit: SHA, failures: [], errors: [] }));
  try {
    const commandRoot = createPreflightCommandRoot(root);
    const deps = { root, git, isAncestor: () => true,
      closureTree: () => ({ files: ['src/x.test.ts', 'src/y.test.ts'] }) as never };
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate', commandRoot }, deps);
    expect(plan.gatePlan).toEqual({ mode: 'full', reason: 'executed-pod-image-digest-missing' });
    expect(existsSync(partialPlanPath(root, VERSION))).toBe(false);
    const cut = join(releaseDir, 'gate-logs', 'cut');
    mkdirSync(cut, { recursive: true });
    writeFileSync(join(cut, 'pod-0.json'), JSON.stringify({ commit: SHA, imageDigest: `sha256:${'e'.repeat(64)}` }));
    writeFileSync(join(cut, 'pod-1.json'), JSON.stringify({ commit: SHA, imageDigest: `sha256:${'f'.repeat(64)}` }));
    const mismatched = await planResumeReleaseRun({ runId: 'r', from: 'gate', commandRoot }, deps);
    expect(mismatched.gatePlan).toEqual({ mode: 'full', reason: 'executed-pod-image-digest-mismatch' });
    expect(existsSync(partialPlanPath(root, VERSION))).toBe(false);
    delete state.input.gatePodPool;
    writeFileSync(saved.statePath, JSON.stringify(state));
    writeFileSync(join(cut, 'pod-0.json'), JSON.stringify({ commit: SHA }));
    const hostPlan = await planResumeReleaseRun({ runId: 'r', from: 'gate', commandRoot }, deps);
    expect(hostPlan.gatePlan).toEqual({ mode: 'partial' });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('simulated --cut-commit run plans same-run resume without looking up a release branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-cut-commit-sim-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const state = JSON.parse(saved.original) as { input: { branchCut: boolean; cutCommit?: string }; nodes: Array<{ nodeId: string; output?: string }> };
  state.input.branchCut = false;
  state.input.cutCommit = SHA;
  const versionRelease = state.nodes.find((node) => node.nodeId === 'version-release')!;
  versionRelease.output = JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA });
  writeFileSync(saved.statePath, JSON.stringify(state));
  const commandRoot = createPreflightCommandRoot(root);
  const gitCalls: string[][] = [];
  const git = (args: string[]) => {
    gitCalls.push(args);
    if (args[0] === 'ls-remote' && args.at(-1) === `refs/heads/release/${VERSION}`) return '';
    return gitStub(args);
  };
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'tui', commandRoot }, { root, git });
    expect(plan).toMatchObject({ runId: 'r', fromNode: 'tui', tip: { from: SHA, to: SHA, changed: false } });
    expect(gitCalls.some((args) => args.includes(`refs/heads/release/${VERSION}`))).toBe(false);
    expect(existsSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('release-loop simulation resumes the same cut-commit run, skips completed nodes, and records accepted regressions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-loop-cut-commit-simulation-'));
  const checkout = join(root, 'cut-checkout');
  const remote = join(root, 'origin.git');
  mkdirSync(checkout, { recursive: true });
  mkdirSync(remote, { recursive: true });
  mkdirSync(join(checkout, 'node_modules'));
  mkdirSync(join(checkout, 'apps', 'pwa', 'node_modules'), { recursive: true });
  const graphPath = installCutCommitResumeSimulation(checkout);
  seatGit(checkout, 'init', '-q');
  seatGit(checkout, 'config', 'user.name', 'Release resume simulation');
  seatGit(checkout, 'config', 'user.email', 'release-resume-simulation@example.invalid');
  seatGit(checkout, 'add', 'graphs');
  seatGit(checkout, 'commit', '-q', '-m', 'cut simulation graph');
  const cut = seatGit(checkout, 'rev-parse', 'HEAD');
  seatGit(remote, 'init', '--bare', '-q');
  seatGit(checkout, 'remote', 'add', 'origin', remote);
  setElanousConfigDir(root);
  configureTraffic(root);
  let tuiFails = true;
  const nodeCalls: string[] = [];
  const runBash: NonNullable<NonNullable<Parameters<typeof runGraph>[1]>['deps']>['runBash'] = async (_body, runOptions) => {
    const contextPath = runOptions.env?.ELANOUS_GRAPH_CONTEXT;
    const context = contextPath ? JSON.parse(readFileSync(contextPath, 'utf8')) as { nodeId?: string } : {};
    const nodeId = String(context.nodeId ?? 'unknown');
    nodeCalls.push(nodeId);
    if (nodeId === 'tui' && tuiFails) {
      tuiFails = false;
      return { exitCode: 1, stdout: JSON.stringify({ outcome: 'fail' }), stderr: '' };
    }
    return { exitCode: 0, stdout: JSON.stringify(nodeId === 'version-release'
      ? { outcome: 'ok', version: VERSION, commit: cut }
      : { outcome: 'ok', nodeId }), stderr: '' };
  };
  try {
    const first = await runGraph(graphPath, {
      input: { version: VERSION, branchCut: false, cutCommit: cut },
      deps: { root, runBash },
    });
    expect(first.status).toBe('failed');
    expect(first.nodes.slice(0, 3).every((node) => node.ok && node.executed)).toBe(true);
    expect(nodeCalls).toEqual(['version-release', 'cutoff', 'gate', 'tui']);
    nodeCalls.length = 0;

    const issue = { id: 'R-CUT-SIM', note: 'Keep the simulated release regression accepted.' };
    const gitCalls: string[][] = [];
    const git = (args: string[]) => {
      gitCalls.push(args);
      const result = spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
      if (result.status !== 0 || result.error) throw new Error(`git ${args[0]} failed: ${result.stderr || result.error}`);
      return result.stdout.trim();
    };
    const resumed = await resumeReleaseRun({ runId: first.runId, from: 'tui', acceptedRegressions: [issue], commandRoot: checkout }, {
      root, git, runBash,
    });
    expect(resumed.state.status).toBe('done');
    expect(resumed.state.runId).toBe(first.runId);
    expect(nodeCalls).toEqual(['tui', 'known-issues']);
    expect((resumed.state.input as Record<string, unknown>).acceptedRegressions).toEqual([issue]);
    expect(gitCalls.some((args) => args.includes(`refs/heads/release/${VERSION}`))).toBe(false);
    expect(resumed.tip).toMatchObject({ branch: 'cut-commit', from: cut, to: cut, changed: false });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('RLA-REHEARSAL-INCIDENT-GRAPH sim: graph-run cloud boundary persists and the release resume CLI continues the same run', async () => {
  const scenarioPath = join(import.meta.dir, '../../scenarios/ux-sim/rla-rehearsal-cloud-resume-sim.yaml');
  const scenario = parseYaml(await Bun.file(scenarioPath).text()) as {
    sameRun: { processRestart: boolean; resumeCli: boolean; resumeInvocation: string };
    boundaries: { externalCloud: boolean; cloudJoinImplementation: string };
    incidents: {
      aws3PublicIpChangedWhileJoining: { instanceId: string; previousPublicIp: string; currentPublicIp: string; observedAt: string; expectedContract: string };
      workerStartReportedFailureButPidfilesAlive: { reportedFailed: number; pidfileWorkers: Array<{ id: string; pid: number }>; expectedContract: string };
    };
    cloud: { id: string; imageDigest: string; hourlyCost: number };
  };
  expect(scenario.sameRun).toEqual({ processRestart: false, resumeCli: true, resumeInvocation: 'saved-graph-cli' });
  expect(scenario.boundaries).toMatchObject({ externalCloud: true, cloudJoinImplementation: 'operational-tool-contract-input' });
  expect(scenario.incidents.aws3PublicIpChangedWhileJoining).toEqual({ instanceId: 'i-08f7e3976c47a563a',
    previousPublicIp: '3.38.148.224', currentPublicIp: '54.117.99.58', observedAt: '2026-11-08T04:01:50+09:00',
    expectedContract: 'reconnect-to-current-public-ip' });
  expect(scenario.incidents.workerStartReportedFailureButPidfilesAlive).toMatchObject({ reportedFailed: 3,
    pidfileWorkers: [{ id: 'aws3-1', pid: 86041 }, { id: 'aws3-2', pid: 86043 }, { id: 'aws3-3', pid: 86045 }],
    expectedContract: 'classify-from-live-pidfile-evidence' });

  const root = mkdtempSync(join(tmpdir(), 'rla-rehearsal-cloud-resume-cli-'));
  setElanousConfigDir(root);
  const commandRoot = createPreflightCommandRoot(root);
  const graphDir = join(commandRoot, 'graphs', 'release');
  mkdirSync(graphDir, { recursive: true });
  const graphPath = join(graphDir, 'release-loop.yaml');
  writeFileSync(graphPath, [
    'graph_id: release-loop', 'version: 1', 'entry_node: version-release', 'terminal_nodes: [done, failed]', 'max_parallel_nodes: 1', 'nodes:',
    "  - { node_id: version-release, kind: git, recipe: 'cmd:version-release', max_visits: 1 }",
    "  - { node_id: cutoff, kind: judge, recipe: 'cmd:cutoff', max_visits: 1 }",
    "  - node_id: rla-cloud-join", "    kind: agent", "    recipe: 'cmd:cloud-join'", "    max_visits: 1",
    "    input: { host: aws3, apply: true, approvedAction: rla-cloud-join }",
    "  - { node_id: gate, kind: gate, recipe: 'cmd:gate', max_visits: 1 }",
    "  - { node_id: tui, kind: gate, recipe: 'cmd:docs', max_visits: 1 }",
    "  - { node_id: known-issues, kind: agent, recipe: 'cmd:known-issues', max_visits: 1 }",
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:',
    '  - { from: version-release, on: outcome, map: { ok: cutoff, fail: failed, error: failed } }',
    '  - { from: cutoff, on: outcome, map: { ok: rla-cloud-join, fail: failed, error: failed } }',
    '  - { from: rla-cloud-join, on: outcome, map: { ok: gate, fail: failed, error: failed } }',
    '  - { from: gate, on: outcome, map: { ok: tui, fail: failed, error: failed } }',
    '  - { from: tui, on: outcome, map: { ok: known-issues, fail: failed, error: failed } }',
    '  - { from: known-issues, on: outcome, map: { ok: done, fail: failed, error: failed } }', '',
  ].join('\n'));
  // This scenario graph deliberately has no HITL nodes. Keep its copied plugin
  // manifest aligned so the production manifest validator tests the fixture,
  // not the unrelated production release-loop HITL declaration.
  const pluginPath = join(graphDir, 'plugin.json');
  const plugin = JSON.parse(readFileSync(pluginPath, 'utf8'));
  const extension = plugin.extensions['ai.elanous'];
  extension.graphs = ['./release-loop.yaml'];
  delete extension.graphManifests['desktop-feed-publish'];
  extension.graphManifests['release-loop'].hitl = [];
  const allowedRecipes = plugin.extensions['ai.elanous'].graphManifests['release-loop'].allow.recipes as string[];
  if (!allowedRecipes.includes('cloud-join')) allowedRecipes.push('cloud-join');
  writeFileSync(pluginPath, `${JSON.stringify(plugin, null, 2)}\n`);
  writeFileSync(join(graphDir, 'recipes.yaml'), [
    "version-release: { command: 'bun scripts/release-loop/version-node.ts release --json' }",
    "cutoff: { command: 'bun scripts/release-loop/node-verdict.ts cutoff' }",
    "cloud-join: { command: 'bun scripts/release-loop/hand-response-node.ts rla-cloud-join' }",
    "gate: { command: 'bun scripts/release-loop/gate-node.ts --json' }",
    "docs: { command: 'bun scripts/release-loop/docs-node.ts --json' }",
    "known-issues: { command: 'bun scripts/release-loop/known-issues-node.ts' }", '',
  ].join('\n'));
  mkdirSync(join(commandRoot, 'src'), { recursive: true });
  writeFileSync(join(commandRoot, 'src', 'rehearsal-gate.test.ts'), "import { test, expect } from 'bun:test';\ntest('fixture gate', () => expect(true).toBe(true));\n");
  seatGit(commandRoot, 'init', '-q');
  seatGit(commandRoot, 'config', 'user.name', 'RLA rehearsal simulation');
  seatGit(commandRoot, 'config', 'user.email', 'rla-rehearsal@example.invalid');
  seatGit(commandRoot, 'add', 'graphs', 'src');
  seatGit(commandRoot, 'commit', '-q', '-m', 'rehearsal cut simulation');
  const cut = seatGit(commandRoot, 'rev-parse', 'HEAD');
  configureTraffic(root);
  mkdirSync(join(root, 'release', '0.2.18'), { recursive: true });
  writeFileSync(join(root, 'release', '0.2.18', 'release.json'), JSON.stringify({ sourceCommit: cut }));
  writeFileSync(join(root, 'release', '0.2.18', 'gate-failures.json'), JSON.stringify({ commit: cut, failures: [] }));
  const gateMirror = join(root, 'sim-cloud-gate.git');
  expect(spawnSync('git', ['init', '--bare', gateMirror], { encoding: 'utf8' }).status).toBe(0);
  expect(spawnSync('git', ['--git-dir', gateMirror, 'fetch', commandRoot,
    `${cut}:refs/elanous/gate/${cut}`], { encoding: 'utf8' }).status).toBe(0);
  const nodeCalls: string[] = [];
  const gateNodeCalls: Array<{ graphRunId: string | null; outcome: string }> = [];
  const gateRunner = createGateRunner(commandRoot, 'sim-cloud-gate', async (command, args, cwd) => {
    if (command === 'sh') return { rc: 0, output: '/home/sim-gate\n' };
    if (command === 'mktemp') return { rc: 0, output: `${mkdtempSync(join('/tmp', 'release-gate-sim-'))}\n` };
    if (command === 'git' && args[0] === '--git-dir' && args[1] === gateMirror) {
      const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
      return { rc: result.status ?? 1, output: result.stdout ?? '' };
    }
    if (command === 'git') {
      const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
      return { rc: result.status ?? 1, output: result.stdout ?? '' };
    }
    return { rc: 0, output: '' };
  });
  gateRunner.localCommand = async (command, args, cwd) => command === 'git' && args[0] === 'push'
    ? { rc: 0, output: '' }
    : (() => { const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
      return { rc: result.status ?? 1, output: result.stdout ?? '' }; })();
  gateRunner.sweep = async () => ({ rc: 0, output: '1 pass\n0 fail\nRan 1 test across 1 file.\n' });
  const fleet = createFakeCloudVm();
  let cloudBoundaryCall: { command: string; args: string[] } | undefined;
  let tuiFails = true;
  const runBash: NonNullable<NonNullable<Parameters<typeof runGraph>[1]>['deps']>['runBash'] = async (body, options) => {
    const contextPath = options.env?.ELANOUS_GRAPH_CONTEXT;
    const context = contextPath ? JSON.parse(readFileSync(contextPath, 'utf8')) as {
      nodeId?: string; input?: { cloudJoinIncidents?: typeof scenario.incidents };
    } : {};
    const nodeId = String(context.nodeId ?? 'unknown');
    nodeCalls.push(nodeId);
    if (nodeId === 'rla-cloud-join') {
      expect(body).toBe('bun scripts/release-loop/hand-response-node.ts rla-cloud-join');
      const oldLog = console.log;
      let stdout = '';
      console.log = (...args: unknown[]) => { stdout = args.map(String).join(' '); };
      try {
        const exitCode = await runHandResponseNode('rla-cloud-join', options.env!, {
          run: async (command, args) => {
            cloudBoundaryCall = { command, args };
            expect(command).toBe('zsh');
            expect(args).toEqual(['/sim/op-tools/cloud-join.sh', 'aws3']);
            const incidents = context.input?.cloudJoinIncidents;
            expect(incidents).toEqual(scenario.incidents);
            // This is the fake external cloud command boundary selected by the real hand-response node.
            fleet.createFromImage({ ...scenario.cloud, readyAfterMs: 0 });
            expect(fleet.status(scenario.cloud.id).state).toBe('ready');
            for (const _worker of incidents!.workerStartReportedFailureButPidfilesAlive.pidfileWorkers) fleet.openLease(scenario.cloud.id);
            expect(fleet.status(scenario.cloud.id).activeLeases).toBe(3);
            for (const _worker of incidents!.workerStartReportedFailureButPidfilesAlive.pidfileWorkers) fleet.closeLease(scenario.cloud.id);
            expect(fleet.stop(scenario.cloud.id)).toMatchObject({ state: 'parked', activeLeases: 0 });
            return { status: 0, stdout: '', stderr: '' };
          },
          env: { ...options.env, ELANOUS_HQ_OP_TOOLS_DIR: '/sim/op-tools' },
        });
        expect(exitCode).toBe(0);
        return { exitCode, stdout, stderr: '' };
      } finally { console.log = oldLog; }
    }
    if (nodeId === 'gate') {
      expect(body).toBe('bun scripts/release-loop/gate-node.ts --json');
      const oldLog = console.log;
      let stdout = '';
      console.log = (...args: unknown[]) => { stdout = args.map(String).join(' '); };
      try {
        const exitCode = await runGateNode(['--json'], options.env!, gateRunner);
        const result = JSON.parse(stdout) as { outcome?: string };
        const graphRunId = contextPath
          ? (JSON.parse(readFileSync(contextPath, 'utf8')) as { runId?: string }).runId ?? null : null;
        gateNodeCalls.push({ graphRunId, outcome: result.outcome ?? 'missing' });
        expect(exitCode).toBe(0);
        expect(result).toMatchObject({ outcome: 'ok' });
        return { exitCode, stdout, stderr: '' };
      } finally { console.log = oldLog; }
    }
    if (nodeId === 'tui' && tuiFails) {
      tuiFails = false;
      return { exitCode: 1, stdout: JSON.stringify({ outcome: 'fail', reason: 'simulated interrupted run before resume' }), stderr: '' };
    }
    return { exitCode: 0, stdout: JSON.stringify(nodeId === 'version-release'
      ? { outcome: 'ok', version: VERSION, commit: cut, branch: `release/${VERSION}` }
      : nodeId === 'cutoff' ? { outcome: 'ok', baseline: { sha: cut }, cutoff: { sha: cut } }
        : { outcome: 'ok', nodeId }), stderr: '' };
  };
  const resumeGit = (args: string[]) => args[0] === 'ls-remote' ? `${cut}\trefs/heads/release/${VERSION}`
    : args[0] === 'rev-parse' ? cut : '';
  const runId = 'rla-cloud-resume-run';
  const previousCwd = process.cwd();
  try {
    process.chdir(commandRoot);
    {
      const first = await runGraph(graphPath, {
        runId,
        input: { version: VERSION, previousVersion: '0.2.18', branchCut: false, cutCommit: cut,
          gateExecutor: 'host', gateRemote: 'sim-cloud-gate', gateRemoteMirror: gateMirror, cloudJoinIncidents: scenario.incidents },
        deps: { root, runBash },
      });
      expect(first.status).toBe('failed');
      expect(first.runId).toBe(runId);
      expect(first.nodes.filter((node) => node.executed).map((node) => node.nodeId)).toEqual(['version-release', 'cutoff', 'rla-cloud-join', 'gate', 'tui']);
      expect(first.nodes.find((node) => node.nodeId === 'rla-cloud-join')).toMatchObject({ ok: true, executed: true });
      expect(first.nodes.find((node) => node.nodeId === 'gate')).toMatchObject({ ok: true, executed: true });
      expect(gateNodeCalls).toEqual([{ graphRunId: runId, outcome: 'ok' }]);
      expect(cloudBoundaryCall).toEqual({ command: 'zsh', args: ['/sim/op-tools/cloud-join.sh', 'aws3'] });
      expect(fleet.events().map((event) => event.type)).toEqual([
        'create-from-image', 'ready', 'lease-opened', 'lease-opened', 'lease-opened',
        'lease-closed', 'lease-closed', 'lease-closed', 'stop',
      ]);

      const lines: string[] = [];
      const write = process.stdout.write;
      process.stdout.write = ((value: string | Uint8Array) => { lines.push(String(value).trim()); return true; }) as typeof process.stdout.write;
      try {
        process.exitCode = 0;
        const cmd = new Command();
        registerReleaseCommands(cmd, {}, {}, {}, {}, {}, {
          root,
          git: resumeGit,
          graphPath,
          runBash,
        });
        await cmd.parseAsync(['release', 'resume', '--run', runId, '--from', 'tui', '--command-root', commandRoot, '--json'], { from: 'user' });
      } finally { process.stdout.write = write; }
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ status: 'done', runId });
      expect(nodeCalls).toEqual(['version-release', 'cutoff', 'rla-cloud-join', 'gate', 'tui', 'tui', 'known-issues']);
      const persisted = JSON.parse(readFileSync(first.statePath, 'utf8')) as typeof first;
      expect(persisted.status).toBe('done');
      expect(persisted.runId).toBe(runId);
      expect(persisted.nodes.map((node) => node.nodeId)).toEqual(['version-release', 'cutoff', 'rla-cloud-join', 'gate', 'tui', 'known-issues', 'done']);
      expect(persisted.nodes.filter((node) => node.nodeId === 'rla-cloud-join')).toHaveLength(1);
    }
  } finally { process.chdir(previousCwd); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume dry-run surfaces checkout preflight ENOBUFS and leaves retry state untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-run-enobufs-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const git = (args: string[]) => {
    if (args[0] === 'ls-files') throw Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' });
    return gitStub(args);
  };
  try {
    await expect(planResumeReleaseRun({ runId: 'r', from: 'tui' }, { root, git })).rejects.toThrow('ENOBUFS');
    expect(readFileSync(saved.statePath, 'utf8')).toBe(saved.original);
    expect(existsSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume dry-run previews the third attempt without creating a decision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-run-cap-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const run = JSON.parse(saved.original) as Parameters<typeof reserveReleaseResumeAttempt>[0];
  reserveReleaseResumeAttempt(run, root);
  reserveReleaseResumeAttempt(run, root);
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'tui' }, { root, git: gitStub });
    expect(plan.nextAttempt).toBe(3);
    expect(plan).not.toHaveProperty('attemptLimit');
    expect(new DecisionLedger({ stateDir: root }).list({ status: 'open' })).toHaveLength(0);
    expect(JSON.parse(readFileSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'), 'utf8')).attempts).toHaveLength(2);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('third release resume reaches the graph and records attempt three without a decision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-third-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const run = JSON.parse(saved.original) as Parameters<typeof reserveReleaseResumeAttempt>[0];
  reserveReleaseResumeAttempt(run, root);
  reserveReleaseResumeAttempt(run, root);
  let graphCalls = 0;
  try {
    const result = await resumeReleaseRun({ runId: 'r', from: 'tui' }, {
      root, git: gitStub, graph: async () => { graphCalls++; return { status: 'done' } as never; },
    });
    expect(result.state.status).toBe('done');
    expect(graphCalls).toBe(1);
    expect(JSON.parse(readFileSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'), 'utf8')).attempts).toHaveLength(3);
    expect(new DecisionLedger({ stateDir: root }).list({ status: 'open' })).toHaveLength(0);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('release command root checks the real checkout HEAD and rejects a different tip', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-root-'));
  try {
    seatGit(root, 'init', '-q');
    writeFileSync(join(root, 'file'), 'cut\n');
    seatGit(root, 'add', 'file');
    seatGit(root, 'commit', '-q', '-m', 'cut');
    const cut = seatGit(root, 'rev-parse', 'HEAD');
    expect(verifyReleaseCommandRoot(root, cut)).toBe(realpathSync(root));
    writeFileSync(join(root, 'file'), 'later\n');
    expect(() => verifyReleaseCommandRoot(root, cut)).toThrow('--command-root');
    seatGit(root, 'add', 'file');
    seatGit(root, 'commit', '-q', '-m', 'later');
    expect(() => verifyReleaseCommandRoot(root, cut)).toThrow('--command-root');
    seatGit(root, 'reset', '--hard', cut);
    seatGit(root, 'config', 'status.showUntrackedFiles', 'no');
    writeFileSync(join(root, 'untracked.ts'), 'changed code\n');
    expect(seatGit(root, 'status', '--porcelain')).toBe('');
    expect(() => verifyReleaseCommandRoot(root, cut)).toThrow('--command-root');
    rmSync(join(root, 'untracked.ts'));
    seatGit(root, 'update-index', '--assume-unchanged', 'file');
    writeFileSync(join(root, 'file'), 'hidden change\n');
    expect(seatGit(root, 'status', '--porcelain')).toBe('');
    expect(() => verifyReleaseCommandRoot(root, cut)).toThrow('--command-root');
    seatGit(root, 'update-index', '--no-assume-unchanged', 'file');
    seatGit(root, 'reset', '--hard', cut);
    seatGit(root, 'update-index', '--skip-worktree', 'file');
    writeFileSync(join(root, 'file'), 'hidden change\n');
    expect(seatGit(root, 'status', '--porcelain')).toBe('');
    expect(() => verifyReleaseCommandRoot(root, cut)).toThrow('--command-root');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GATE-RESUME-STALLED-ONLY: same-commit resume plans stalled files and preserves completed shard outcomes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-stalled-only-'));
  setElanousConfigDir(root);
  const state = writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: SHA,
    stalledShards: [{ shard: 1, files: ['src/stalled.test.ts'], reason: 'incomplete' }],
    partialSummary: { pass: 1, fail: 0, errors: 0, ran: 1, files: 1 }, preservedShardCount: 1,
    partialFailures: { failures: [], errors: [] } }));
  writeInterruptedShardReceipts(root);
  try {
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      gateTestsAtCommit: () => ['src/complete.test.ts', 'src/stalled.test.ts'],
      closureTree: () => ({ files: ['src/stalled.test.ts', 'src/complete.test.ts'] }) as never,
      graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: true, files: 1, priorCommit: SHA });
    expect(JSON.parse(readFileSync(join(root, 'release', VERSION, 'gate-partial.json'), 'utf8'))).toMatchObject({
      kind: 'recheck', forCommit: SHA, stalledFiles: ['src/stalled.test.ts'],
      files: ['src/stalled.test.ts'], preservedShardCount: 1,
      priorFailures: [], priorErrors: [],
    });
    expect(readFileSync(state.statePath, 'utf8')).toContain('partialFailures');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-E9-COMPLETE-RECEIPTS: isolated missing-rc error rechecks only its file when every shard completed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-complete-interference-recheck-'));
  setElanousConfigDir(root);
  const tests = ['src/complete.test.ts', 'src/affected.test.ts'];
  const errorId = 'src/affected.test.ts > isolated verification rc missing';
  const output = JSON.stringify({ outcome: 'error', commit: SHA, introduced: [], interferenceErrors: [errorId],
    autoheal: { cause: 'interference', action: 'partial-resume' },
    partialSummary: { pass: 2, fail: 0, errors: 0, ran: 2, files: 2 }, partialFailures: { failures: [], errors: [] } });
  const saved = writeFailedRun(root, 'r', output);
  writeCompletedShardReceipts(root, tests);
  const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { path: string[]; nodes: Array<Record<string, unknown>> };
  state.path = ['version-release', 'cutoff', 'gate', 'failed'];
  state.nodes = [
    { nodeId: 'version-release', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` }) },
    { nodeId: 'cutoff', ok: true, exit: 0, executed: true, output: JSON.stringify({ baseline: { sha: 'b'.repeat(40) }, cutoff: { sha: SHA } }) },
    { nodeId: 'gate', ok: false, exit: 2, executed: true, output },
    { nodeId: 'failed', ok: true, exit: 0, executed: false },
  ];
  writeFileSync(saved.statePath, JSON.stringify(state));
  try {
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      gateTestsAtCommit: () => tests, closureTree: () => ({ files: tests }) as never,
      graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: true, files: 1, priorCommit: SHA });
    expect(JSON.parse(readFileSync(partialPlanPath(root, VERSION), 'utf8'))).toMatchObject({
      kind: 'recheck', forCommit: SHA, files: ['src/affected.test.ts'], stalledFiles: ['src/affected.test.ts'],
      preservedShardCount: 2, priorFailures: [], priorErrors: [],
    });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

for (const scenario of ['missing-baseline', 'baseline-mismatch', 'corrupt-receipt', 'mixed-unmeasured'] as const) {
  test(`GATE-E9-COMPLETE-RECEIPTS: ${scenario} fails closed for same-commit interference recheck`, async () => {
    const root = mkdtempSync(join(tmpdir(), `resume-e9-${scenario}-`));
    setElanousConfigDir(root);
    const mixed = scenario === 'mixed-unmeasured';
    const tests = mixed ? ['src/complete.test.ts', 'src/stalled.test.ts'] : ['src/complete.test.ts', 'src/affected.test.ts'];
    const errorId = mixed ? 'src/stalled.test.ts > isolated verification rc missing' : 'src/affected.test.ts > isolated verification rc missing';
    const summary = mixed ? { pass: 1, fail: 0, errors: 0, ran: 1, files: 1 } : { pass: 2, fail: 0, errors: 0, ran: 2, files: 2 };
    const output = JSON.stringify({ outcome: 'error', commit: SHA, interferenceErrors: [errorId], partialSummary: summary,
      partialFailures: { failures: [], errors: [] } });
    const saved = writeFailedRun(root, 'r', output);
    if (mixed) writeInterruptedShardReceipts(root);
    else writeCompletedShardReceipts(root, tests);
    if (scenario === 'corrupt-receipt') {
      const receiptPath = join(root, 'release', VERSION, 'gate-logs', 'cut', 'receipts', 'pod-0.receipt.json');
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
      receipt.lockfileHash = 'f'.repeat(64);
      writeFileSync(receiptPath, JSON.stringify(receipt));
    }
    const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { path: string[]; nodes: Array<Record<string, unknown>> };
    state.path = ['version-release', 'cutoff', 'gate', 'failed'];
    state.nodes = [
      { nodeId: 'version-release', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` }) },
      { nodeId: 'cutoff', ok: true, exit: 0, executed: true,
        output: JSON.stringify({ baseline: scenario === 'missing-baseline' ? {} : { sha: scenario === 'baseline-mismatch' ? 'c'.repeat(40) : 'b'.repeat(40) }, cutoff: { sha: SHA } }) },
      { nodeId: 'gate', ok: false, exit: 2, executed: true, output },
      { nodeId: 'failed', ok: true, exit: 0, executed: false },
    ];
    writeFileSync(saved.statePath, JSON.stringify(state));
    if (mixed) {
      const cutLogs = join(root, 'release', VERSION, 'gate-logs', 'cut');
      writeFileSync(join(cutLogs, 'pod-1.json'), JSON.stringify({ commit: SHA, files: ['src/stalled.test.ts'], imageDigest: `sha256:${'c'.repeat(64)}` }));
      writeFileSync(join(cutLogs, 'shards.json'), JSON.stringify({ v: 1, version: VERSION, updatedAt: '2026-10-29T02:00:00.000Z',
        shards: [{ id: 'pod-0', state: 'done' }, { id: 'pod-1', state: 'timeout' }] }));
    }
    try {
      const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
        gateTestsAtCommit: () => tests, closureTree: () => ({ files: tests }) as never });
      const expectedReason = scenario === 'missing-baseline' ? 'saved cutoff baseline is absent or invalid'
        : scenario === 'baseline-mismatch' ? 'receipt baseline differs from saved cutoff baseline'
          : scenario === 'corrupt-receipt' ? 'stalled gate receipt' : 'mixed completed-shard interference';
      expect(plan.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining(expectedReason) });
    } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  });
}

test('GATE-E9-COMPLETE-RECEIPTS: explicit interference recheck includes distinct load-flaky files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-e9-interference-and-load-flaky-'));
  setElanousConfigDir(root);
  const tests = ['src/complete.test.ts', 'src/affected.test.ts', 'src/load-affected.test.ts'];
  const output = JSON.stringify({ outcome: 'error', commit: SHA,
    interferenceErrors: ['src/affected.test.ts > isolated verification rc missing'],
    loadFlaky: ['src/load-affected.test.ts > timeout'],
    partialSummary: { pass: 3, fail: 0, errors: 0, ran: 3, files: 3 }, partialFailures: { failures: [], errors: [] } });
  const saved = writeFailedRun(root, 'r', output);
  writeCompletedShardReceipts(root, tests);
  const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { path: string[]; nodes: Array<Record<string, unknown>> };
  state.path = ['version-release', 'cutoff', 'gate', 'failed'];
  state.nodes = [
    { nodeId: 'version-release', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` }) },
    { nodeId: 'cutoff', ok: true, exit: 0, executed: true, output: JSON.stringify({ baseline: { sha: 'b'.repeat(40) }, cutoff: { sha: SHA } }) },
    { nodeId: 'gate', ok: false, exit: 2, executed: true, output },
    { nodeId: 'failed', ok: true, exit: 0, executed: false },
  ];
  writeFileSync(saved.statePath, JSON.stringify(state));
  try {
    const plan = await planResumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      gateTestsAtCommit: () => tests, closureTree: () => ({ files: tests }) as never });
    expect(plan.partial).toMatchObject({ requested: true, applied: true, files: 2, plannedFiles: ['src/affected.test.ts', 'src/load-affected.test.ts'] });
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-SHARD-HOST-REROUTE: release resume passes the exact shard override to runGraph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-shard-reroute-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  const state = JSON.parse(saved.original) as { input: Record<string, unknown> };
  state.input.gatePodPool = 'pool-test';
  writeFileSync(saved.statePath, JSON.stringify(state));
  const commandRoot = createPreflightCommandRoot(root);
  const sinkSurfaces: string[] = [];
  let graphOptions: Parameters<typeof runGraph>[1];
  try {
    await resumeReleaseRun({ runId: 'r', from: 'gate', partial: false,
      rerouteShard: 'pod-2', shardHost: 'pool-mac', shardOs: 'darwin', commandRoot }, {
      root, git: gitStub, isAncestor: () => true,
      registerLogSink: async (surface) => { sinkSurfaces.push(surface); return true; },
      graph: async (_path, options) => { graphOptions = options; return { status: 'done' } as never; },
    });
    expect(graphOptions).toMatchObject({ resumeRunId: 'r', fromNodeId: 'gate',
      releaseGateShardReroute: { shard: 'pod-2', host: 'pool-mac', os: 'darwin' } });
    expect(graphOptions?.releaseCommandSource?.cutTip).toBe(SHA);
    expect(sinkSurfaces).toEqual(['release-loop']);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

for (const reason of ['admission-timeout', 'admission-error'] as const) {
  test(`GATE-MEM-ADMIT: same-commit resume rechecks ${reason} files without a full sweep`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'resume-admission-'));
    setElanousConfigDir(root);
    writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: SHA,
      stalledShards: [{ shard: 4, files: ['src/stalled.test.ts'], reason }],
      partialSummary: { pass: 1, fail: 0, errors: 0, ran: 1, files: 1 }, preservedShardCount: 1,
      partialFailures: { failures: [], errors: [] } }));
    writeInterruptedShardReceipts(root);
    try {
      const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
        gateTestsAtCommit: () => ['src/complete.test.ts', 'src/stalled.test.ts'],
        closureTree: () => ({ files: ['src/stalled.test.ts', 'src/complete.test.ts'] }) as never,
        graph: async () => ({ status: 'done', runId: 'r' }) as never });
      expect(resumed.partial).toMatchObject({ requested: true, applied: true, files: 1, priorCommit: SHA });
      expect(JSON.parse(readFileSync(join(root, 'release', VERSION, 'gate-partial.json'), 'utf8'))).toMatchObject({
        kind: 'recheck', stalledFiles: ['src/stalled.test.ts'], files: ['src/stalled.test.ts'], preservedShardCount: 1,
      });
    } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  });
}

test('GATE-RESUME-STALLED-ONLY: an incomplete saved gate record falls back to a full sweep plan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-stalled-fallback-'));
  setElanousConfigDir(root);
  writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', stalledShards: [{ files: ['src/stalled.test.ts'], reason: 'job-failed' }] }));
  try {
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('same-commit gate result') });
    expect(existsSync(join(root, 'release', VERSION, 'gate-partial.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-RESUME-STALLED-ONLY: a saved gate result from another commit cannot authorize a partial recheck', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-stalled-wrong-commit-'));
  setElanousConfigDir(root);
  writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: 'b'.repeat(40),
    stalledShards: [{ files: ['src/stalled.test.ts'], reason: 'job-failed' }],
    partialSummary: { pass: 10, fail: 0, errors: 0, ran: 10, files: 10 },
    partialFailures: { failures: [], errors: [] } }));
  try {
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      closureTree: () => ({ files: ['src/stalled.test.ts'] }) as never,
      graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('same-commit gate result') });
    expect(existsSync(join(root, 'release', VERSION, 'gate-partial.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('GATE-RESUME-STALLED-ONLY: missing measured failure IDs cannot authorize a partial recheck', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-stalled-missing-failure-'));
  setElanousConfigDir(root);
  writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', stalledShards: [{ files: ['src/stalled.test.ts'], reason: 'job-failed' }],
    partialSummary: { pass: 10, fail: 1, errors: 0, ran: 11, files: 10 },
    partialFailures: { failures: [], errors: [] } }));
  try {
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      closureTree: () => ({ files: ['src/stalled.test.ts'] }) as never,
      graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: false, reason: expect.stringContaining('same-commit gate result') });
    expect(existsSync(join(root, 'release', VERSION, 'gate-partial.json'))).toBe(false);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('an injected graph cannot skip command checkout verification at resume start', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-graph-'));
  setElanousConfigDir(root);
  writeFailedRun(root);
  try {
    let graphCalls = 0;
    const git = (args: string[]) => args[0] === 'rev-parse' && args[1] === 'HEAD' ? 'b'.repeat(40) : gitStub(args);
    await expect(resumeReleaseRun({ runId: 'r', from: 'tui', partial: false }, { root, git,
      graph: async () => { graphCalls++; return { status: 'done' } as never; } })).rejects.toThrow('--command-root');
    expect(graphCalls).toBe(0);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('resume announces the saved recipe source and gives the graph the verified checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-source-'));
  const commandRoot = createPreflightCommandRoot(root);
  setElanousConfigDir(root);
  writeFailedRun(root);
  try {
    const lines: string[] = [];
    const result = await resumeReleaseRun({ runId: 'r', from: 'tui', partial: false, commandRoot }, { root, git: gitStub,
      onSource: (line) => lines.push(line), graph: async (_path, options) => {
        expect(options?.releaseCommandSource).toMatchObject({ root: realpathSync(commandRoot), cutTip: SHA });
        // the one caller of the option names the same checked root and the same cut tip, nothing of its own
        expect(options?.releaseCheckout).toEqual({ root: realpathSync(commandRoot), commit: SHA });
        return { status: 'done', runId: 'r' } as never;
      } });
    expect(result.state.status).toBe('done');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('레시피 출처:');
    expect(lines[0]).toContain(`컷 tip=${SHA.slice(0, 12)}`);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('a moved command checkout stops a resumed Bash node before its runner is called', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-dispatch-'));
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  seatGit(checkout, 'init', '-q');
  writeFileSync(join(checkout, 'file'), 'cut\n');
  installReleaseRecipes(checkout);
  seatGit(checkout, 'add', '.');
  seatGit(checkout, 'commit', '-q', '-m', 'cut');
  const cut = seatGit(checkout, 'rev-parse', 'HEAD');
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  let commands = 0;
  const runBash = async (body: string) => {
    commands++;
    // Source: the current graph runs traffic-prep, readiness-countdown and traffic-cut-start before the test's failing cutoff node.
    if (body.includes('traffic-prep-node.ts') || body.includes('version-node.ts release') || body.includes('version-node.ts gate-image-prebuild') || body.includes('release-readiness.ts') || body.includes('traffic-node.ts traffic-cut-start'))
      return { exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome: 'ok', version: VERSION, branch: `release/${VERSION}`, commit: cut }) };
    return { exitCode: 1, stderr: '', stdout: '{"outcome":"fail"}' };
  };
  try {
    const first = await runGraph(graphPath, { input: { version: VERSION, branchCut: true }, deps: { root, runBash } });
    expect(first.status).toBe('failed');
    const before = commands;
    let moved = false;
    const resumed = await runGraph(graphPath, { resumeRunId: first.runId, fromNodeId: 'cutoff',
      releaseCommandSource: { root: checkout, cutTip: cut }, deps: { root, runBash, beforeNode: () => {
        if (moved) return;
        moved = true;
        writeFileSync(join(checkout, 'file'), 'later\n');
        seatGit(checkout, 'add', 'file');
        seatGit(checkout, 'commit', '-q', '-m', 'later');
      } } });
    expect(moved).toBe(true);
    expect(seatGit(checkout, 'rev-parse', 'HEAD')).not.toBe(cut);
    expect(commands).toBe(before);
    expect(resumed.status).toBe('failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a clean cut checkout with different recipes is rejected before resumed Bash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-recipe-drift-'));
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  seatGit(checkout, 'init', '-q');
  installReleaseRecipes(checkout);
  writeFileSync(join(checkout, 'graphs/release/recipes.yaml'), readFileSync(join(checkout, 'graphs/release/recipes.yaml'), 'utf8') + '\n# cut changed recipes\n');
  seatGit(checkout, 'add', '.');
  seatGit(checkout, 'commit', '-q', '-m', 'cut');
  const cut = seatGit(checkout, 'rev-parse', 'HEAD');
  const graphPath = join(releaseGraphDir, 'release-loop.yaml');
  let calls = 0;
  const runBash = async (body: string) => {
    calls++;
    return body.includes('traffic-prep-node.ts') || body.includes('version-node.ts release') || body.includes('version-node.ts gate-image-prebuild')
      ? { exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome: 'ok', version: VERSION, branch: `release/${VERSION}`, commit: cut }) }
      : { exitCode: 1, stderr: '', stdout: '{"outcome":"fail"}' };
  };
  try {
    const first = await runGraph(graphPath, { input: { version: VERSION, branchCut: true }, deps: { root, runBash } });
    expect(first.status).toBe('failed');
    const before = calls;
    await expect(runGraph(graphPath, { resumeRunId: first.runId, fromNodeId: 'cutoff',
      releaseCommandSource: { root: checkout, cutTip: cut }, deps: { root, runBash } }))
      .rejects.toThrow('release recipe source differs');
    expect(calls).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a clean real Git cut with different recipes is rejected before an injected graph callback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-injected-graph-'));
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  seatGit(checkout, 'init', '-q');
  installReleaseRecipes(checkout);
  writeFileSync(join(checkout, 'graphs/release/recipes.yaml'), readFileSync(join(checkout, 'graphs/release/recipes.yaml'), 'utf8') + '\n# drift\n');
  seatGit(checkout, 'add', '.');
  seatGit(checkout, 'commit', '-q', '-m', 'cut');
  const cut = seatGit(checkout, 'rev-parse', 'HEAD');
  setElanousConfigDir(root);
  writeFailedRun(root, 'r', '{"outcome":"ok"}', cut);
  let graphCalls = 0;
  const git = (args: string[]): string => {
    if (args[0] === 'ls-remote') return `${cut}\trefs/heads/release/${VERSION}`;
    if (args[0] === 'fetch') return '';
    if (args[0] === 'rev-parse' && args[1] === '--verify') return cut;
    return seatGit(checkout, ...args);
  };
  try {
    await expect(resumeReleaseRun({ runId: 'r', from: 'tui', partial: false, commandRoot: checkout }, { root, git,
      graph: async () => { graphCalls++; return { status: 'done' } as never; } }))
      .rejects.toThrow('release recipe source differs');
    expect(graphCalls).toBe(0);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('simulated failed gate: pin mismatch leaves state unchanged; matching pin resumes at gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-pin-preflight-'));
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  installReleaseRecipes(checkout);
  const graphFile = join(checkout, 'graphs/release/release-loop.yaml');
  writeFileSync(graphFile, readFileSync(graphFile, 'utf8') + '\n# different cut graph\n');
  const currentGraphSha = createHash('sha256').update(readFileSync(graphFile)).digest('hex');
  const saved = writeFailedRun(root);
  const failedGate = JSON.parse(saved.original) as { path: string[]; nodes: Array<{ nodeId: string; ok: boolean; output?: string }>; graphSnapshot: { graphSha: string } };
  failedGate.path = ['version-release', 'gate', 'failed'];
  failedGate.nodes = [failedGate.nodes[0]!,
    { nodeId: 'gate', ok: false, output: JSON.stringify({ outcome: 'fail', introduced: 1, gateVerdict: 'failed' }) },
    { nodeId: 'failed', ok: true }];
  writeFileSync(saved.statePath, JSON.stringify(failedGate));
  const original = readFileSync(saved.statePath, 'utf8');
  const savedGraphSha = failedGate.graphSnapshot.graphSha;
  const moved = 'b'.repeat(40);
  const gitCalls: string[] = [];
  const git = (args: string[]): string => {
    gitCalls.push(args[0]!);
    if (args[0] === 'ls-remote') return `${moved}\trefs/heads/release/${VERSION}`;
    if (args[0] === 'rev-parse') return moved;
    return '';
  };
  setElanousConfigDir(root);
  mkdirSync(join(checkout, 'node_modules'), { recursive: true });
  mkdirSync(join(checkout, 'apps', 'pwa', 'node_modules'), { recursive: true });
  try {
    for (const resume of [
      () => planResumeReleaseRun({ runId: 'r', from: 'gate', commandRoot: checkout }, { root, git, isAncestor: () => true }),
      () => resumeReleaseRun({ runId: 'r', from: 'gate', commandRoot: checkout }, { root, git, isAncestor: () => true }),
    ]) {
      let error = '';
      try { await resume(); } catch (caught) { error = String(caught); }
      expect(error).toContain('release-loop.yaml');
      expect(error).toContain(savedGraphSha);
      expect(error).toContain(currentGraphSha);
      expect(error).toContain(`eln release run --version ${VERSION}`);
      expect(readFileSync(saved.statePath, 'utf8')).toBe(original);
      expect(readdirSync(join(root, 'graph-runs', 'release-loop'))).toEqual(['r.json']);
      expect(existsSync(join(root, 'release', VERSION, 'resume-attempts', 'r.json'))).toBe(false);
    }
    expect(gitCalls).not.toContain('fetch');
    installReleaseRecipes(checkout);
    let resumedFrom = '';
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate', partial: false, commandRoot: checkout }, {
      root, git, isAncestor: () => true,
      graph: async (_path, options) => { resumedFrom = options?.fromNodeId ?? ''; return { status: 'done' } as never; },
    });
    expect(resumedFrom).toBe('gate');
    expect(resumed.state.status).toBe('done');
    expect(resumed.tip).toMatchObject({ from: SHA, to: moved, changed: true });
    expect(gitCalls).toContain('fetch');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('the resumed Bash process reads from the verified command checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-command-cwd-'));
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  seatGit(checkout, 'init', '-q');
  writeFileSync(join(checkout, 'marker'), 'cut recipe\n');
  installReleaseRecipes(checkout);
  seatGit(checkout, 'add', '.');
  seatGit(checkout, 'commit', '-q', '-m', 'cut');
  const cut = seatGit(checkout, 'rev-parse', 'HEAD');
  const checkoutAlias = join(root, 'checkout-alias');
  symlinkSync(checkout, checkoutAlias);
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  try {
    const first = await runGraph(graphPath, { input: { version: VERSION, branchCut: true }, deps: { root,
      runBash: async (body) => body.includes('traffic-prep-node.ts') || body.includes('version-node.ts release') || body.includes('version-node.ts gate-image-prebuild') || body.includes('release-readiness.ts') || body.includes('traffic-node.ts traffic-cut-start')
        ? { exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome: 'ok', version: VERSION, branch: `release/${VERSION}`, commit: cut }) }
        : { exitCode: 1, stderr: '', stdout: '{"outcome":"fail"}' } } });
    expect(first.status).toBe('failed');
    const fakeBin = join(root, 'bin');
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, 'bun'), '#!/bin/sh\npwd\ncat marker\nprintf \'{"outcome":"fail"}\\n\'\n');
    chmodSync(join(fakeBin, 'bun'), 0o755);
    const resumed = await runGraph(graphPath, { resumeRunId: first.runId, fromNodeId: 'cutoff',
      releaseCommandSource: { root: checkoutAlias, cutTip: cut }, deps: { root, runBash: async (body, options) => {
        // Use an absolute fixture path so this assertion cannot race with process-global PATH changes.
        const command = body.replace(/^bun /, `${fakeBin}/bun `);
        const result = spawnSync('/bin/bash', ['-c', command], { cwd: options?.cwd, env: options?.env, encoding: 'utf8' });
        return { exitCode: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
      } } });
    const output = String(resumed.nodes.find((node) => node.nodeId === 'cutoff')?.output ?? '');
    expect(output).toContain(realpathSync(checkout));
    expect(output).toContain('cut recipe');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** Real git against the temporary OP seat (hermetic: no system/global config, identity passed inline). */
function seatGit(seat: string, ...args: string[]): string {
  const out = spawnSync('git', ['-c', 'user.name=seat-test', '-c', 'user.email=seat-test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: seat, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: seat, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${out.stderr}`);
  return out.stdout.trim();
}

/** One OP-seat mutation as the real paths do it — work file, index, HEAD — recording when it entered and left. */
async function mutateSeat(seat: string, label: string, spans: Array<{ label: string; enter: number; exit: number }>, hold?: Promise<void>): Promise<string> {
  const enter = performance.now();
  writeFileSync(join(seat, 'workfile'), `work-${label}\n`);
  seatGit(seat, 'add', 'workfile');
  seatGit(seat, 'commit', '-q', '-m', label);
  if (hold) await hold;
  spans.push({ label, enter, exit: performance.now() });
  return seatGit(seat, 'rev-parse', 'HEAD');
}

test('out-of-window manual resume and resync started together serialize on one OP-seat flock over a real git seat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-resync-flock-'));
  setElanousConfigDir(root);
  const seat = join(root, 'op-seat');
  mkdirSync(seat, { recursive: true });
  seatGit(seat, 'init', '-q');
  writeFileSync(join(seat, 'workfile'), 'work-v1\n');
  seatGit(seat, 'add', 'workfile');
  seatGit(seat, 'commit', '-q', '-m', 'base');
  const base = seatGit(seat, 'rev-parse', 'HEAD');
  const { statePath, original } = writeFailedRun(root);
  try {
    const spans: Array<{ label: string; enter: number; exit: number }> = [];
    let resumeHead = '';
    let resyncHead = '';
    let resumeEntered = false;
    let resyncEntered = false;
    let releaseResume!: () => void;
    const resumeHeld = new Promise<void>((resolve) => { releaseResume = resolve; });
    // No injected root on either side: both resolve the lock through the shared OP-seat root (here the --config-dir universe).
    const resume = resumeReleaseRun({ runId: 'r', from: 'tui' }, {
      git: gitStub,
      isAncestor: () => true,
      graph: async () => {
        resumeEntered = true;
        resumeHead = await mutateSeat(seat, 'resume', spans, resumeHeld);
        return { status: 'done', runId: 'r' } as never;
      },
    });
    while (!resumeEntered) await Bun.sleep(5);
    const resync = resyncTickWithReleaseProbe(async () => {
      resyncEntered = true;
      resyncHead = await mutateSeat(seat, 'resync', spans);
      return { candidates: 1, tried: 1, saved: 1, savedRatio: 1 };
    }, () => {}, join(root, 'steward', 'resync-pending.json'), () => 'idle', () => 'outside');
    await Bun.sleep(150);
    // While resume holds the lock, resync has not entered and the seat shows exactly resume's commit with a clean index.
    expect(resyncEntered).toBe(false);
    expect(seatGit(seat, 'log', '--format=%s')).toBe('resume\nbase');
    expect(seatGit(seat, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(seat, 'workfile'), 'utf8')).toBe('work-resume\n');
    releaseResume();
    const [resumed, resynced] = await Promise.all([resume, resync]);
    expect(resumed.state.status).toBe('done');
    expect(resynced.decision).toBe('ran');
    // The critical sections never overlapped: resync entered only after resume left.
    expect(spans.map((span) => span.label)).toEqual(['resume', 'resync']);
    expect(spans[1]!.enter).toBeGreaterThanOrEqual(spans[0]!.exit);
    // Final git state: linear history base → resume → resync, HEAD = resync's commit, index and work tree clean.
    expect(seatGit(seat, 'rev-parse', `${resumeHead}^`)).toBe(base);
    expect(seatGit(seat, 'rev-parse', `${resyncHead}^`)).toBe(resumeHead);
    expect(seatGit(seat, 'rev-parse', 'HEAD')).toBe(resyncHead);
    expect(seatGit(seat, 'log', '--format=%s')).toBe('resync\nresume\nbase');
    expect(seatGit(seat, 'diff', '--cached', '--name-only')).toBe('');
    expect(seatGit(seat, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(seat, 'workfile'), 'utf8')).toBe('work-resync\n');
    const after = await acquireOpSeatFlock(undefined, 1_000);
    expect(after.path).toBe(opSeatFlockPath(root));
    after.release();
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({ graphId: 'release-loop', runId: 'r' });
    expect(original.length).toBeGreaterThan(0);
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a resume with an injected ledger root different from the OP-seat root still excludes a default-root resync', async () => {
  const seatRoot = mkdtempSync(join(tmpdir(), 'resume-seat-'));
  const ledger = mkdtempSync(join(tmpdir(), 'resume-ledger-'));
  setElanousConfigDir(seatRoot);
  configureTraffic(seatRoot);
  writeFailedRun(ledger);
  try {
    let resumeEntered = false;
    let resyncEntered = false;
    let releaseResume!: () => void;
    const resumeHeld = new Promise<void>((resolve) => { releaseResume = resolve; });
    const resume = resumeReleaseRun({ runId: 'r', from: 'tui' }, {
      root: ledger,
      git: gitStub,
      isAncestor: () => true,
      graph: async () => { resumeEntered = true; await resumeHeld; return { status: 'done', runId: 'r' } as never; },
    });
    while (!resumeEntered) await Bun.sleep(5);
    // The lock lives at the OP-seat root, not under the injected ledger root.
    await expect(acquireOpSeatFlock(undefined, 60)).rejects.toThrow('OP seat flock timed out');
    const resync = resyncTickWithReleaseProbe(async () => { resyncEntered = true; return { candidates: 0, tried: 0, saved: 0, savedRatio: null }; },
      () => {}, join(seatRoot, 'steward', 'resync-pending.json'), () => 'idle', () => 'outside');
    await Bun.sleep(100);
    expect(resyncEntered).toBe(false);
    releaseResume();
    const [resumed, resynced] = await Promise.all([resume, resync]);
    expect(resumed.state.status).toBe('done');
    expect(resynced.decision).toBe('ran');
    expect(resyncEntered).toBe(true);
    expect(existsSync(join(ledger, 'steward', 'op-seat.flock'))).toBe(false);
  } finally {
    resetElanousConfigDir();
    rmSync(seatRoot, { recursive: true, force: true });
    rmSync(ledger, { recursive: true, force: true });
  }
});

/** MS-02 stage: one release 9.9.9 run whose gate failed, saved in the isolated test universe. */
const RECOVER_VERSION = '9.9.9';

function writeRecoverRun(root: string, runId: string, cut: string): { statePath: string; original: string } {
  const statePath = join(root, 'graph-runs', 'release-loop', `${runId}.json`);
  mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
  configureTraffic(root);
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  const recipesPath = join(import.meta.dir, '../../graphs/release/recipes.yaml');
  const state = {
    graphId: 'release-loop', runId, status: 'failed',
    graphSnapshot: {
      graphSha: createHash('sha256').update(readFileSync(graphPath)).digest('hex'),
      recipesSha: createHash('sha256').update(readFileSync(recipesPath)).digest('hex'),
    },
    input: { version: RECOVER_VERSION, branchCut: true },
    path: ['version-release', 'export-check', 'gate', 'failed'],
    nodes: [
      { nodeId: 'version-release', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: RECOVER_VERSION, commit: cut, branch: `release/${RECOVER_VERSION}` }) },
      { nodeId: 'export-check', ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' },
      { nodeId: 'gate', ok: false, exit: 1, executed: true, output: '{"outcome":"fail"}' },
      { nodeId: 'failed', ok: true, exit: 0, executed: false },
    ],
    executed: 3, dryRun: false, statePath,
  };
  writeFileSync(statePath, JSON.stringify(state));
  return { statePath, original: readFileSync(statePath, 'utf8') };
}

test("release recover refuses graph or run id mismatches before side effects", async () => {
  for (const identity of [{ graphId: "other-graph", runId: "r" }, { graphId: "release-loop", runId: "other-run" }]) {
    const root = mkdtempSync(join(tmpdir(), "release-recover-identity-"));
    setElanousConfigDir(root);
    const saved = writeRecoverRun(root, "r", "a".repeat(40));
    const state = JSON.parse(readFileSync(saved.statePath, "utf8")) as Record<string, unknown>;
    Object.assign(state, identity);
    writeFileSync(saved.statePath, JSON.stringify(state));
    let cutCalls = 0;
    let gitCalls = 0;
    try {
      const deps: RecoverReleaseDeps = { root,
        git: (_args) => { gitCalls++; return ""; },
        isAncestor: () => false,
        cutBranch: (_options) => { cutCalls++; throw new Error("unexpected release branch write"); },
        graph: async () => ({ status: "done", runId: "r" }) as never,
      };
      await expect(recoverReleaseRun({ runId: "r", pick: ["b".repeat(40)], from: "export-check" }, deps)).rejects.toThrow("run identity mismatch");
      expect(cutCalls).toBe(0);
      expect(gitCalls).toBe(0);
    } finally {
      resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

/** The repair seat: a bare origin carrying main ⊕ release/9.9.9, and one fix commit on main to pick. */
function buildRecoverSeat(root: string, options: { partialTestChange?: boolean; oldGraph?: boolean } = {}): { work: string; origin: string; cut: string; pick: string } {
  const origin = join(root, 'origin.git');
  mkdirSync(origin, { recursive: true });
  seatGit(origin, 'init', '--bare', '-q');
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  seatGit(work, 'init', '-q');
  seatGit(work, 'checkout', '-q', '-b', 'main');
  seatGit(work, 'remote', 'add', 'origin', origin);
  // The real `cutReleaseBranch` append cherry-picks in a temporary worktree with a plain env: the identity has
  // to live in the repo config (seatGit's inline -c never reaches it) for the real push path to commit.
  seatGit(work, 'config', 'user.name', 'release-loop test');
  seatGit(work, 'config', 'user.email', 'release-loop@test.invalid');
  seatGit(work, 'config', 'commit.gpgsign', 'false');
  // The pod's global git config points core.hooksPath at a push guard that refuses refs/heads/release/<v>,
  // and the real `cutReleaseBranch` push runs with the process env — the global config reaches it. The seat
  // pushes only to its own throwaway bare origin, so the repo config points hooks at an empty directory;
  // the guard stays in force for the real checkout, which never routes through this fixture.
  const noHooks = join(root, 'no-hooks');
  mkdirSync(noHooks, { recursive: true });
  seatGit(work, 'config', 'core.hooksPath', noHooks);
  seatGit(origin, 'config', 'core.hooksPath', noHooks);
  mkdirSync(join(work, 'graphs', 'release'), { recursive: true });
  for (const file of ['release-loop.yaml', 'recipes.yaml', 'plugin.json', 'desktop-feed-publish.yaml', 'release-graph.schema.yaml',
    'release-edge-vocabulary.yaml', 'release-gate-domain-pack.yaml'])
    copyFileSync(join(import.meta.dir, '../../graphs/release', file), join(work, 'graphs', 'release', file));
  if (options.oldGraph) copyFileSync(join(import.meta.dir, 'fixtures/release-loop-before-62749.yaml'), join(work, 'graphs/release/release-loop.yaml'));
  mkdirSync(join(work, 'node_modules'), { recursive: true });
  mkdirSync(join(work, 'apps', 'pwa', 'node_modules'), { recursive: true });
  writeFileSync(join(work, 'node_modules', '.fixture'), 'test fixture\n');
  writeFileSync(join(work, 'apps', 'pwa', 'node_modules', '.fixture'), 'test fixture\n');
  writeFileSync(join(work, 'package.json'), `{"version":"${RECOVER_VERSION}"}\n`);
  const cutFiles = ['package.json', 'graphs/release/release-loop.yaml', 'graphs/release/recipes.yaml'];
  if (options.partialTestChange) {
    mkdirSync(join(work, 'tests'), { recursive: true });
    writeFileSync(join(work, 'tests', 'changed.test.ts'), 'export const measured = "cut";\n');
    writeFileSync(join(work, 'tests', 'unchanged.test.ts'), 'export const measured = "stable";\n');
    cutFiles.push('tests/changed.test.ts', 'tests/unchanged.test.ts');
  }
  seatGit(work, 'add', ...cutFiles);
  seatGit(work, 'add', '-f', 'node_modules/.fixture', 'apps/pwa/node_modules/.fixture');
  seatGit(work, 'commit', '-q', '-m', `cut ${RECOVER_VERSION}`);
  const cut = seatGit(work, 'rev-parse', 'HEAD');
  seatGit(work, 'push', '-q', 'origin', 'main');
  seatGit(work, 'push', '-q', 'origin', `main:refs/heads/release/${RECOVER_VERSION}`);
  if (options.partialTestChange) {
    writeFileSync(join(work, 'tests', 'changed.test.ts'), 'export const measured = "repair";\n');
    seatGit(work, 'add', 'tests/changed.test.ts');
  } else {
    writeFileSync(join(work, 'fix.txt'), 'fix\n');
    seatGit(work, 'add', 'fix.txt');
  }
  seatGit(work, 'commit', '-q', '-m', `fix for ${RECOVER_VERSION}`);
  const pick = seatGit(work, 'rev-parse', 'HEAD');
  seatGit(work, 'push', '-q', 'origin', 'main');
  return { work, origin, cut, pick };
}

/** The production dispatch: `release recover` as registerReleaseCommands wires it, JSON read back from stdout. */
async function invokeRecover(args: string[], deps: RecoverReleaseDeps): Promise<{
  ok: boolean; error?: string;
  stages: Array<{ stage: string; outcome: string; commit?: string | null; from?: string; gatePlan?: string; reason?: string }>;
  resume?: RecoverReleaseResult['resume'];
}> {
  const lines: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((value: string | Uint8Array) => { lines.push(String(value).trim()); return true; }) as typeof process.stdout.write;
  try {
    process.exitCode = 0;
    const cmd = new Command();
    registerReleaseCommands(cmd, {}, {}, {}, {}, {}, deps);
    await cmd.parseAsync(['release', 'recover', ...args, '--json'], { from: 'user' });
    return JSON.parse(lines.at(-1)!) as never;
  } finally { process.stdout.write = write; }
}

async function invokeRecoverLanding(args: string[], deps: RecoverReleaseDeps): Promise<RecoverReleaseResult & { duplicate: boolean }> {
  const lines: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((value: string | Uint8Array) => { lines.push(String(value).trim()); return true; }) as typeof process.stdout.write;
  try {
    process.exitCode = 0;
    const cmd = new Command();
    registerReleaseCommands(cmd, {}, {}, {}, {}, {}, deps);
    await cmd.parseAsync(['release', 'recover-landing', ...args, '--json'], { from: 'user' });
    return JSON.parse(lines.at(-1)!) as RecoverReleaseResult & { duplicate: boolean };
  } finally { process.stdout.write = write; }
}

test('RELEASE-RESUME-LIFECYCLE-AUTO: Commander default allows partial planning and --no-partial passes false', () => {
  const normalized: Array<boolean | undefined> = [];
  for (const extra of [[], ['--no-partial']]) {
    const command = new Command();
    command.command('recover-landing').option('--no-partial').action((options: { partial?: boolean }) => {
      normalized.push(recoverLandingPartialOption(options.partial));
    });
    command.parse(['node', 'test', 'recover-landing', ...extra], { from: 'node' });
  }
  expect(normalized).toEqual([undefined, false]);
});

for (const oldGraph of [false, true]) test(oldGraph ? 'RELEASE-RECOVER-ONE-CMD: real recovery on old graph' : 'RELEASE-RECOVER-ONE-CMD: one recover appends the repair with the real cutReleaseBranch push and reaches the resume plan from its own tip checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-one-cmd-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root, { partialTestChange: true, oldGraph });
  configureTraffic(root);
  const statePath = join(root, 'graph-runs', 'release-loop', 'r.json');
  const graphCalls: Array<{ graphId: string; runId: string; nodeId: string; commandHead?: string }> = [];
  let failInitialGate = true;
  const runBash: NonNullable<RecoverReleaseDeps['runBash']> = async (_command, options) => {
    const contextPath = options?.env?.ELANOUS_GRAPH_CONTEXT;
    if (!contextPath) throw new Error('graph runner did not provide its node context');
    const context = JSON.parse(readFileSync(contextPath, 'utf8')) as { graphId: string; runId: string; nodeId: string };
    if (!failInitialGate) {
      const commandHead = options?.cwd ? seatGit(options.cwd, 'rev-parse', 'HEAD') : undefined;
      graphCalls.push({ ...context, ...(commandHead ? { commandHead } : {}) });
    }
    if (context.nodeId === 'version-release' || context.nodeId === 'cut-branch') return { exitCode: 0,
      stdout: `${JSON.stringify({ outcome: 'ok', version: RECOVER_VERSION, commit: seat.cut, branch: `release/${RECOVER_VERSION}` })}\n`, stderr: '' };
    if (context.nodeId === 'gate' && failInitialGate)
      return { exitCode: 1, stdout: '{"outcome":"fail","introduced":["tests/changed.test.ts > prior failure"]}\n', stderr: '' };
    return { exitCode: 0, stdout: `${JSON.stringify({ outcome: 'ok', nodeId: context.nodeId })}\n`, stderr: '' };
  };
  try {
    // Start the saved failed release through the real graph runner so its graph/run identity and snapshot are real.
    // It is the graph this package ships, as `release run` of an installed Elanous starts it; the recovery then works in a checkout of the cut.
    const oldCheckout = join(root, 'old-checkout');
    if (oldGraph) seatGit(seat.work, 'worktree', 'add', '--detach', oldCheckout, seat.cut);
    const initial = await runGraph(oldGraph ? join(oldCheckout, 'graphs/release/release-loop.yaml') : join(import.meta.dir, '../../graphs/release/release-loop.yaml'), {
      runId: 'r', input: { version: RECOVER_VERSION, branchCut: true }, pinChildUniverse: true, quiet: true,
      ...(oldGraph ? { releaseCheckout: { root: oldCheckout, commit: seat.cut } } : {}),
      deps: { root, runBash },
    });
    expect(initial.status).toBe('failed');
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({ graphId: 'release-loop', runId: 'r', status: 'failed' });
    failInitialGate = false;
    mkdirSync(join(root, 'release', RECOVER_VERSION), { recursive: true });
    // The gate runner itself is stubbed, so write its measured failure ledger explicitly for resume planning.
    const priorFailure = 'tests/changed.test.ts > prior failure';
    writeFileSync(join(root, 'release', RECOVER_VERSION, 'gate-failures.json'),
      JSON.stringify({ commit: seat.cut, failures: [priorFailure], errors: [] }));
    // No fake cutBranch and no --command-root (GOODHART): stages 1-2 are the real `release cut-branch --append`
    // — the dry-run plans the fast-forward, the append cherry-picks in a temporary worktree and pushes the
    // bare origin for real (a local push to refs/heads/release/* works here). Stage 3 then needs a checkout
    // whose HEAD is the appended tip, and the operator checkout never moves: recover must prepare its own
    // temporary checkout, or production would stop with «differs from cut tip».
    // This is the real recovery dependency shape: origin operations are rooted at the operator checkout, while
    // resumed graph commands must run from the appended cut-tip worktree. A single git callback must not make
    // command-root verification accidentally inspect the operator checkout's older HEAD.
    const repoGit = (args: string[]) => seatGit(seat.work, ...args);
    const result = await invokeRecover(['--run', 'r', '--pick', seat.pick, '--repo-root', seat.work],
      { root, repo: seat.work, git: repoGit, runBash });
    if (!result.ok) throw new Error(result.error ?? 'recover failed');
    expect(process.exitCode).toBe(0);
    // The three stages ran in this order, and the first only planned the append.
    expect(result.stages.map((stage) => stage.stage)).toEqual(['append-dry-run', 'append', 'resume']);
    expect(result.stages.map((stage) => stage.outcome)).toEqual(['ok', 'ok', 'ok']);
    expect(result.resume?.partial).toMatchObject({ requested: true, applied: true, plannedFiles: ['tests/changed.test.ts'], priorCommit: seat.cut });
    // The repair reached origin through the real push: release/9.9.9 moved to a tip that carries the picked fix.
    const tip = seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);
    expect(tip).not.toBe(seat.cut);
    expect(seatGit(seat.origin, 'show', `${tip}:tests/changed.test.ts`)).toBe('export const measured = "repair";');
    expect((JSON.parse(seatGit(seat.origin, 'show', `${tip}:package.json`)) as { version: string }).version).toBe(RECOVER_VERSION);
    expect(result.stages[1]!.commit).toBe(tip);
    // The resume stage is ok without any fake checkout, and the graph ran from the origin tip (GOODHART evidence).
    expect(result.stages[2]).toMatchObject({ from: 'gate', gatePlan: 'partial', commit: tip });
    const run = JSON.parse(readFileSync(statePath, 'utf8')) as { nodes: Array<{ nodeId: string; output: string }> };
    const parentGraphNodeIds = new Set(run.nodes.map((node) => node.nodeId));
    const parentDispatches = graphCalls.filter((call) => call.graphId === 'release-loop' && parentGraphNodeIds.has(call.nodeId));
    expect(parentDispatches[0]?.nodeId).toBe('gate');
    expect(parentDispatches.length).toBeGreaterThan(0);
    expect(parentDispatches.every((call) => call.runId === 'r')).toBe(true);
    expect(parentDispatches.every((call) => call.commandHead === tip)).toBe(true);
    // The saved run names the repaired commit and keeps the previous one as refreshedFrom.
    expect(JSON.parse(run.nodes.find((node) => node.nodeId === 'cut-branch')!.output.trim().split('\n').at(-1)!))
      .toMatchObject({ commit: tip, refreshedFrom: seat.cut });
    // The attempt ledger keeps its format (attempts of timestamps) and gains the per-stage results.
    const ledger = JSON.parse(readFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), 'utf8')) as
      { version: string; runId: string; priorCountKnown: boolean; attempts: string[]; recoveries: Array<{ stage: string; outcome: string }> };
    expect(ledger).toMatchObject({ version: RECOVER_VERSION, runId: 'r', priorCountKnown: true });
    expect(ledger.attempts).toHaveLength(1);
    expect(ledger.attempts.every((at) => Number.isFinite(Date.parse(at)))).toBe(true);
    expect(ledger.recoveries.map((stage) => [stage.stage, stage.outcome]))
      .toEqual([['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'ok']]);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RESUME-LIFECYCLE-AUTO E4: replaying one merge SHA appends and resumes once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-landing-dedupe-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root);
  writeRecoverRun(root, 'r', seat.cut);
  mkdirSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts'), { recursive: true });
  writeFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'),
    JSON.stringify({ version: RECOVER_VERSION, runId: 'r', attempts: [] }));
  let graphCalls = 0;
  try {
    const deps: RecoverReleaseDeps = { root, repo: seat.work,
      graph: async () => { graphCalls++; return { status: 'done', runId: 'r' } as never; } };
    const first = await invokeRecoverLanding(['--run', 'r', '--merge', seat.pick, '--repo-root', seat.work, '--no-partial'], deps);
    const tipAfterFirst = seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);
    const second = await invokeRecoverLanding(['--run', 'r', '--merge', seat.pick, '--repo-root', seat.work, '--no-partial'], deps);
    const tipAfterSecond = seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);

    expect(first).toMatchObject({ duplicate: false, runId: 'r', version: RECOVER_VERSION, fromNode: 'export-check',
      stages: [{ stage: 'append-dry-run', outcome: 'ok', pick: [seat.pick] },
        { stage: 'append', outcome: 'ok', pick: [seat.pick] }, { stage: 'resume', outcome: 'ok', pick: [seat.pick] }] });
    expect(first.resume?.partial).toMatchObject({ requested: false });
    expect(second).toMatchObject({ duplicate: true, runId: 'r', version: RECOVER_VERSION, fromNode: 'export-check' });
    expect(second.stages.map(({ stage, outcome }) => [stage, outcome])).toEqual([['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'ok']]);
    expect(tipAfterFirst).not.toBe(seat.cut);
    expect(tipAfterSecond).toBe(tipAfterFirst);
    expect(graphCalls).toBe(1);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RESUME-LIFECYCLE-AUTO E4: merge SHA inside a multi-pick recovery is deduped without append or resume', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-landing-multipick-dedupe-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root);
  writeRecoverRun(root, 'r', seat.cut);
  mkdirSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts'), { recursive: true });
  const picks = ['f'.repeat(40), seat.pick];
  writeFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), JSON.stringify({
    version: RECOVER_VERSION, runId: 'r', attempts: [], recoveries: [
      { stage: 'append-dry-run', outcome: 'ok', at: '2026-10-28T00:00:00.000Z', pick: picks },
      { stage: 'append', outcome: 'ok', at: '2026-10-28T00:01:00.000Z', branch: `release/${RECOVER_VERSION}`, commit: 'a'.repeat(40), pick: picks },
      { stage: 'resume', outcome: 'ok', at: '2026-10-28T00:02:00.000Z', from: 'export-check', pick: picks },
    ],
  }));
  let graphCalls = 0;
  let cutCalls = 0;
  try {
    const deps: RecoverReleaseDeps = { root, repo: seat.work,
      graph: async () => { graphCalls++; return { status: 'done', runId: 'r' } as never; },
      cutBranch: () => { cutCalls++; throw new Error('duplicate landing must not append'); },
    };
    const duplicate = await invokeRecoverLanding(['--run', 'r', '--merge', seat.pick, '--repo-root', seat.work, '--no-partial'], deps);

    expect(duplicate).toMatchObject({ duplicate: true, runId: 'r', version: RECOVER_VERSION, fromNode: 'export-check' });
    expect(duplicate.stages.map(({ stage, outcome, pick }) => [stage, outcome, pick])).toEqual([
      ['append-dry-run', 'ok', picks], ['append', 'ok', picks], ['resume', 'ok', picks],
    ]);
    expect(cutCalls).toBe(0);
    expect(graphCalls).toBe(0);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RECOVER-ONE-CMD: a failing stage stops the command — the later stages never run and the ledger keeps the failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-stop-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const cut = 'a'.repeat(40);
  const pick = 'b'.repeat(40);
  const saved = writeRecoverRun(root, 'r', cut);
  const cutCalls: Array<{ append?: boolean; dryRun?: boolean }> = [];
  let graphCalls = 0;
  const cutBranch = (options: CutBranchOptions) => {
    cutCalls.push({ ...(options.append === undefined ? {} : { append: options.append }), ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }) });
    if (options.dryRun !== true) throw new Error(`release/${RECOVER_VERSION} remote tip moved — fast-forward refused (no force push)`);
    return { branch: `release/${RECOVER_VERSION}`, commit: null, dryRun: true };
  };
  try {
    const result = await invokeRecover(['--run', 'r', '--pick', pick, '--repo-root', root],
      { root, cutBranch, graph: async () => { graphCalls++; return { status: 'done', runId: 'r' } as never; } });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('append 단계에서 멈췄다');
    expect(result.error).toContain('resume 단계는 실행하지 않았다');
    expect(process.exitCode).toBe(1);
    // The dry-run ran, the append failed, and the resume was never reached.
    expect(cutCalls).toEqual([{ append: true, dryRun: true }, { append: true }]);
    expect(graphCalls).toBe(0);
    const ledger = JSON.parse(readFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), 'utf8')) as
      { attempts: string[]; recoveries: Array<{ stage: string; outcome: string; reason?: string }> };
    expect(ledger.recoveries.map((stage) => [stage.stage, stage.outcome])).toEqual([['append-dry-run', 'ok'], ['append', 'failed']]);
    expect(ledger.recoveries[1]!.reason).toContain('fast-forward refused');
    // A stopped recovery consumes no resume attempt and leaves the saved run untouched.
    expect(ledger.attempts).toEqual([]);
    expect(readFileSync(saved.statePath, 'utf8')).toBe(saved.original);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RECOVER-PREFLIGHT: a run the resume would refuse never moves release/<v> — the refusals are read-only before the append', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-preflight-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root);
  writeRecoverRun(root, 'r', seat.cut);
  const cutCalls: Array<{ append?: boolean; dryRun?: boolean }> = [];
  const cutBranch = (options: CutBranchOptions) => {
    cutCalls.push({ ...(options.append === undefined ? {} : { append: options.append }), ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }) });
    throw new Error('append must not run for a refused run');
  };
  const refuse = async (args: string[]) => invokeRecover(args,
    { root, repo: seat.work, cutBranch, graph: async () => ({ status: 'done', runId: 'r' }) as never });
  const statePath = join(root, 'graph-runs', 'release-loop', 'r.json');
  const branchAt = (): string => seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);
  try {
    // A finished run is refused before any append — the branch stays on the cut.
    writeFileSync(statePath, JSON.stringify({ ...(JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>), status: 'done' }));
    let refused = await refuse(['--run', 'r', '--pick', seat.pick, '--repo-root', seat.work, '--no-partial']);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('is done — only a failed run is recovered; release/9.9.9 was not moved');
    expect(branchAt()).toBe(seat.cut);
    // A --from later than export-check is refused the same read-only way.
    writeFileSync(statePath, JSON.stringify({ ...(JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>), status: 'failed' }));
    refused = await refuse(['--run', 'r', '--pick', seat.pick, '--from', 'gate', '--repo-root', seat.work, '--no-partial']);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('--from gate is later than export-check');
    expect(refused.error).toContain('was not moved');
    // A --from that is not on the saved path is refused too.
    refused = await refuse(['--run', 'r', '--pick', seat.pick, '--from', 'tui', '--repo-root', seat.work, '--no-partial']);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('--from tui is not a node on the saved path of r');
    // Every refusal happened before the append: no stage ran, no ledger was written, the branch never moved.
    expect(cutCalls).toEqual([]);
    expect(branchAt()).toBe(seat.cut);
    expect(existsSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'))).toBe(false);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RECOVER-REENTRY: a second recover with the same --pick reads the ledger append-ok and resumes without appending again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-reentry-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root);
  writeRecoverRun(root, 'r', seat.cut);
  const args = ['--run', 'r', '--pick', seat.pick, '--repo-root', seat.work, '--no-partial'];
  const graphCalls: Array<{ fromNodeId?: string; cutTip?: string }> = [];
  try {
    // First recover: the append lands on origin for real, then the resume stage fails (the graph explodes) and stops.
    const first = await invokeRecover(args, { root, repo: seat.work, graph: async () => { throw new Error('gate exploded'); } });
    expect(first.ok).toBe(false);
    expect(first.error).toContain('resume 단계에서 멈췄다');
    expect(first.stages.map((stage) => [stage.stage, stage.outcome]))
      .toEqual([['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'failed']]);
    const tip = seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);
    expect(tip).not.toBe(seat.cut);
    // Second recover with the same --pick: the ledger already carries the append-ok at the branch tip, so
    // cut-branch's «pick … is already in release/9.9.9» refusal is never reached — only the resume runs again.
    const second = await invokeRecover(args, { root, repo: seat.work, graph: async (_path, options) => {
      graphCalls.push({ ...(options?.fromNodeId === undefined ? {} : { fromNodeId: options.fromNodeId }),
        ...(options?.releaseCommandSource?.cutTip === undefined ? {} : { cutTip: options.releaseCommandSource.cutTip }) });
      return { status: 'done', runId: 'r' } as never;
    } });
    expect(second.ok).toBe(true);
    expect(second.stages.map((stage) => stage.stage)).toEqual(['resume']);
    expect(second.stages.map((stage) => stage.outcome)).toEqual(['ok']);
    expect(second.stages[0]).toMatchObject({ from: 'export-check', commit: tip });
    // The branch was not appended twice: origin still ends at the first recover's tip, and the graph ran from it.
    expect(seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`)).toBe(tip);
    expect(graphCalls).toEqual([{ fromNodeId: 'export-check', cutTip: tip }]);
    // The ledger keeps the first recover's stages and gains only the second resume.
    const ledger = JSON.parse(readFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), 'utf8')) as
      { attempts: string[]; recoveries: Array<{ stage: string; outcome: string; commit?: string }> };
    expect(ledger.recoveries.map((stage) => [stage.stage, stage.outcome]))
      .toEqual([['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'failed'], ['resume', 'ok']]);
    expect(ledger.recoveries[1]!.commit).toBe(tip);
    expect(ledger.attempts).toHaveLength(2);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RECOVER-REENTRY: a second recover with a different --pick appends the new repair — the old append-ok never skips it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-reentry-diff-pick-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root);
  // A second, different repair on main: the operator re-picks this one after the first resume failed.
  writeFileSync(join(seat.work, 'fix2.txt'), 'fix2\n');
  seatGit(seat.work, 'add', 'fix2.txt');
  seatGit(seat.work, 'commit', '-q', '-m', `fix2 for ${RECOVER_VERSION}`);
  const pick2 = seatGit(seat.work, 'rev-parse', 'HEAD');
  seatGit(seat.work, 'push', '-q', 'origin', 'main');
  writeRecoverRun(root, 'r', seat.cut);
  const graphCalls: Array<{ fromNodeId?: string; cutTip?: string }> = [];
  try {
    // First recover with --pick A: the append lands on origin for real, then the resume stage fails and stops.
    const first = await invokeRecover(['--run', 'r', '--pick', seat.pick, '--repo-root', seat.work, '--no-partial'],
      { root, repo: seat.work, graph: async () => { throw new Error('gate exploded'); } });
    expect(first.ok).toBe(false);
    expect(first.stages.map((stage) => [stage.stage, stage.outcome]))
      .toEqual([['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'failed']]);
    const tipA = seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);
    // The ledger's append-ok names the pick list it appended.
    const ledgerAfter = JSON.parse(readFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), 'utf8')) as
      { recoveries: Array<{ stage: string; outcome: string; pick?: string[] }> };
    expect(ledgerAfter.recoveries[1]).toMatchObject({ stage: 'append', outcome: 'ok', pick: [seat.pick] });
    // Second recover with --pick B: the ledger append-ok is for A, not B — B must be appended onto A's tip
    // and pushed, not skipped as a re-entry.
    const second = await invokeRecover(['--run', 'r', '--pick', pick2, '--repo-root', seat.work, '--no-partial'],
      { root, repo: seat.work, graph: async (_path, options) => {
        graphCalls.push({ ...(options?.fromNodeId === undefined ? {} : { fromNodeId: options.fromNodeId }),
          ...(options?.releaseCommandSource?.cutTip === undefined ? {} : { cutTip: options.releaseCommandSource.cutTip }) });
        return { status: 'done', runId: 'r' } as never;
      } });
    expect(second.ok).toBe(true);
    expect(second.stages.map((stage) => stage.stage)).toEqual(['append-dry-run', 'append', 'resume']);
    expect(second.stages.map((stage) => stage.outcome)).toEqual(['ok', 'ok', 'ok']);
    const tipB = seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`);
    expect(tipB).not.toBe(tipA);
    // The new repair reached origin through the real push, on top of the first one.
    expect(seatGit(seat.origin, 'show', `${tipB}:fix.txt`)).toBe('fix');
    expect(seatGit(seat.origin, 'show', `${tipB}:fix2.txt`)).toBe('fix2');
    expect(second.stages[1]!.commit).toBe(tipB);
    // The graph resumed from the new tip, and the run names it.
    expect(graphCalls).toEqual([{ fromNodeId: 'export-check', cutTip: tipB }]);
    const ledger = JSON.parse(readFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), 'utf8')) as
      { attempts: string[]; recoveries: Array<{ stage: string; outcome: string; commit?: string; pick?: string[] }> };
    expect(ledger.recoveries.map((stage) => [stage.stage, stage.outcome]))
      .toEqual([['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'failed'], ['append-dry-run', 'ok'], ['append', 'ok'], ['resume', 'ok']]);
    expect(ledger.recoveries[4]).toMatchObject({ stage: 'append', outcome: 'ok', commit: tipB, pick: [pick2] });
    expect(ledger.attempts).toHaveLength(2);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('RELEASE-RECOVER-REENTRY: a repair the branch already carries stops with the direct-resume guidance in the error and the ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-recover-already-in-'));
  setElanousConfigDir(root);
  const previousExit = process.exitCode;
  const seat = buildRecoverSeat(root);
  writeRecoverRun(root, 'r', seat.cut);
  // A hand-run append already fast-forwarded release/9.9.9 to the pick — no recover ledger exists for it.
  seatGit(seat.work, 'push', '-q', 'origin', `${seat.pick}:refs/heads/release/${RECOVER_VERSION}`);
  const cutCalls: Array<{ append?: boolean; dryRun?: boolean }> = [];
  const cutBranch = (options: CutBranchOptions) => {
    cutCalls.push({ ...(options.append === undefined ? {} : { append: options.append }), ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }) });
    return { branch: `release/${RECOVER_VERSION}`, commit: null, dryRun: true };
  };
  try {
    const result = await invokeRecover(['--run', 'r', '--pick', seat.pick, '--repo-root', seat.work, '--no-partial'],
      { root, repo: seat.work, cutBranch, graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(result.ok).toBe(false);
    // The human's next step is named in the stop error and in the ledger: resume directly, nothing was appended.
    expect(result.error).toContain('is already in release/9.9.9');
    expect(result.error).toContain('release resume --run r --from export-check');
    expect(result.error).toContain('append · resume 단계는 실행하지 않았다');
    expect(cutCalls).toEqual([]);
    expect(seatGit(seat.origin, 'rev-parse', `refs/heads/release/${RECOVER_VERSION}`)).toBe(seat.pick);
    const ledger = JSON.parse(readFileSync(join(root, 'release', RECOVER_VERSION, 'resume-attempts', 'r.json'), 'utf8')) as
      { attempts: string[]; recoveries: Array<{ stage: string; outcome: string; reason?: string }> };
    expect(ledger.recoveries.map((stage) => [stage.stage, stage.outcome])).toEqual([['append-dry-run', 'failed']]);
    expect(ledger.recoveries[0]!.reason).toContain('release resume --run r --from export-check');
    expect(ledger.attempts).toEqual([]);
  } finally {
    process.exitCode = previousExit ?? 0;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('GATE-RESUME-STALLED-ONLY: same-commit resume reconstructs an incomplete graph record from shard receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-incomplete-gate-record-'));
  setElanousConfigDir(root);
  const tests = ['src/complete.test.ts', 'src/stalled.test.ts'];
  const saved = writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', commit: SHA }));
  writeInterruptedShardReceipts(root);
  try {
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate' }, { root, git: gitStub, isAncestor: () => true,
      gateTestsAtCommit: () => tests,
      closureTree: () => ({ files: tests }) as never,
      graph: async () => ({ status: 'done', runId: 'r' }) as never });
    expect(resumed.partial).toMatchObject({ requested: true, applied: true, files: 1, priorCommit: SHA });
    expect(JSON.parse(readFileSync(partialPlanPath(root, VERSION), 'utf8'))).toMatchObject({
      kind: 'recheck', forCommit: SHA, files: ['src/stalled.test.ts'], stalledFiles: ['src/stalled.test.ts'],
      priorFailures: [], priorErrors: [], preservedShardCount: 1,
    });
    expect(resumed.state.runId).toBe('r');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('E11 c159bb8d ledger replay carries completed same-run shards before train receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'e11-same-run-ledger-'));
  const repo = join(root, 'repo');
  const version = '1.0.1', previousVersion = '1.0.0', runId = 'c159bb8d-replay';
  const imageDigest = `sha256:${'c'.repeat(64)}`;
  const files = Array.from({ length: 80 }, (_, index) => `src/pod-${index}.test.ts`);
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  try {
    mkdirSync(repo, { recursive: true });
    for (const [path, body] of Object.entries({
      'bun.lock': 'lockfileVersion = 1\n',
      'apps/pwa/bun.lock': 'lockfileVersion = 1\n',
      'package.json': '{"name":"e11-ledger-replay","version":"1.0.1"}\n',
      'apps/pwa/package.json': '{"name":"e11-ledger-replay-pwa","version":"1.0.1"}\n',
      'docker/harness/Dockerfile': 'FROM ubuntu:24.04\n',
    })) {
      const target = join(repo, path);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, body);
    }
    installReleaseRecipes(repo);
    for (const file of files) {
      const target = join(repo, file);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, "import { test } from 'bun:test'; test('passes', () => {});\n");
    }
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=E11 fixture', '-c', 'user.email=e11@example.invalid', 'commit', '-qm', 'same-run ledger fixture');
    const commit = git('rev-parse', 'HEAD');
    const pins = gateSourcePins(repo, commit)!;
    const lockfileHash = gateLockfileHashAtCommit(repo, commit)!;
    const envFingerprint = gateEnvFingerprint(process.env);
    const runtimeIdentity = { bunVersion: '1.4.2', platform: 'linux', architecture: 'x64', envFingerprint,
      baseImageDigest: `sha256:${'a'.repeat(64)}` };
    const receiptRoot = join(root, 'release', version, 'gate-logs', 'cut', 'receipts');
    const recipe = { graphEntry: 'gate-entry-v1', recipeCommand: 'bun scripts/release-loop/gate-node.ts --json', recipeTimeoutMs: 14_400_000 };
    const saveLedger = (drift: false | 'image' | 'lock' = false) => {
      rmSync(receiptRoot, { recursive: true, force: true });
      const cutLogs = join(root, 'release', version, 'gate-logs', 'cut');
      mkdirSync(cutLogs, { recursive: true });
      writeFileSync(join(cutLogs, 'shards.json'), JSON.stringify({ v: 1, version,
        updatedAt: '2026-11-08T07:00:00.000Z', shards: files.map((_file, index) => ({
          id: `pod-${index}`, state: index === 17 ? 'timeout' : 'done', host: 'aws2' })) }));
      for (const [index, file] of files.entries()) {
        const id = `pod-${index}`;
        const receiptImage = drift === 'image' ? `sha256:${'d'.repeat(64)}` : imageDigest;
        const receiptLock = drift === 'lock' ? 'f'.repeat(64) : lockfileHash;
        writeFileSync(join(cutLogs, `${id}.json`), JSON.stringify({ commit, files: [file], imageDigest: receiptImage }));
        const common = { version, graphRunId: runId, ...pins, ...recipe, id, files: [file], head40: commit,
          base40: commit, host: 'aws2', envKey: gateShardRuntimeIdentityKey(runtimeIdentity, receiptLock)!,
          envFingerprint, imageDigest: receiptImage, lockfileHash: receiptLock, runtimeIdentity,
          testedFileHashes: gateTestedFileHashesAtCommit(repo, commit, [file])!,
          measuredAt: '2026-11-08T07:00:00.000Z', attempt: 1 };
        if (index === 17) {
          markGateShardUnmeasured(receiptRoot, { ...common, status: 'unmeasured', failureIds: [], errorIds: [],
            evidencePath: 'pending', evidenceSha256: '0'.repeat(64) });
        } else {
          saveGateShardResult(receiptRoot, { receipt: { ...common, status: 'complete', failureIds: [], errorIds: [],
            executions: [{ branch: '', attemptId: `attempt-${index}`, host: 'aws2', imageDigest: receiptImage, runtimeIdentity }],
            evidencePath: 'pending', evidenceSha256: '0'.repeat(64) },
          runs: [{ output: '1 pass', rc: 0, pass: 1, fail: 0, errors: 0, ran: 1, files: 1,
            passedIds: [`${file} > passes`] }] });
        }
      }
    };
    mkdirSync(join(root, 'release', previousVersion), { recursive: true });
    writeFileSync(join(root, 'release', previousVersion, 'release.json'), JSON.stringify({ sourceCommit: commit }));
    writeFileSync(join(root, 'release', previousVersion, 'gate-failures.json'), JSON.stringify({ commit, failures: [], errors: [] }));
    mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
    writeFileSync(join(root, 'graph-runs', 'release-loop', `${runId}.json`), JSON.stringify({ graphId: 'release-loop', runId,
      graphSnapshot: { graphSha: pins.graphSha, recipesSha: pins.recipeSha } }));
    writeGateImagePin(gateImagePinPath(root, version, runId), runId, imageDigest,
      `elanous-harness:${commit.slice(0, 12)}`, commit);
    const selections: string[][] = [];
    const runner: GateRunner = {
      async localCommand() { return { rc: 0, output: '' }; },
      async command(cmd, args) {
        if (cmd === 'git' && args[0] === 'rev-parse') return { rc: 0, output: 'true\n' };
        if (cmd === 'git' && args[0] === 'show-ref') return { rc: 1, output: '' };
        if (cmd === 'git' && args[0] === 'ls-files') return { rc: 0, output: `${args.slice(3).join('\0')}\0` };
        return { rc: 0, output: '' };
      },
      async sweep(_tree, _logDir, _pod, only) {
        selections.push(only ? [...only] : [...files]);
        return { rc: 0, output: '1 pass\n0 fail\nRan 1 test across 1 file.\n' };
      },
      async add() {}, async remove() {}, async snapshot() {}, async removeSnapshot() {},
    };
    const plan = () => prepareSameRunGateRecheck({ graphId: 'release-loop', nodeId: 'gate-same-run-recheck', runId,
      input: { version, previousVersion }, outputs: { gate: { outcome: 'error', commit,
        error: 'remote gate refused: HQ shard result batch is incomplete (pod-17)' },
      cutoff: { baseline: { sha: commit } } } }, { repo, roots: [root], ledgerRoot: root,
      existsAtCommit: (_repo, _commit, file) => files.includes(file) });
    const run = async (identityImage = imageDigest) => judgeGate({ repo, commit, version, baselineVersion: previousVersion,
      baselineCommit: commit, instanceRoot: root, ledgerRoot: root, graphRunId: runId,
      pod: { pool: 'aws2', shards: 80 } }, runner, () => identityImage,
    () => ({ ...runtimeIdentity, imageDigest: identityImage }));
    saveLedger();
    const sameIdentityPlan = plan();
    expect(sameIdentityPlan).toMatchObject({ outcome: 'ok', reusedShardCount: 79,
      remeasureFiles: [files[17]] });
    await run();
    const sameIdentitySelection = selections[0];
    saveLedger('image');
    rmSync(partialPlanPath(root, version), { force: true });
    const changedImagePlan = plan();
    saveLedger('lock');
    rmSync(partialPlanPath(root, version), { force: true });
    const changedLockPlan = plan();
    // Source: a receipt image/lock mismatch must fail closed by discarding all 80 reused shards and remeasuring the full set.
    for (const driftPlan of [changedImagePlan, changedLockPlan]) {
      expect(driftPlan).toMatchObject({ outcome: 'ok', reusedShardCount: 0, fullSweepFallback: true });
      expect(driftPlan.remeasureFiles).toHaveLength(files.length);
      expect([...(driftPlan.remeasureFiles ?? [])].sort()).toEqual([...files].sort());
    }
    expect(sameIdentitySelection).toEqual([files[17]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

// ── RELEASE-RESUME-SAME-RUN: `--cut-commit` 고정 런을 수리 커밋을 얹은 새 컷으로 «같은 runId» 에서 재개 ──
// 실제 git 저장소·실제 resumeReleaseRun(그래프 러너). 기대값은 이 시험의 독립 리터럴(노드 순서·상태·입력 칸).
async function pinnedFailedRun(label: string): Promise<{ root: string; checkout: string; git: (args: string[]) => string; cut: string; runId: string;
  nodeCalls: string[]; runBash: NonNullable<NonNullable<Parameters<typeof runGraph>[1]>['deps']>['runBash']; statePath: string }> {
  const root = mkdtempSync(join(tmpdir(), `release-repin-${label}-`));
  const checkout = join(root, 'cut-checkout');
  mkdirSync(join(checkout, 'node_modules'), { recursive: true });
  mkdirSync(join(checkout, 'apps', 'pwa', 'node_modules'), { recursive: true });
  const graphPath = installCutCommitResumeSimulation(checkout);
  seatGit(checkout, 'init', '-q');
  seatGit(checkout, 'config', 'user.name', 'Release repin simulation');
  seatGit(checkout, 'config', 'user.email', 'release-repin-simulation@example.invalid');
  seatGit(checkout, 'add', 'graphs');
  seatGit(checkout, 'commit', '-q', '-m', 'cut simulation graph');
  const cut = seatGit(checkout, 'rev-parse', 'HEAD');
  const remote = join(root, 'origin.git');
  mkdirSync(remote, { recursive: true });
  seatGit(remote, 'init', '--bare', '-q');
  seatGit(checkout, 'remote', 'add', 'origin', remote);
  setElanousConfigDir(root);
  configureTraffic(root);
  let tuiFails = true;
  const nodeCalls: string[] = [];
  const runBash: NonNullable<NonNullable<Parameters<typeof runGraph>[1]>['deps']>['runBash'] = async (_body, runOptions) => {
    const contextPath = runOptions.env?.ELANOUS_GRAPH_CONTEXT;
    const context = contextPath ? JSON.parse(readFileSync(contextPath, 'utf8')) as { nodeId?: string } : {};
    const nodeId = String(context.nodeId ?? 'unknown');
    nodeCalls.push(nodeId);
    if (nodeId === 'tui' && tuiFails) { tuiFails = false; return { exitCode: 1, stdout: JSON.stringify({ outcome: 'fail' }), stderr: '' }; }
    return { exitCode: 0, stdout: JSON.stringify(nodeId === 'version-release' ? { outcome: 'ok', version: VERSION, commit: cut } : { outcome: 'ok', nodeId }), stderr: '' };
  };
  const first = await runGraph(graphPath, { input: { version: VERSION, branchCut: false, cutCommit: cut }, deps: { root, runBash } });
  expect(first.status).toBe('failed');
  expect(nodeCalls).toEqual(['version-release', 'cutoff', 'gate', 'tui']);
  nodeCalls.length = 0;
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
    if (result.status !== 0 || result.error) throw new Error(`git ${args[0]} failed: ${result.stderr || result.error}`);
    return result.stdout.trim();
  };
  return { root, checkout, git, cut, runId: first.runId, nodeCalls, runBash, statePath: first.statePath! };
}

function appendRepairCommit(checkout: string, path: string): string {
  mkdirSync(join(checkout, dirname(path)), { recursive: true });
  writeFileSync(join(checkout, path), `repair ${path}\n`);
  seatGit(checkout, 'add', path);
  seatGit(checkout, 'commit', '-q', '-m', `repair ${path}`);
  return seatGit(checkout, 'rev-parse', 'HEAD');
}

test('RELEASE-RESUME-SAME-RUN: a code repair appended to a --cut-commit run resumes the SAME runId from the first cut consumer, keeping earlier results', async () => {
  const run = await pinnedFailedRun('code');
  try {
    const repaired = appendRepairCommit(run.checkout, 'src/repair.ts');
    expect(repaired).not.toBe(run.cut);
    const resumed = await resumeReleaseRun({ runId: run.runId, from: 'gate', repinCutCommit: repaired, commandRoot: run.checkout },
      { root: run.root, git: run.git, repo: run.checkout, runBash: run.runBash });
    expect(resumed.state.runId).toBe(run.runId);
    expect(resumed.state.status).toBe('done');
    // version-release 와 cutoff 는 다시 돌지 않는다(앞 성공 노드 승계) — 컷을 쓴 gate 부터 새 컷으로.
    expect(run.nodeCalls).toEqual(['gate', 'tui', 'known-issues']);
    expect(resumed.tip).toEqual({ version: VERSION, branch: 'cut-commit', from: run.cut, to: repaired, changed: true,
      statePath: run.statePath, backup: expect.stringContaining('.before-tip-') });
    // 바뀐 컷은 기록된다: 런 입력(새 sha · 옛 sha)과 version-release 출력(refreshedFrom), 그리고 되돌릴 백업 파일.
    const saved = JSON.parse(readFileSync(run.statePath, 'utf8')) as { input: Record<string, unknown>; nodes: Array<{ nodeId: string; output?: string }> };
    expect(saved.input).toMatchObject({ cutCommit: repaired, cutCommitRepinnedFrom: run.cut, branchCut: false });
    const cutOutput = saved.nodes.find((node) => node.nodeId === 'version-release')!.output!.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>).at(-1)!;
    expect(cutOutput).toMatchObject({ commit: repaired, refreshedFrom: run.cut });
    expect(existsSync(resumed.tip.backup!)).toBe(true);
  } finally { resetElanousConfigDir(); rmSync(run.root, { recursive: true, force: true }); }
}, 120_000);

test('RELEASE-RESUME-SAME-RUN: a code repair may not skip the cut consumers — refused before any change to the saved run', async () => {
  const run = await pinnedFailedRun('skip');
  try {
    const before = readFileSync(run.statePath, 'utf8');
    const codeFix = appendRepairCommit(run.checkout, 'src/repair.ts');
    await expect(resumeReleaseRun({ runId: run.runId, from: 'tui', repinCutCommit: codeFix, commandRoot: run.checkout },
      { root: run.root, git: run.git, repo: run.checkout, runBash: run.runBash })).rejects.toThrow('pinned cut of');
    await expect(resumeReleaseRun({ runId: run.runId, from: 'tui', repinCutCommit: codeFix, commandRoot: run.checkout },
      { root: run.root, git: run.git, repo: run.checkout, runBash: run.runBash })).rejects.toThrow('resume at gate or earlier');
    expect(readFileSync(run.statePath, 'utf8')).toBe(before); // 거부는 저장된 런을 건드리지 않는다
    expect(run.nodeCalls).toEqual([]);
  } finally { resetElanousConfigDir(); rmSync(run.root, { recursive: true, force: true }); }
}, 120_000);

test('RELEASE-RESUME-SAME-RUN: a tooling-only repair resumes at the failed node itself on the same runId', async () => {
  const run = await pinnedFailedRun('tooling');
  try {
    const toolingFix = appendRepairCommit(run.checkout, 'docs/release-note-fix.md');
    const resumed = await resumeReleaseRun({ runId: run.runId, from: 'tui', repinCutCommit: toolingFix, commandRoot: run.checkout },
      { root: run.root, git: run.git, repo: run.checkout, runBash: run.runBash });
    expect(resumed.state.runId).toBe(run.runId);
    expect(run.nodeCalls).toEqual(['tui', 'known-issues']);
    expect(resumed.tip).toMatchObject({ from: run.cut, to: toolingFix, changed: true, branch: 'cut-commit' });
  } finally { resetElanousConfigDir(); rmSync(run.root, { recursive: true, force: true }); }
}, 120_000);

test('RELEASE-RESUME-SAME-RUN: refused re-pins — not a descendant, absent commit, malformed sha, and a branch-cut run — leave the saved run byte-identical', async () => {
  const run = await pinnedFailedRun('refuse');
  try {
    const before = readFileSync(run.statePath, 'utf8');
    const deps = { root: run.root, git: run.git, repo: run.checkout, runBash: run.runBash };
    const base = { runId: run.runId, from: 'gate', commandRoot: run.checkout };
    // 기록된 컷의 자손이 아닌 커밋(부모 없는 별도 가지)
    seatGit(run.checkout, 'checkout', '-q', '--orphan', 'unrelated');
    writeFileSync(join(run.checkout, 'unrelated.txt'), 'x\n');
    seatGit(run.checkout, 'add', 'unrelated.txt');
    seatGit(run.checkout, 'commit', '-q', '-m', 'unrelated root');
    const unrelated = seatGit(run.checkout, 'rev-parse', 'HEAD');
    await expect(resumeReleaseRun({ ...base, repinCutCommit: unrelated }, deps)).rejects.toThrow('does not descend from the recorded release commit');
    await expect(resumeReleaseRun({ ...base, repinCutCommit: 'a'.repeat(40) }, deps)).rejects.toThrow('git rev-parse failed');
    for (const bad of ['abc1234', 'not-a-sha', `${run.cut.slice(0, 39)}`]) {
      await expect(resumeReleaseRun({ ...base, repinCutCommit: bad }, deps)).rejects.toThrow('must be a full 40-hex commit');
    }
    expect(readFileSync(run.statePath, 'utf8')).toBe(before);
    expect(run.nodeCalls).toEqual([]);
  } finally { resetElanousConfigDir(); rmSync(run.root, { recursive: true, force: true }); }
}, 120_000);

test('RELEASE-RESUME-SAME-RUN: --repin-cut-commit on a branch-cut (release/<v>) run is refused with the cut-branch --append remedy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-repin-branchcut-'));
  setElanousConfigDir(root);
  const saved = writeFailedRun(root);
  try {
    const commandRoot = createPreflightCommandRoot(root);
    await expect(planResumeReleaseRun({ runId: 'r', from: 'tui', commandRoot, repinCutCommit: 'b'.repeat(40) }, { root, git: gitStub }))
      .rejects.toThrow('is for --cut-commit pinned runs');
    expect(readFileSync(saved.statePath, 'utf8')).toBe(saved.original);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-RESUME-AFTER-CUT-PUSHED: --from cut-branch refuses a re-cut and --from gate-image-prebuild resumes the saved run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-prebuild-'));
  setElanousConfigDir(root);
  const commandRoot = createPreflightCommandRoot(root);
  try {
    // New-format failed run: the cut landed (cut-branch ok, branch pushed) and the pod prebuild failed.
    const saved = writeFailedRun(root, 'r', JSON.stringify({ outcome: 'error', error: 'cut gate image prebuild failed: pool-a image build timed out' }));
    const state = JSON.parse(readFileSync(saved.statePath, 'utf8')) as { input: Record<string, unknown>; path: string[]; nodes: Array<Record<string, unknown>>; executed: number };
    state.input.gatePodPool = 'pool-a';
    state.input.gateImagePin = 'cut-commit';
    state.input.previousVersion = '0.2.18';
    state.path = ['cut-branch', 'gate-image-prebuild', 'failed'];
    state.nodes = [
      { nodeId: 'cut-branch', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'ok', version: VERSION, commit: SHA, branch: `release/${VERSION}` }) },
      { nodeId: 'gate-image-prebuild', ok: false, exit: 1, executed: true, output: JSON.stringify({ outcome: 'error', error: 'cut gate image prebuild failed: pool-a image build timed out' }) },
      { nodeId: 'failed', ok: true, exit: null, executed: false },
    ];
    state.executed = 2;
    writeFileSync(saved.statePath, JSON.stringify(state));
    mkdirSync(join(root, 'release', VERSION), { recursive: true });
    // Re-cutting the already-pushed branch stays refused under the new node id.
    await expect(resumeReleaseRun({ runId: 'r', from: 'cut-branch', commandRoot }, { root, git: gitStub, isAncestor: () => true }))
      .rejects.toThrow('would cut again');
    // The prebuild failure resumes at its own node and reaches the graph without re-cutting.
    const resumed = await resumeReleaseRun({ runId: 'r', from: 'gate-image-prebuild', commandRoot }, {
      root, git: gitStub, isAncestor: () => true,
      graph: async () => ({ status: 'done', runId: 'r' }) as never,
    });
    expect(resumed.state.status).toBe('done');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('RELEASE-RESUME-AFTER-CUT-PUSHED: real production commands and a real resume prove prebuild fail→ok with the cut kept to one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-prebuild-live-'));
  setElanousConfigDir(root);
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  seatGit(checkout, 'init', '-q');
  // package.json at the fork point already carries the release version: the real cut is an empty
  // owner commit ("Cut from main <sha>."), so no lockfile install runs inside the test.
  writeFileSync(join(checkout, 'package.json'), `${JSON.stringify({ name: 'release-prebuild-live', version: VERSION }, null, 2)}\n`);
  writeFileSync(join(checkout, 'file'), 'cut\n');
  installReleaseRecipes(checkout);
  // The resume preflight requires the installed-package layout at the command root.
  mkdirSync(join(checkout, 'node_modules'));
  mkdirSync(join(checkout, 'apps', 'pwa', 'node_modules'), { recursive: true });
  seatGit(checkout, 'add', '.');
  seatGit(checkout, 'commit', '-q', '-m', 'main');
  const mainTip = seatGit(checkout, 'rev-parse', 'HEAD');
  const origin = join(root, 'origin.git');
  seatGit(root, 'init', '-q', '--bare', origin);
  seatGit(checkout, 'remote', 'add', 'origin', origin);
  seatGit(checkout, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  writeFileSync(join(root, 'traffic.jsonl'), '');
  const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
  let cutCommands = 0;
  let prebuildBuilt = false;
  // Only the pod image build (the prebuild child process — the external build boundary) and the
  // downstream node plumbing are fakes. The cut and the prebuild production commands
  // (version-node.ts main) run for real against this repo, so the stored node records hold the
  // real command outputs, and resumeReleaseRun re-drives the real graph through them.
  const runProduction = (args: string[], deps: Parameters<typeof versionNodeMain>[2], contextLocation: string | undefined) => {
    const previousContext = process.env.ELANOUS_GRAPH_CONTEXT;
    if (contextLocation !== undefined) process.env.ELANOUS_GRAPH_CONTEXT = contextLocation;
    try { return versionNodeMain(args, checkout, deps); }
    finally {
      if (previousContext === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
      else process.env.ELANOUS_GRAPH_CONTEXT = previousContext;
    }
  };
  const runBash = async (body: string, opts?: { env?: Record<string, string | undefined> }) => {
    const contextLocation = opts?.env?.ELANOUS_GRAPH_CONTEXT;
    if (body.includes('version-node.ts release')) {
      cutCommands++;
      const output = runProduction(['release', '--no-prebuild', '--json'], {}, contextLocation);
      return { exitCode: output.outcome === 'ok' ? 0 : 1, stdout: `${JSON.stringify(output)}\n`, stderr: '' };
    }
    if (body.includes('version-node.ts gate-image-prebuild')) {
      const output = runProduction(['gate-image-prebuild', '--json'], {
        prebuildGateImage: (input) => prebuildBuilt
          ? { outcome: 'built', runId: input.runId, cutCommit: input.commit, digest: `sha256:${'d'.repeat(64)}`, eligiblePools: ['pool-a'] }
          : { outcome: 'failed', reason: 'pool-a image build timed out' },
      }, contextLocation);
      return { exitCode: output.outcome === 'ok' ? 0 : 1, stdout: `${JSON.stringify(output)}\n`, stderr: '' };
    }
    // Downstream scenario plumbing: readiness/traffic run as pass-through so the resume proceeds
    // past the prebuild; the failing cutoff ends the run. Only the prebuild claim is under test.
    if (body.includes('traffic-prep-node.ts') || body.includes('release-readiness.ts') || body.includes('traffic-node.ts traffic-cut-start'))
      return { exitCode: 0, stderr: '', stdout: `${JSON.stringify({ outcome: 'ok', version: VERSION, branch: `release/${VERSION}` })}\n` };
    return { exitCode: 1, stderr: '', stdout: '{"outcome":"fail"}\n' };
  };
  try {
    // RELEASE-TRAFFIC-PREP-T1H: the real cut-branch node holds without the T-1h traffic-prep receipt.
    await writeValidTrafficPrep(root, VERSION);
    const first = await runGraph(graphPath, { input: { version: VERSION, branchCut: true, branchCutBaseCommit: mainTip,
      gateExecutor: 'pod', gateImagePin: 'cut-commit', gatePodPool: 'pool-a' }, deps: { root, runBash } });
    expect(first.status).toBe('failed');
    expect(first.path).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'failed']);
    expect(cutCommands).toBe(1);
    const firstCut = JSON.parse(String(first.nodes.find((node) => node.nodeId === 'cut-branch')?.output));
    expect(firstCut).toMatchObject({ outcome: 'ok', kind: 'release', version: VERSION, branch: `release/${VERSION}` });
    // The cut record is real: the branch exists on the real origin at exactly that commit.
    const advertised = seatGit(checkout, 'ls-remote', '--heads', 'origin', `refs/heads/release/${VERSION}`).split(/\s+/)[0] ?? '';
    expect(advertised.toLowerCase()).toBe(String(firstCut.commit).toLowerCase());
    const firstPrebuild = JSON.parse(String(first.nodes.find((node) => node.nodeId === 'gate-image-prebuild')?.output));
    expect(firstPrebuild).toMatchObject({ outcome: 'error' });
    expect(String(firstPrebuild.error)).toContain('cut gate image prebuild failed: pool-a image build timed out');
    // The external build is repaired between attempts (the only fake boundary flips to built) and
    // the command root moves to the cut tip, as the real resume preflight requires.
    prebuildBuilt = true;
    seatGit(checkout, 'fetch', '-q', 'origin');
    seatGit(checkout, 'checkout', '-q', `release/${VERSION}`);
    const resumed = await resumeReleaseRun({ runId: first.runId, from: 'gate-image-prebuild', commandRoot: checkout },
      { root, runBash, repo: checkout, trafficFile: join(root, 'traffic.jsonl') });
    // The stored records prove the claim: the cut never re-ran, the prebuild failed then passed.
    expect(cutCommands).toBe(1);
    const resumedCut = JSON.parse(String(resumed.state.nodes.find((node) => node.nodeId === 'cut-branch')?.output));
    expect(resumedCut.commit).toBe(firstCut.commit);
    const resumedPrebuild = JSON.parse(String(resumed.state.nodes.find((node) => node.nodeId === 'gate-image-prebuild')?.output));
    expect(resumedPrebuild).toMatchObject({ outcome: 'ok', commit: firstCut.commit, gateImagePrebuild: { outcome: 'built' } });
    expect(resumed.state.path.slice(0, 4)).toEqual(['traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown']);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 120_000);
