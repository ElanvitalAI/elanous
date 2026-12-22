import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { withChecklistProof } from '../../test/helpers/checklist-proof.js';
import { Command } from 'commander';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { checklistHistory, listChecklist, devVersion, refRoots, type Checklist, type ChecklistItem } from '../release-loop/checklist.js';
import { CliUserError } from './cli-user-error.js';
import '../../scripts/release-loop/resume-test-traffic.js';
import { getSchedule, setSchedule } from '../release-loop/release-schedule.js';
import type { RehearsalDeps } from '../release-loop/rehearsal.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';
import { LIGHT_RC_DEFAULT_SHARDS, type LightRcResult } from '../release-loop/light-rc.js';
import type { ResumeReleaseDeps } from '../../scripts/release-loop/resume-release.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { debug } from '../debug/log.js';
import { runGraph } from '../graph-runner/runner.js';
import { psProcessStartMs } from '../harness/harness-stop.js';
import { prodInstanceRoot, releaseLedgerRoot } from '../instance/resolve.js';
import { codeRevision, setCodeRevisionRootForTesting } from '../version/code-revision.js';
import { enableLandingFreeze } from '../release-loop/landing-freeze.js';
import { fileLeaseStore, serializeLease } from '../hq/lease.js';
import type { HqDeps } from '../hq/hq.js';
import { DEFAULT_VERIFY_RAIL_ACTOR, formatResumeGatePlan, GATE_SHARD_JSON_PAGE_MAX_BYTES, isPrerelease, isReleaseVersion, planPublish, prepareRelease, PUBLIC_REPO_ABSENT, publishRelease, readVerifyDocsResult, registerReleaseCommands as registerReleaseCommandsImpl, runReleaseInstaller, tagRelease, verifyChecksums, verifyRelease, verifySelfUpdateEnv, releaseNotesPageUrl, type ReleaseManifest, type Runner } from './release-cli.js';
import { liveRailDoor } from '../kit/stage-ledger/rail-live.js';
import { readActiveForceReleaseRun } from './release-single-flight.js';
import { appendGateShardLedger, gateShardLedgerPath, readGateShardLedger, type GateShardLedgerRow } from '../release-loop/gate-shard-ledger.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { runGateNode } from '../../scripts/release-loop/gate-node.js';
import { knownGithubCaller } from '../../test/known-github-caller.js';

knownGithubCaller();

function approvedPaidCloudFacts(host: string): ResourceFacts {
  return {
    hosts: [{ host, roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'ok', priority: 1, ncpu: 2, note: null, source: 'test' }],
    warmPoolQuotas: {}, accounts: [], accountNames: {}, review: {} as ResourceFacts['review'], llm: {} as ResourceFacts['llm'], caps: {} as ResourceFacts['caps'],
  } as unknown as ResourceFacts;
}

const releaseCliTestCheckout = codeRevision() ?? '';
const verifiedMainForCliTests = releaseCliTestCheckout;

function scopeReleaseCliFreshnessTestBase(): void {
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE;
    process.env.ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE = releaseCliTestCheckout;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE;
    else process.env.ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE = previous;
  });
}

const frozenGateRunner = {
  command: async () => ({ rc: 0, output: '' }),
  localCommand: async () => ({ rc: 0, output: '' }),
  sweep: async () => ({ rc: 0, output: '' }),
  add: async () => {}, remove: async () => {}, snapshot: async () => {}, removeSnapshot: async () => {},
} as never;

const registerReleaseCommands: typeof registerReleaseCommandsImpl = (...args) => {
  const [program, releaseRunDeps = {}, landedDeps = {}, hqDeps = {}, lightRcDeps = {}, rehearsalDeps = {}, resumeDeps = {}, checklistEvidenceReader] = args;
  registerReleaseCommandsImpl(program, { assertCliCurrent: () => {}, ...releaseRunDeps }, landedDeps, hqDeps,
    lightRcDeps, rehearsalDeps, resumeDeps, checklistEvidenceReader, { listOpenPullRequests: () => [] });
};

test('cut-branch --append takes its checkout from --repo-root and forwards the main pick', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'release-append-cli-'));
  const program = new Command();
  const requests: unknown[] = [];
  registerReleaseCommands(program, {}, {}, {}, {}, {}, {
    cutBranch: options => {
      requests.push(options);
      return { branch: `release/${options.version}`, commit: options.pick[0]!, dryRun: false };
    },
  });
  const pick = 'a'.repeat(40);
  const version = '0.4.11';
  try {
    await program.parseAsync(['release', 'cut-branch', '--repo-root', repoRoot, '--version', version,
      '--pick', pick, '--append'], { from: 'user' });
    expect(requests).toEqual([expect.objectContaining({ repoRoot, version, append: true, pick: [pick] })]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('release resume plan shows corrupt shard IDs in the partial gate label', () => {
  expect(formatResumeGatePlan('partial', undefined, { requested: true, applied: true, files: 2,
    invalidatedShardIds: ['pod-2'] })).toBe('부분 gate 계획 2파일 · 손상 receipt 재측 pod-2');
});

function assertReleaseGateNodeRecipe(command: string, entrypoint: string): void {
  const expected = `bun ${entrypoint} --json`;
  if (command.trim() !== expected) throw new Error(`unexpected release gate recipe: ${command}`);
}

test('the release graph freeze probe records a changed gate recipe as a command failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-cli-bad-gate-recipe-'));
  const root = join(dir, 'state');
  const entrypoint = join(import.meta.dir, '../../scripts/release-loop/gate-node.ts');
  const graph = join(dir, 'release-loop.yaml');
  writeFileSync(graph, [
    'graph_id: release-loop-bad-recipe', 'version: 1', 'entry_node: gate', 'terminal_nodes: [failed]', 'nodes:',
    "  - { node_id: gate, kind: gate, recipe: 'cmd:gate', max_visits: 1 }", '  - { node_id: failed, kind: gate, max_visits: 1 }',
    'edges:', '  - { from: gate, on: outcome, map: { ok: failed, fail: failed, error: failed } }', '',
  ].join('\n'));
  writeFileSync(join(dir, 'recipes.yaml'), `gate:\n  command: 'echo "bun ${entrypoint} --json"'\n`);
  try {
    const state = await runGraph(graph, { runId: 'bad-gate-recipe', deps: { root, runBash: async (command) => {
      try {
        assertReleaseGateNodeRecipe(command, entrypoint);
        throw new Error('the altered recipe unexpectedly reached the gate invocation');
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('unexpected release gate recipe:'))
          return { stdout: '', stderr: error.message, exitCode: 127 };
        throw error;
      }
    } } });
    const gate = state.nodes.find((node) => node.nodeId === 'gate')!;
    expect(gate.ok).toBe(false);
    expect(gate.exit).toBe(127);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('release freeze probe rejects a changed gate recipe instead of substituting the gate node', () => {
  const entrypoint = join(import.meta.dir, '../../scripts/release-loop/gate-node.ts');
  expect(() => assertReleaseGateNodeRecipe(`echo "bun ${entrypoint} --json"`, entrypoint)).toThrow('unexpected release gate recipe');
  expect(() => assertReleaseGateNodeRecipe(`bun ${entrypoint} --json`, entrypoint)).not.toThrow();
});

const originalCwd = process.cwd();
afterEach(() => { if (process.cwd() !== originalCwd) process.chdir(originalCwd); });

test('release gate-shards CLI names a missing ledger and reads measured rows as JSON', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-gate-shards-cli-'));
  const command = () => { const program = new Command(); registerReleaseCommands(program, { ledgerRoot: root }); return program; };
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
  try {
    await expect(command().parseAsync(['release', 'gate-shards', '--version', '9.9.9', '--json'], { from: 'user' }))
      .rejects.toThrow('게이트 조각 원장 없음: 9.9.9');
    const row: GateShardLedgerRow = {
      v: 1, version: '9.9.9', phase: 'cut', shardId: 'pod-0', files: ['src/example.test.ts'],
      host: 'pool-test', executor: 'pod', imageDigest: `sha256:${'a'.repeat(64)}`,
      commit: 'b'.repeat(40), envFingerprint: 'c'.repeat(64),
      startedAt: '2026-10-27T00:00:00Z', endedAt: '2026-10-27T00:00:01Z', observedAt: '2026-10-27T00:00:01Z',
      state: 'done', rc: 0, pass: 1, fail: 0, errors: 0, ran: 1, failureIds: [], errorIds: [],
      attribution: 'complete', logPath: 'pod-0.log', junitPath: null, stopReason: null, attemptId: 'attempt-1',
    };
    appendGateShardLedger(gateShardLedgerPath('9.9.9', root), row);
    await command().parseAsync(['release', 'gate-shards', '--version', '9.9.9', '--json'], { from: 'user' });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', malformed: 0, rows: [row] });
  } finally { output.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

test('release gate-shards JSON is paged so large shard histories stay valid and resumable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-gate-shards-page-'));
  const command = () => { const program = new Command(); registerReleaseCommands(program, { ledgerRoot: root }); return program; };
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
  try {
    const path = gateShardLedgerPath('9.9.9', root);
    for (let i = 0; i < 45; i++) appendGateShardLedger(path, {
      v: 1, version: '9.9.9', phase: 'cut', shardId: `pod-${i}`, files: Array.from({ length: 40 }, (_, j) => `src/${'한'.repeat(35)}-${i}-${j}.test.ts`),
      host: 'pool-test', executor: 'pod', imageDigest: `sha256:${'a'.repeat(64)}`, commit: 'b'.repeat(40), envFingerprint: 'c'.repeat(64),
      startedAt: '2026-10-27T00:00:00Z', endedAt: '2026-10-27T00:00:01Z', observedAt: '2026-10-27T00:00:01Z',
      state: 'done', rc: 0, pass: 40, fail: 0, errors: 0, ran: 40, failureIds: [], errorIds: [],
      attribution: 'complete', logPath: `pod-${i}.log`, junitPath: null, stopReason: null, attemptId: `attempt-${i}`,
    });
    const totalRows = readGateShardLedger(path)!.rows.length;
    const pageSizeArgument = '20';
    const pageSize = Number(pageSizeArgument);
    const rows: GateShardLedgerRow[] = [];
    for (let offset = 0; offset < totalRows;) {
      await command().parseAsync(['release', 'gate-shards', '--version', '9.9.9', '--json', '--offset', String(offset), '--limit', pageSizeArgument], { from: 'user' });
      const json = lines.at(-1)!;
      expect(Buffer.byteLength(json)).toBeLessThanOrEqual(GATE_SHARD_JSON_PAGE_MAX_BYTES);
      const page = JSON.parse(json);
      expect(page.returned).toBe(page.rows.length);
      rows.push(...page.rows);
      offset = page.nextOffset ?? totalRows;
    }
    expect(rows).toEqual(readGateShardLedger(path)!.rows);
    expect(lines.length).toBeGreaterThan(Math.ceil(totalRows / pageSize));
  } finally { output.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

test('release gate-shards JSON refuses a single row that cannot fit under the byte cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-gate-shards-oversize-'));
  const command = () => { const program = new Command(); registerReleaseCommands(program, { ledgerRoot: root }); return program; };
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
  try {
    const row: GateShardLedgerRow = {
      v: 1, version: '9.9.9', phase: 'cut', shardId: 'oversized', files: ['한'.repeat(70_000)],
      host: 'pool-test', executor: 'pod', imageDigest: `sha256:${'a'.repeat(64)}`, commit: 'b'.repeat(40), envFingerprint: 'c'.repeat(64),
      startedAt: '2026-10-27T00:00:00Z', endedAt: '2026-10-27T00:00:01Z', observedAt: '2026-10-27T00:00:01Z',
      state: 'done', rc: 0, pass: 1, fail: 0, errors: 0, ran: 1, failureIds: [], errorIds: [],
      attribution: 'complete', logPath: 'pod-0.log', junitPath: null, stopReason: null, attemptId: 'attempt-oversized',
    };
    appendGateShardLedger(gateShardLedgerPath('9.9.9', root), row);
    await expect(command().parseAsync(['release', 'gate-shards', '--version', '9.9.9', '--json'], { from: 'user' }))
      .rejects.toThrow(`페이지 상한 ${GATE_SHARD_JSON_PAGE_MAX_BYTES}바이트`);
    expect(lines).toEqual([]);
  } finally { output.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

function installPinnedReleaseFiles(checkout: string) {
  const target = join(checkout, 'graphs', 'release');
  mkdirSync(target, { recursive: true });
  for (const file of ['release-loop.yaml', 'recipes.yaml'])
    copyFileSync(join(import.meta.dir, '../../graphs/release', file), join(target, file));
  return {
    graphSha: createHash('sha256').update(readFileSync(join(target, 'release-loop.yaml'))).digest('hex'),
    recipesSha: createHash('sha256').update(readFileSync(join(target, 'recipes.yaml'))).digest('hex'),
  };
}

async function seedFailedReleaseRun(root: string, runId = 'recovery-fixture') {
  const version = '9.9.9', checkout = join(root, 'checkout'), bare = join(root, 'origin.git');
  mkdirSync(checkout, { recursive: true });
  mkdirSync(join(checkout, 'node_modules'), { recursive: true });
  mkdirSync(join(checkout, 'apps', 'pwa', 'node_modules'), { recursive: true });
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(checkout, 'init', '-q');
  git(checkout, 'config', 'user.name', 'MK test');
  git(checkout, 'config', 'user.email', 'mk-test@example.invalid');
  mkdirSync(join(checkout, 'graphs', 'release'), { recursive: true });
  for (const file of ['release-loop.yaml', 'recipes.yaml', 'plugin.json', 'desktop-feed-publish.yaml', 'release-graph.schema.yaml', 'release-edge-vocabulary.yaml', 'release-gate-domain-pack.yaml'])
    copyFileSync(join(import.meta.dir, '../../graphs/release', file), join(checkout, 'graphs', 'release', file));
  writeFileSync(join(checkout, 'release-fixture.txt'), 'local recovery fixture\n');
  git(checkout, 'add', 'graphs/release', 'release-fixture.txt');
  git(checkout, 'commit', '-q', '-m', 'seed local recovery fixture');
  git(checkout, 'branch', '-M', `release/${version}`);
  const sha = git(checkout, 'rev-parse', 'HEAD');
  git(root, 'clone', '--bare', '-q', checkout, bare);
  git(checkout, 'remote', 'add', 'origin', bare);
  const graphPath = join(checkout, 'graphs', 'release', 'release-loop.yaml');
  const state = await runGraph(graphPath, { runId, input: { version, branchCut: true }, deps: { root,
    runBash: async (command) => {
      const gateFailed = command.includes('/gate-node.ts');
      return { stdout: JSON.stringify(command.includes('version-node.ts release')
        ? { outcome: 'ok', version, commit: sha, branch: `release/${version}` }
        : { outcome: gateFailed ? 'fail' : 'ok' }), stderr: '', exitCode: gateFailed ? 1 : 0 };
    } } });
  if (state.status !== 'failed' || !state.path.includes('gate')) throw new Error('fixture did not produce a failed release gate run');
  return { checkout, runId, state, statePath: state.statePath!, sha, version, graphPath };
}

test('rehearsal CLI refuses malformed shards and remote before making any stamp', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-cli-'));
  const exit = process.exitCode;
  const lines: string[] = [];
  const out = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  let rcCalls = 0;
  const deps: RehearsalDeps = {
    now: () => new Date('2026-10-10T06:00:00Z'),
    schedules: () => [{ version: '0.2.23', cutAt: '2026-10-10T13:00:00Z' } as ReturnType<NonNullable<RehearsalDeps['schedules']>>[number]],
    lightRc: async () => { rcCalls++; throw new Error('invalid selection launched RC'); },
  };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, deps);
    for (const args of [['--shards', '0'], ['--shards', '1.5'], ['--remote', '-invalid']]) {
      lines.length = 0;
      process.exitCode = 0;
      await cmd.parseAsync(['release', 'rehearsal', 'tick', '--apply', '--json', ...args], { from: 'user' });
      expect(JSON.parse(lines[0]!)).toMatchObject({ ok: false, error: expect.stringMatching(/invalid --(?:shards|remote)/) });
      expect(process.exitCode).toBe(1);
      expect(rcCalls).toBe(0);
      expect(existsSync(join(root, 'release'))).toBe(false);
    }
  } finally { out.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
});

test('rehearsal recovery validates its ID and refuses ignored RC selection flags', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-recovery-cli-'));
  const exit = process.exitCode;
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  let scheduledReads = 0, rcCalls = 0;
  const deps: RehearsalDeps = {
    schedules: () => { scheduledReads++; return []; },
    lightRc: async () => { rcCalls++; throw new Error('recovery unexpectedly launched the scheduled RC'); },
  };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, deps);
    for (const [args, message] of [
      [['--recovery-run', '../bad'], 'invalid run id'],
      [['--recovery-run', 'fixture', '--remote', 'minih'], '--shards, --remote, and --pod-pool are unsupported'],
      [['--recovery-run', 'fixture', '--shards', '12'], '--shards, --remote, and --pod-pool are unsupported'],
      [['--recovery-run', 'fixture', '--pod-pool', 'pool-aws1@aws1:12'], '--shards, --remote, and --pod-pool are unsupported'],
    ] as const) {
      lines.length = 0;
      process.exitCode = 0;
      await cmd.parseAsync(['release', 'rehearsal', 'tick', '--json', ...args], { from: 'user' });
      expect(JSON.parse(lines[0]!)).toMatchObject({ ok: false, error: expect.stringContaining(message) });
      expect(process.exitCode).toBe(1);
    }
    expect(scheduledReads).toBe(0);
    expect(rcCalls).toBe(0);
    expect(existsSync(join(root, 'release'))).toBe(false);
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
});

test('valid recovery ID preflights the saved failed run without reading schedules or mutating its ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-recovery-preflight-'));
  const exit = process.exitCode, lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  const fixture = await seedFailedReleaseRun(root);
  const before = readFileSync(fixture.statePath, 'utf8');
  let scheduledReads = 0, rcCalls = 0;
  const rehearsalDeps: RehearsalDeps = {
    schedules: () => { scheduledReads++; return []; },
    lightRc: async () => { rcCalls++; throw new Error('recovery preflight launched scheduled RC'); },
  };
  const resumeDeps: ResumeReleaseDeps = { root, repo: fixture.checkout };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, rehearsalDeps, resumeDeps);
    process.exitCode = 0;
    await cmd.parseAsync(['release', 'rehearsal', 'tick', '--recovery-run', fixture.runId, '--checkout', fixture.checkout, '--json'], { from: 'user' });
    const result = JSON.parse(lines[0]!) as { ok: boolean; recovery: string; runId: string; preflight: string; gatePlan: { mode: string } };
    expect(result).toMatchObject({ ok: true, recovery: 'planned', runId: fixture.runId, preflight: 'passed', gatePlan: { mode: 'full' } });
    expect(process.exitCode).toBe(0);
    expect(scheduledReads).toBe(0);
    expect(rcCalls).toBe(0);
    expect(readFileSync(fixture.statePath, 'utf8')).toBe(before);
    expect(existsSync(join(root, 'release', fixture.version, 'resume-attempts', `${fixture.runId}.json`))).toBe(false);
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
  // 실제 git seed ⊕ 실제 release 그래프 실행 ⊕ 실제 CLI 프리플라이트 spawn — 기본 5초로는 로드 상황에서 잘린다.
}, 60_000);

test('recovery apply executes the real release graph from gate through gate-triage and stops before mac-smoke', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-recovery-apply-'));
  const exit = process.exitCode, lines: string[] = [], visits: string[] = [], commands: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  const fixture = await seedFailedReleaseRun(root);
  let scheduledReads = 0, rcCalls = 0;
  const rehearsalDeps: RehearsalDeps = {
    schedules: () => { scheduledReads++; return []; },
    lightRc: async () => { rcCalls++; throw new Error('recovery apply launched scheduled RC'); },
  };
  const resumeDeps: ResumeReleaseDeps = {
    root, repo: fixture.checkout,
    runBash: async (body) => {
      commands.push(body);
      visits.push(body.includes('gate-node.ts') ? 'gate' : body.includes('gate-triage-node.ts') ? 'gate-triage'
        : body.includes('cloud-elastic-node.ts leave') ? 'cloud-leave'
        : body.includes('traffic-node.ts traffic-failed-restore') ? 'traffic-failed-restore' : 'unexpected');
      return { stdout: '{"outcome":"fail"}', stderr: '', exitCode: 1 };
    },
  };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, rehearsalDeps, resumeDeps);
    process.exitCode = 0;
    await cmd.parseAsync(['release', 'rehearsal', 'tick', '--recovery-run', fixture.runId, '--apply', '--checkout', fixture.checkout, '--json'], { from: 'user' });
    const result = JSON.parse(lines[0]!) as { ok: boolean; recovery: string; runId: string; status: string;
      state: { nodes: Array<{ nodeId: string }>; pending?: { nodeId: string } } };
    expect(result).toMatchObject({ ok: true, recovery: 'resumed', runId: fixture.runId, status: 'awaiting-approval',
      state: { pending: { nodeId: 'gate-heal-decision' } } });
    expect(process.exitCode).toBe(0);
    expect(visits).toEqual(['gate', 'cloud-leave', 'gate-triage']);
    expect(commands).toHaveLength(3);
    expect(commands[0]).toContain('gate-node.ts');
    expect(commands[1]).toContain('cloud-elastic-node.ts leave');
    expect(commands[2]).toContain('gate-triage-node.ts');
    expect(result.state.nodes.filter((node) => node.nodeId === 'gate')).toHaveLength(1);
    expect(result.state.nodes.filter((node) => node.nodeId === 'gate-triage')).toHaveLength(1);
    expect(result.state.nodes.filter((node) => node.nodeId === 'mac-smoke')).toHaveLength(0);
    expect(scheduledReads).toBe(0);
    expect(rcCalls).toBe(0);
    expect(readFileSync(join(root, 'release', fixture.version, 'resume-attempts', `${fixture.runId}.json`), 'utf8')).toContain(fixture.runId);
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
  // 실제 git seed ⊕ 실제 release 그래프 실행(게이트→게이트 분류) — 기본 5초로는 로드 상황에서 잘린다.
}, 60_000);

test('rehearsal recovery records evidence from the CLI default resumeGate path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-recovery-default-resume-'));
  const exit = process.exitCode, lines: string[] = [], commands: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  const fixture = await seedFailedReleaseRun(root);
  const publishMain = spawnSync('git', ['push', 'origin', `${fixture.sha}:refs/heads/main`], { cwd: fixture.checkout, encoding: 'utf8' });
  if (publishMain.status !== 0) throw new Error(`git push main fixture failed: ${publishMain.stderr}`);
  setSchedule(fixture.version, { cutAt: '2026-10-26T13:00:00Z' }, 'test', root);
  const rehearsalDeps: RehearsalDeps = {
    now: () => new Date('2026-10-26T06:00:00Z'),
    cloudVmAdapter: { start: async () => {}, stop: async () => {}, status: async () => ({ host: 'aws1', state: 'running' }) },
    resourceFacts: approvedPaidCloudFacts('aws1'),
    shardPlan: () => ({ shards: 2, testFiles: 7, gatePlanShards: 2,
      resources: { cpus: 2, freeBytes: 2e9, totalBytes: 4e9 }, unmeasured: null }),
    lightRc: async () => ({ version: fixture.version, base: fixture.sha, measuredCommit: fixture.sha, worktreeHead: fixture.sha,
      importerTests: 0, introduced: null, preexisting: null, unclassified: 1, alwaysInclude: 0, alwaysIncludeMissing: [],
      shards: 2, remote: null, gateExitCode: 2, ok: false, unmeasured: 'shard-2 measurement unavailable' }),
    notify: () => true,
    leakCheck: () => ({ status: 0 }),
  };
  const resumeDeps: ResumeReleaseDeps = {
    root, repo: fixture.checkout,
    runBash: async (command) => {
      commands.push(command);
      const isGate = command.includes('/gate-node.ts');
      return { stdout: JSON.stringify(isGate ? { outcome: 'fail', partialSummary: { files: 3, pass: 9, fail: 0 } } : { outcome: 'ok' }),
        stderr: '', exitCode: isGate ? 1 : 0 };
    },
  };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, rehearsalDeps, resumeDeps);
    process.exitCode = 0;
    await cmd.parseAsync(['release', 'rehearsal', 'tick', '--recovery-run', fixture.runId, '--apply', '--checkout', fixture.checkout, '--json'], { from: 'user' });
    const result = JSON.parse(lines[0]!) as { status: string; stamps: Array<{ step: string; recovery?: { failedShard: string; remeasuredFiles: number | null; durationMs: number | null; poolOverwriteApplied: boolean | null; outcome: string; error?: string } }> };
    expect(result.status).toBe('due');
    const recoveryStamp = result.stamps.find((stamp) => stamp.step === 'rc-7h');
    expect(recoveryStamp).toMatchObject({ recovery: { failedShard: 'shard-2 measurement unavailable',
      remeasuredFiles: 3, poolOverwriteApplied: false, outcome: 'failed' } });
    expect(recoveryStamp!.recovery!.durationMs).toBeGreaterThanOrEqual(0);
    expect(recoveryStamp!.recovery!.error).toBe('resumed gate did not pass');
    expect(commands.filter((command) => command.includes('/gate-node.ts'))).toHaveLength(1);
    expect(readFileSync(join(root, 'release', fixture.version, 'rehearsal', 'rc-7h.json'), 'utf8')).toContain('"remeasuredFiles":3');
    expect(process.exitCode).toBe(1);
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('rehearsal recovery keeps missing gate measurement unknown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-recovery-missing-measurement-'));
  const exit = process.exitCode, lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  const fixture = await seedFailedReleaseRun(root);
  const publishMain = spawnSync('git', ['push', 'origin', `${fixture.sha}:refs/heads/main`], { cwd: fixture.checkout, encoding: 'utf8' });
  if (publishMain.status !== 0) throw new Error(`git push main fixture failed: ${publishMain.stderr}`);
  setSchedule(fixture.version, { cutAt: '2026-10-26T13:00:00Z' }, 'test', root);
  const rehearsalDeps: RehearsalDeps = {
    now: () => new Date('2026-10-26T06:00:00Z'),
    cloudVmAdapter: { start: async () => {}, stop: async () => {}, status: async () => ({ host: 'aws1', state: 'running' }) },
    resourceFacts: approvedPaidCloudFacts('aws1'),
    shardPlan: () => ({ shards: 2, testFiles: 7, gatePlanShards: 2, resources: { cpus: 2, freeBytes: 2e9, totalBytes: 4e9 }, unmeasured: null }),
    lightRc: async () => ({ version: fixture.version, base: fixture.sha, measuredCommit: fixture.sha, worktreeHead: fixture.sha,
      importerTests: 0, introduced: null, preexisting: null, unclassified: 1, alwaysInclude: 0, alwaysIncludeMissing: [],
      shards: 2, remote: null, gateExitCode: 2, ok: false, unmeasured: 'shard-2 measurement unavailable' }),
    notify: () => true, leakCheck: () => ({ status: 0 }),
  };
  const resumeDeps: ResumeReleaseDeps = {
    root, repo: fixture.checkout,
    runBash: async (command) => ({ stdout: JSON.stringify(command.includes('/gate-node.ts') ? { outcome: 'fail' } : { outcome: 'ok' }),
      stderr: '', exitCode: command.includes('/gate-node.ts') ? 1 : 0 }),
  };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, rehearsalDeps, resumeDeps);
    process.exitCode = 0;
    await cmd.parseAsync(['release', 'rehearsal', 'tick', '--recovery-run', fixture.runId, '--apply', '--checkout', fixture.checkout, '--json'], { from: 'user' });
    const result = JSON.parse(lines[0]!) as { stamps: Array<{ step: string; recovery?: { remeasuredFiles: number | null; outcome: string; error?: string } }> };
    expect(result.stamps.find((stamp) => stamp.step === 'rc-7h')?.recovery).toMatchObject({
      remeasuredFiles: null, outcome: 'failed', error: 'release resume --from gate omitted measured partialSummary.files',
    });
    expect(readFileSync(join(root, 'release', fixture.version, 'rehearsal', 'rc-7h.json'), 'utf8')).toContain('"remeasuredFiles":null');
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('recovery apply write-fence denial does not invoke the resume graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-recovery-fence-'));
  const instance = join(root, 'instance'), ledger = join(root, 'operational-ledger');
  const exit = process.exitCode, lines: string[] = [];
  const track = process.env.ELANOUS_TRACK;
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  const fixture = await seedFailedReleaseRun(root);
  const store = fileLeaseStore(join(instance, 'hq', 'lease.json'), () => 100);
  const hq: HqDeps = { store, config: { hostName: 'mbp', standby: 'msb1' }, hostPath: join(tmpdir(), 'release-cli-test-no-host-marker-' + process.pid), localPath: join(instance, 'hq', 'local.json'),
    seenPath: join(instance, 'hq', 'seen-generation'), now: () => 100, log: (() => {}) as HqDeps['log'] };
  let runBashCalls = 0;
  const rehearsalDeps: RehearsalDeps = { schedules: () => [], lightRc: async () => { throw new Error('write fence bypassed'); } };
  const resumeDeps: ResumeReleaseDeps = { root, repo: fixture.checkout, runBash: async () => { runBashCalls++; return { stdout: '', stderr: '', exitCode: 0 }; } };
  try {
    setElanousConfigDir(instance);
    process.env.ELANOUS_TRACK = 'OP';
    expect(store.cas(null, serializeLease({ holder: 'msb1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: ledger }, {}, hq, {}, rehearsalDeps, resumeDeps);
    process.exitCode = 0;
    await cmd.parseAsync(['release', 'rehearsal', 'tick', '--recovery-run', fixture.runId, '--apply', '--checkout', fixture.checkout, '--json'], { from: 'user' });
    expect(JSON.parse(lines[0]!)).toMatchObject({ ok: false, error: expect.stringContaining('ledger write denied') });
    expect(process.exitCode).toBe(1);
    expect(runBashCalls).toBe(0);
    expect(existsSync(join(root, 'release', fixture.version, 'resume-attempts', `${fixture.runId}.json`))).toBe(false);
  } finally {
    output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0;
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    rmSync(root, { recursive: true, force: true });
  }
  // 실제 git seed ⊕ 실제 CLI 프리플라이트 spawn — 기본 5초로는 로드 상황에서 잘린다.
}, 60_000);

test('rehearsal CLI no-option tick forwards planned shards and records a measured gate failure as error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-rehearsal-cli-gate-'));
  const exit = process.exitCode;
  const lines: string[] = [], selections: Array<{ shards?: number; remote?: string; rehearsalCloudHost?: boolean; fullFallback?: { plannedShards: number; reason: string } }> = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
  const version = '0.2.23', cutAt = '2026-10-10T13:00:00Z';
  const deps: RehearsalDeps = {
    now: () => new Date('2026-10-10T06:00:00Z'),
    schedules: () => [{ version, cutAt } as ReturnType<NonNullable<RehearsalDeps['schedules']>>[number]],
    git: args => ({ rc: 0, stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) : '' }),
    leakCheck: () => ({ status: 0 }),
    resourceFacts: approvedPaidCloudFacts('aws1'),
    cloudVmAdapter: { start: async () => {}, stop: async () => {}, status: async () => ({ host: 'aws1', state: 'running' }) },
    shardPlan: () => ({ shards: 2, testFiles: 7, gatePlanShards: 4, resources: { cpus: 2, freeBytes: 2e9, totalBytes: 4e9 }, unmeasured: 'sufficiency threshold not measured' }),
    lightRc: async (_version, _checkout, selection) => {
      selections.push(selection);
      return { version, base: 'base', measuredCommit: 'a'.repeat(40), worktreeHead: 'a'.repeat(40), importerTests: 0, introduced: 0, preexisting: 0, unclassified: 0, alwaysInclude: 1, alwaysIncludeMissing: [], shards: LIGHT_RC_DEFAULT_SHARDS, remote: 'aws1', gateExitCode: 1, ok: false, unmeasured: null } satisfies LightRcResult;
    },
    notify: () => {},
  };
  try {
    setElanousConfigDir(root);
    const cmd = new Command(); registerReleaseCommands(cmd, { ledgerRoot: root }, {}, {}, {}, deps);
    process.exitCode = 0;
    await cmd.parseAsync(['release', 'rehearsal', 'tick', '--apply', '--checkout', '/fake/checkout', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(selections).toEqual([{ shards: LIGHT_RC_DEFAULT_SHARDS, remote: 'aws1', rehearsalCloudHost: true,
      fullFallback: { plannedShards: 2, reason: expect.stringContaining('planned shard count 2 does not match') } }]);
    const tick = JSON.parse(lines[0]!) as { ok: boolean; stamps: Array<{ step: string }> };
    expect(tick.ok).toBe(false);
    expect(tick.stamps.find(stamp => stamp.step === 'rc-7h')).toMatchObject({ outcome: 'error', selection: { shards: 4, fullFallback: { plannedShards: 2 } }, shardPlan: { testFiles: 7, unmeasured: 'sufficiency threshold not measured' }, result: { gateExitCode: 1 } });
    expect(JSON.parse(readFileSync(join(root, 'release', version, 'rehearsal', 'rc-7h.json'), 'utf8'))).toMatchObject({ outcome: 'error', shardPlan: { testFiles: 7 }, result: { gateExitCode: 1 } });
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exit ?? 0; rmSync(root, { recursive: true, force: true }); }
});

test('gate-history CLI --json --apply-watchlist reports the files actually written in an isolated checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-gate-history-cli-'));
  const cwd = process.cwd();
  const exitCode = process.exitCode;
  const repo = join(root, 'repo');
  const instance = join(root, 'instance');
  mkdirSync(join(repo, 'release'), { recursive: true });
  mkdirSync(join(instance, 'graph-runs', 'release-loop'), { recursive: true });
  writeFileSync(join(repo, 'release', 'light-rc-always.txt'), '# kept\n');
  for (const [version, index] of [['0.2.30', 0], ['0.2.31', 1]] as const) {
    writeFileSync(join(instance, 'graph-runs', 'release-loop', `${index}.json`), JSON.stringify({
      input: { version }, startedAt: `2026-10-0${index + 1}T00:00:00Z`,
      nodes: [{ nodeId: 'gate', output: { commit: 'a'.repeat(40), introduced: ['src/new.test.ts > fails'], outcome: 'regression' } }],
    }));
  }
  const lines: string[] = [];
  const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, callback?: (error?: Error | null) => void) => {
    lines.push(String(chunk).trim()); callback?.(); return true;
  }) as typeof process.stdout.write);
  try {
    process.chdir(repo);
    setElanousConfigDir(instance);
    const cmd = new Command(); registerReleaseCommands(cmd);
    await cmd.parseAsync(['release', 'gate-history', '--json', '--apply-watchlist'], { from: 'user' });
    const data = JSON.parse(lines[0]!) as { watchList: string[]; applied: { added: string[] } };
    expect(data.watchList).toEqual(['src/new.test.ts']);
    expect(data.applied.added).toEqual(['src/new.test.ts']);
    const watchFile = join(repo, 'release', 'light-rc-always.txt');
    const written = readFileSync(watchFile, 'utf8');
    expect(written).toContain('src/new.test.ts\n');
    lines.length = 0;
    await cmd.parseAsync(['release', 'gate-history', '--json', '--apply-watchlist'], { from: 'user' });
    expect(JSON.parse(lines[0]!).applied.added).toEqual([]);
    expect(readFileSync(watchFile, 'utf8')).toBe(written);
    lines.length = 0;
    await cmd.parseAsync(['release', 'gate-history', '--json', '--top', '0'], { from: 'user' });
    expect(JSON.parse(lines[0]!)).toMatchObject({ top: 0, rows: [], watchList: ['src/new.test.ts'] });
    rmSync(join(repo, 'release'), { recursive: true, force: true });
    lines.length = 0;
    await cmd.parseAsync(['release', 'gate-history', '--json', '--apply-watchlist'], { from: 'user' });
    expect(JSON.parse(lines[0]!)).toMatchObject({ ok: false, error: expect.stringContaining('ENOENT') });
    expect(existsSync(join(repo, 'release', 'light-rc-always.txt'))).toBe(false);
  } finally { output.mockRestore(); resetElanousConfigDir(); process.exitCode = exitCode ?? 0; process.chdir(cwd); rmSync(root, { recursive: true, force: true }); }
});

function fixture() {
  const out = mkdtempSync(join(tmpdir(), 'release-cli-'));
  const dist = join(out, 'dist');
  mkdirSync(dist);
  const files = ['elanous.tgz', 'install.sh', 'install.ps1'].map((name) => {
    const body = `content of ${name}`;
    writeFileSync(join(dist, name), body);
    return { name, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length };
  });
  writeFileSync(join(dist, 'SHA256SUMS'), files.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n');
  const manifest: ReleaseManifest = {
    version: '0.1.1', tag: 'v0.1.1', prerelease: false, publicRepo: 'ElanvitalAI/elanous', sourceRef: 'origin/main',
    sourceCommit: 'a'.repeat(40), publicCommit: 'b'.repeat(40), publicDir: join(out, 'public'), distDir: dist,
    // files = release-build 가 내는 그대로 — SHA256SUMS 는 «목록에 없다»
    files, webUi: true, e2e: { ran: true, ok: true, versionLine: `0.1.1 ${'b'.repeat(40)}` },
    preparedAt: '2026-09-25T00:00:00Z',
  };
  writeFileSync(join(out, 'release.json'), JSON.stringify(manifest));
  const notes = join(out, 'notes.md');
  writeFileSync(notes, 'notes');
  return { out, dist, manifest, notes };
}

function checklistTargetGitFixture(root: string): string {
  const repo = join(root, 'repo');
  const path = join(repo, 'src', 'release-loop');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'checklist.ts'), 'export const checklistFixture = true;\n');
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  };
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'checklist target');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
}

describe('release checklist CLI', () => {
  test('only OP and OPC may mark a checklist cell green through the CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-green-authority-'));
    const previousTrack = process.env.ELANOUS_TRACK;
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const run = async (track: string, ...args: string[]) => {
      process.env.ELANOUS_TRACK = track;
      const cmd = new Command(); registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' });
    };
    try {
      const title = '대상 경로: src/release-loop/checklist.ts\n- 완료 경계 코드: green 권한 검사\n- 완료 경계 실물: CLI actor 판정\n- 완료 경계 증거 명령: bun test src/cli/release-cli.test.ts';
      // CELL-GREEN-JUDGE-ONLY (#46525): a contract cell goes green only through the judge door — this test is about the CLI's
      // green authority (OP · OPC), so its fixture cells are ops cells (no contract · the cell door asks none of them)
      await run('OP', 'add', 'GREEN-OP', title, '--owner', 'TC', '--kind', 'ops');
      const beforeTcAttempt = checklistHistory('GREEN-OP');
      await expect(run('TC', 'set', 'GREEN-OP', '--status', 'green')).rejects.toThrow('판정국에 [GREEN-REQ]');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OP')?.status).toBe('yellow');
      expect(checklistHistory('GREEN-OP')).toEqual(beforeTcAttempt);
      await expect(run('UX', 'set', 'GREEN-OP', '--status', 'green')).rejects.toThrow('판정국에 [GREEN-REQ]');
      expect(checklistHistory('GREEN-OP')).toEqual(beforeTcAttempt);
      await run('TC', 'set', 'GREEN-OP', '--status', 'red');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OP')?.status).toBe('red');
      await run('OP', 'set', 'GREEN-OP', '--status', 'green');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OP')?.status).toBe('green');
      await expect(run('OP/q1', 'set', 'GREEN-OP', '--status', 'green')).rejects.toThrow('judge-only');

      await run('OPC', 'add', 'GREEN-OPC', title, '--kind', 'ops');
      await run('OPC', 'set', 'GREEN-OPC', '--status', 'green');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OPC')?.status).toBe('green');
    } finally {
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
    }
  });

  test('strict add/retitle rejects malformed code cells before ledger writes; skip-note keeps evidence once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-target-paths-cli-'));
    const repo = checklistTargetGitFixture(dir);
    const previousCwd = process.cwd();
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    const good = '대상 경로: src/release-loop/checklist.ts\n- 완료 경계 코드: 검사기 변경\n- 완료 경계 실물: CLI 저장\n- 완료 경계 증거 명령: bun test src/release-loop/checklist.test.ts';
    try {
      process.chdir(repo);
      await expect(run('add', 'PATH', '설명만 있음', '--strict')).rejects.toThrow('첫 줄 대상 경로');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      await run('add', 'PATH', good, '--strict');
      await expect(run('retitle', 'PATH', '대상 경로: src/missing.ts', '--strict')).rejects.toThrow('origin/main에 없는 파일');
      await expect(run('retitle', 'PATH', `${good.split('\n')[0]}\n신설: src/new.ts · 신규 모듈\n${good.split('\n').slice(1).join('\n')}`, '--strict')).rejects.toThrow('신설: 경로가 첫 줄 대상에 없다');
      await expect(run('retitle', 'PATH', `${good.split('\n')[0]}\n신설: src/release-loop\n${good.split('\n').slice(1).join('\n')}`, '--strict')).rejects.toThrow('origin/main의 디렉터리');
      await expect(run('retitle', 'PATH', `${good}\n신설: src/new.ts`, '--strict')).rejects.toThrow('신설: 선언은 제목 둘째 줄에만 둔다');
      expect(listChecklist('9.9.9').items[0]?.title).toBe(good);
      await run('set', 'PATH', '--evidence', '사람 근거');
      await run('skip-note', 'PATH', 'src/a.ts (없음)', '--expected-title', good, '--by', 'OP');
      await run('skip-note', 'PATH', 'src/a.ts (없음)', '--expected-title', good, '--by', 'OP');
      expect(listChecklist('9.9.9').items[0]?.evidence).toMatch(/^사람 근거\n디스패처 건너뜀 \[[a-f0-9]{16}\]: src\/a\.ts \(없음\)$/);
      const marker = listChecklist('9.9.9').items[0]?.evidence?.split('\n')[1];
      await run('set', 'PATH', '--evidence', `${marker}\n사람의 후속 근거`);
      await run('skip-note', 'PATH', 'src/a.ts (없음)', '--expected-title', good, '--by', 'OP');
      expect(listChecklist('9.9.9').items[0]?.evidence).toBe(`${marker}\n사람의 후속 근거`);
      await run('set', 'PATH', '--evidence', `사람의 이전 근거\n${marker}\n사람의 후속 근거`);
      await run('skip-note', 'PATH', 'src/b.ts (없음)', '--expected-title', good, '--by', 'OP');
      expect(listChecklist('9.9.9').items[0]?.evidence).toMatch(/^사람의 이전 근거\n디스패처 건너뜀 \[[a-f0-9]{16}\]: src\/b\.ts \(없음\)\n사람의 후속 근거$/);
    } finally { process.chdir(previousCwd); output.mockRestore(); error.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  test('checklist add and retitle store the same normalized evidence command as tasks hand', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-evidence-normalize-'));
    const repo = checklistTargetGitFixture(dir);
    const previousCwd = process.cwd();
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const errors: string[] = [];
    const error = spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line); });
    const run = async (...args: string[]) => {
      const cmd = new Command(); registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' });
    };
    const prefix = '대상 경로: src/release-loop/checklist.ts\n- 완료 경계 코드: 검사기 변경\n- 완료 경계 실물: CLI 저장\n- 완료 경계 증거 명령: ';
    try {
      process.chdir(repo);
      await run('add', 'EVIDENCE', `${prefix}\`bun test src/release-loop/checklist.test.ts\` → 0 fail · typecheck PASS`, '--strict');
      expect(listChecklist('9.9.9').items[0]?.title).toBe(`${prefix}bun test src/release-loop/checklist.test.ts`);
      await run('retitle', 'EVIDENCE', `${prefix}bun test src/release-loop/checklist.test.ts · typecheck PASS`, '--strict');
      expect(listChecklist('9.9.9').items[0]?.title).toBe(`${prefix}bun test src/release-loop/checklist.test.ts`);
      expect(errors.filter((line) => line.includes('증거 명령 정규화'))).toHaveLength(2);
      await run('add', 'UNKNOWN', `${prefix}bun test src/release-loop/checklist.test.ts → arbitrary`, '--kind', 'ops');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'UNKNOWN')?.title).toContain('→ arbitrary');
      expect(errors.some((line) => line.includes('증거 명령 정규화 불가'))).toBe(true);
      await expect(run('retitle', 'EVIDENCE', `${prefix}bun test src/release-loop/checklist.test.ts · typecheck FAIL`, '--strict'))
        .rejects.toThrow('증거 명령 정규화 불가');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'EVIDENCE')?.title).toBe(`${prefix}bun test src/release-loop/checklist.test.ts`);
    } finally { process.chdir(previousCwd); output.mockRestore(); error.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  test('strict retitle validates every affected version before changing any title', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-retitle-all-versions-'));
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const run = async (version: string, ...args: string[]) => {
      const cmd = new Command(); registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', '--version', version, ...withChecklistProof(args)], { from: 'user' });
    };
    try {
      await run('9.9.8', 'add', 'SHARED', '운영 칸', '--kind', 'ops');
      const contractPath = join(dir, 'contract.json');
      writeFileSync(contractPath, JSON.stringify({
        contract: 'goal-contract@1',
        core: [{
          id: 'retitle',
          claim: 'Strict retitle validates the target path in every version.',
          security4: 'none',
          proof: { kind: 'test', ref: 'src/cli/release-cli.test.ts', status: 'exists' },
        }],
        edges: [{ id: 'E1', case: 'A version without a target path line', expect: 'pinned', proof: { kind: 'test', ref: 'src/cli/release-cli.test.ts', status: 'exists' } }],
        sim: { device: 'supervisors', status: 'exists' },
        universe: [{ id: 'U1', universe: 'test', event: 'Retitle the shared cell through the CLI', proof: { kind: 'synthetic', ref: 'bun test src/cli/release-cli.test.ts', status: 'exists' } }],
      }));
      await run('9.9.9', 'add', 'SHARED', '대상 경로: src/release-loop/checklist.ts', '--kind', 'code', '--allow-duplicate-id', '--contract', contractPath);
      await expect(run('9.9.8', 'retitle', 'SHARED', '운영 새 제목', '--strict')).rejects.toThrow('첫 줄 대상 경로');
      expect(listChecklist('9.9.8').items[0]?.title).toBe('운영 칸');
      expect(listChecklist('9.9.9').items[0]?.title).toBe('대상 경로: src/release-loop/checklist.ts');
    } finally { output.mockRestore(); error.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('strict add rejects a tracked dotted directory and accepts a declared extensionless new file', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'release-target-paths-git-'));
    const previousCwd = process.cwd();
    mkdirSync(join(repo, 'src', 'example.ts'), { recursive: true });
    writeFileSync(join(repo, 'src', 'example.ts', 'keep.ts'), 'export const keep = true;\n');
    mkdirSync(join(repo, 'src', '한글 폴더'), { recursive: true });
    writeFileSync(join(repo, 'src', '한글 폴더', '검사 파일.ts'), 'export const checked = true;\n');
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
    };
    try {
      git('init', '-q');
      git('config', 'user.name', 'Fixture');
      git('config', 'user.email', 'fixture@example.invalid');
      git('add', 'src/example.ts/keep.ts');
      git('add', 'src/한글 폴더/검사 파일.ts');
      git('commit', '-qm', 'fixture');
      const gitlinkSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
      git('update-index', '--add', '--cacheinfo', `160000,${gitlinkSha},deps/tool`);
      git('commit', '-qm', 'gitlink fixture');
      setElanousConfigDir(join(repo, 'state'));
      process.chdir(repo);
      const run = async (id: string, title: string) => {
        const cmd = new Command(); registerReleaseCommands(cmd);
        await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(['add', id, title, '--strict'])], { from: 'user' });
      };
      const boundary = '\n- 완료 경계 코드: 파일 생성\n- 완료 경계 실물: 파일 확인\n- 완료 경계 증거 명령: bun test';
      await expect(run('NOREF', `대상 경로: bin/new-tool\n신설: bin/new-tool${boundary}`)).rejects.toThrow('origin/main Git 조회 실패');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      await expect(run('TREE', `대상 경로: src/example.ts\n신설: src/example.ts${boundary}`)).rejects.toThrow('origin/main의 디렉터리');
      await expect(run('GITLINK', `대상 경로: deps/tool\n신설: deps/tool${boundary}`)).rejects.toThrow('origin/main의 gitlink');
      await expect(run('BLOB-CHILD', `대상 경로: src/한글 폴더/검사 파일.ts/child.ts\n신설: src/한글 폴더/검사 파일.ts/child.ts${boundary}`)).rejects.toThrow('상위 파일 아래에는 신설할 수 없다');
      await expect(run('GITLINK-CHILD', `대상 경로: deps/tool/child.ts\n신설: deps/tool/child.ts${boundary}`)).rejects.toThrow('상위 gitlink 아래에는 신설할 수 없다');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      await run('NEW', `대상 경로: bin/new-tool\n신설: bin/new-tool${boundary}`);
      await run('ROOT', `대상 경로: new-tool\n신설: new-tool${boundary}`);
      await run('UNICODE', `대상 경로: src/한글 폴더/검사 파일.ts${boundary}`);
      expect(listChecklist('9.9.9').items.map((item) => item.id)).toEqual(['NEW', 'ROOT', 'UNICODE']);
    } finally {
      process.chdir(previousCwd);
      resetElanousConfigDir();
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);
  test('actual isolated skip-note exits nonzero for a stale title so dispatcher does not mark it sent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-skip-note-cli-'));
    setElanousConfigDir(dir);
    const run = (...args: string[]) => simCli(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], {
      allowPaths: [['release', 'checklist']], stateRoot: dir,
    });
    const actualCli = (...args: string[]) => simCli(['--test', dir, 'release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], {
      allowPaths: [['release', 'checklist']], stateRoot: dir, cwd: join(import.meta.dir, '..', '..'),
    });
    try {
      expect((await run('add', 'SKIP', 'Original')).exitCode).toBe(0);
      const stale = await actualCli('skip-note', 'SKIP', 'missing path', '--expected-title', 'Old title', '--by', 'OP');
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr).toContain('칸 제목이 바뀌어');
      expect(JSON.parse((await run('list', '--json')).stdout).items[0]?.evidence).toBeUndefined();
      expect((await run('skip-note', 'SKIP', 'missing path', '--expected-title', 'Original', '--by', 'OP')).exitCode).toBe(0);
      const afterFirstSuccess = checklistHistory('SKIP').length;
      expect((await run('skip-note', 'SKIP', 'missing path', '--expected-title', 'Original', '--by', 'OP')).exitCode).toBe(0);
      expect(checklistHistory('SKIP')).toHaveLength(afterFirstSuccess);
      expect(JSON.parse((await run('list', '--json')).stdout).items[0]?.evidence).toMatch(/^디스패처 건너뜀 \[[a-f0-9]{16}\]: missing path$/);
    } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
  test('refs <doc> lists citing cells across versions as a table or JSON and writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-refs-cli-'));
    const previousTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    setElanousConfigDir(dir);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.8', 'add', 'A', '절 칸', '--ref', 'package.json#§1');
      // CELL-GREEN-JUDGE-ONLY (#46525): the green fixture is an ops cell (a contract cell goes green only through the judge door)
      await run('--version', '9.9.9', 'add', 'B', '파일 칸', '--ref', 'package.json', '--kind', 'ops');
      await run('--version', '9.9.9', 'add', 'D', '남의 문서', '--ref', 'src/release-loop/checklist.ts');
      await run('--version', '9.9.9', 'set', 'B', '--status', 'green');
      const before = [listChecklist('9.9.8').history.length, listChecklist('9.9.9').history.length];
      await run('refs', 'package.json', '--json');
      const parsed = JSON.parse(lines.at(-1)!) as { doc: string; rows: Array<{ version: string; id: string; section: string | null }>; byStatus: Record<string, number> };
      expect(parsed.doc).toBe('package.json');
      expect(parsed.rows.map(({ version, id, section }) => [version, id, section])).toEqual([['9.9.8', 'A', '§1'], ['9.9.9', 'B', null]]);
      expect(parsed.byStatus).toEqual({ green: 1, yellow: 1, red: 0, done: 0 });
      lines.length = 0;
      await run('refs', 'package.json#§1');
      expect(lines[0]).toBe('| 판 | 칸 | 상태 | 절 | 제목 |\n| --- | --- | --- | --- | --- |\n| 9.9.8 | A | yellow | §1 | 절 칸 |');
      expect([listChecklist('9.9.8').history.length, listChecklist('9.9.9').history.length]).toEqual(before);
      await expect(run('refs', '#§1')).rejects.toThrow(CliUserError);
    } finally {
      output.mockRestore();
      jsonOutput.mockRestore();
      resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true });
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
    }
  });

  test('refs --lint reads the git-root document and reports both directions in text/JSON without changing the ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-refs-lint-cli-'));
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'release-refs-lint-repo-')));
    mkdirSync(join(repo, 'docs', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'RFC-x.md'), '# RFC\n## A1. first\n### A2. second\n#### A3. third\n');
    expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
    setElanousConfigDir(dir);
    const previous = process.cwd();
    const lines: string[] = [];
    const logs: unknown[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { if (category === 'release.checklist' && event === 'refs-lint') logs.push(data); });
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      process.chdir(join(repo, 'docs', 'sub'));
      expect(refRoots()).toContain(repo);
      await run('--version', '9.9.8', 'add', 'A', 'first', '--ref', 'docs/RFC-x.md#A1');
      await run('--version', '9.9.9', 'add', 'Z', 'missing', '--ref', 'docs/RFC-x.md#Z9');
      await run('--version', '9.9.9', 'add', 'W', 'whole', '--ref', 'docs/RFC-x.md');
      const before = [listChecklist('9.9.8'), listChecklist('9.9.9')];
      lines.length = 0;
      await run('refs', 'docs/RFC-x.md', '--lint', '--json');
      expect(JSON.parse(lines.at(-1)!)).toEqual({ doc: 'docs/RFC-x.md', sections: ['A1', 'A2', 'A3'], uncoveredSections: ['A2', 'A3'], danglingRefs: [{ version: '9.9.9', id: 'Z', ref: 'docs/RFC-x.md#Z9' }] });
      expect(logs).toContainEqual({ doc: 'docs/RFC-x.md', sections: 3, uncovered: 2, dangling: 1 });
      lines.length = 0;
      await run('refs', 'docs/RFC-x.md', '--lint');
      expect(lines).toEqual(['칸 없는 절: A2, A3', '없는 절을 가리키는 칸: 9.9.9 Z docs/RFC-x.md#Z9', '절 3 · 칸 없는 절 2 · 없는 절을 가리키는 칸 1']);
      expect([listChecklist('9.9.8'), listChecklist('9.9.9')]).toEqual(before);
      await expect(run('refs', 'docs/no-such-doc.md', '--lint')).rejects.toThrow('없는 문서');
    } finally {
      process.chdir(previous); observation.mockRestore(); output.mockRestore(); jsonOutput.mockRestore(); resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true });
    }
  });

  test('budget --version --json aggregates P0/P1 rubric S, missing S, and empty versions without writing the ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-budget-cli-'));
    setElanousConfigDir(dir);
    const stdout: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
      stdout.push(String(chunk));
      (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
      return true;
    }) as typeof process.stdout.write);
    const log = spyOn(console, 'log').mockImplementation(() => {});
    const cli = new Command(); registerReleaseCommands(cli);
    const run = (...args: string[]) => cli.parseAsync(['release', ...withChecklistProof(args)], { from: 'user' });
    const rubric = (s: number) => `루브릭: A1 E2 R1 D0 M1 B0 S${s} X0`;
    try {
      const ledger = join(dir, 'release', 'features.sqlite');
      expect(existsSync(ledger)).toBe(false);
      await run('budget', '--version', '9.9.6', '--json');
      expect(JSON.parse(stdout.pop()!)).toMatchObject({ version: '9.9.6', total: 0, missing: 0 });
      expect(existsSync(ledger)).toBe(false);
      await run('checklist', 'add', 'P0-ZERO', rubric(0), '--priority', 'P0', '--version', '9.9.9');
      await run('checklist', 'add', 'P0-THREE', 'large', '--priority', 'P0', '--version', '9.9.9');
      await run('checklist', 'set', 'P0-THREE', '--evidence', rubric(3), '--version', '9.9.9');
      await run('checklist', 'add', 'P0-MISSING', 'no rubric', '--priority', 'P0', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-ONE', rubric(1), '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-TWO', rubric(2), '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-PARTIAL', 'partial', '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'set', 'P1-PARTIAL', '--evidence', '루브릭: S2 (previous S3)', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-UPDATED', rubric(3), '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'set', 'P1-UPDATED', '--evidence', '루브릭: S2', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-MISSING', 'no S', '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'set', 'P1-MISSING', '--evidence', '루브릭: A1 E2 R1 D0 M1 B0 X0', '--version', '9.9.9');
      await run('checklist', 'add', 'P2-IGNORED', rubric(3), '--priority', 'P2', '--version', '9.9.9');
      await run('checklist', 'add', 'UNPRIORITIZED', 'no rubric', '--version', '9.9.9');
      const before = readFileSync(ledger);
      const snapshot = listChecklist('9.9.9');
      await run('budget', '--version', '9.9.9', '--json');
      expect(stdout).toHaveLength(1);
      expect(stdout[0]!.endsWith('\n')).toBe(true);
      expect(JSON.parse(stdout[0]!)).toEqual({ version: '9.9.9', byPriority: {
        P0: { s: { 0: 1, 1: 0, 2: 0, 3: 1 }, total: 3, missing: 1 },
        P1: { s: { 0: 0, 1: 1, 2: 3, 3: 0 }, total: 7, missing: 1 },
      }, total: 10, missing: 2 });
      expect(readFileSync(ledger)).toEqual(before);
      expect(listChecklist('9.9.9')).toEqual(snapshot);
      stdout.length = 0;
      await run('budget', '--version', '9.9.8', '--json');
      expect(stdout).toHaveLength(1);
      expect(JSON.parse(stdout[0]!)).toEqual({ version: '9.9.8', byPriority: {
        P0: { s: { 0: 0, 1: 0, 2: 0, 3: 0 }, total: 0, missing: 0 },
        P1: { s: { 0: 0, 1: 0, 2: 0, 3: 0 }, total: 0, missing: 0 },
      }, total: 0, missing: 0 });
      expect(existsSync(join(dir, 'release', '9.9.8'))).toBe(false);
      await run('checklist', 'add', 'P0-SOLO', rubric(3), '--priority', 'P0', '--version', '9.9.7');
      stdout.length = 0;
      await run('budget', '--version', '9.9.7', '--json');
      expect(JSON.parse(stdout[0]!)).toMatchObject({
        byPriority: { P0: { s: { 3: 1 }, total: 3, missing: 0 } },
        total: 3,
      });
    } finally { log.mockRestore(); write.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  test('add → set → status JSON · actor · 사람 상태 · rm, 기존 help 명령 보존', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'T';
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.9', 'add', 'K1', '첫 칸');
      await run('--version', '9.9.9', 'set', 'K1', '--status', 'red', '--evidence', '#1');
      await run('--version', '9.9.9', 'status', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', red: 1, blocked: ['K1'] });
      expect(listChecklist('9.9.9').history.at(-2)).toMatchObject({ by: 'T', id: 'K1', field: 'evidence', to: '#1', dev: devVersion() });
      expect(listChecklist('9.9.9').history.at(-1)).toMatchObject({ by: 'T', id: 'K1', field: 'status', to: 'red', dev: devVersion() });
      await run('status', '--version', '9.9.9');
      expect(lines.slice(-4).join('\n')).toContain('🔴 칸: K1');
      await run('list', '--version', '9.9.9', '--json');
      expect(JSON.parse(lines.at(-1)!).items).toHaveLength(1);
      await run('rm', 'K1', '--version', '9.9.9');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      const cmd = new Command(); registerReleaseCommands(cmd);
      const release = cmd.commands.find((c) => c.name() === 'release')!;
      // recover-landing is part of this PR's CLI surface; keep the registered command and its help discoverable.
      expect(release.commands.map((c) => c.name())).toEqual(['roster-reconcile', 'feed', 'status', 'critpath', 'graph', 'cadence', 'line', 'current', 'revision', 'gate-shards', 'schedule', 'place', 'rebalance', 'rollover-stranded', 'budget', 'pull-forward', 'checklist', 'prepare', 'yank', 'publish', 'tag', 'verify', 'notes', 'cut-branch', 'run', 'traffic-prep', 'preflight', 'light-rc', 'resume', 'recover', 'recover-landing', 'gate-history', 'rehearsal', 'auto-start']);
      expect(release.commands.find((c) => c.name() === 'recover-landing')!.helpInformation()).toContain('착지 알림 수동 재생 입구');
      expect(release.commands.find((c) => c.name() === 'prepare')!.helpInformation()).toContain('네트워크 쓰기 없음');
      expect(release.commands.find((c) => c.name() === 'publish')!.helpInformation()).toContain('--notes-file <file>');
      expect(release.commands.find((c) => c.name() === 'verify')!.helpInformation()).toContain('--public-repo <owner/name>');
      expect(release.commands.find((c) => c.name() === 'run')!.helpInformation()).toContain('--if-ready');
      expect(release.commands.find((c) => c.name() === 'preflight')!.helpInformation()).toContain('--countdown');
      expect(release.commands.find((c) => c.name() === 'resume')!.helpInformation()).toContain('--dry-run');
    } finally {
      jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  });

  test('set replaces the stored proof as a pair and list returns it on the same cell', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-set-proof-'));
    setElanousConfigDir(dir);
    const run = (...args: string[]) => simCli(['release', 'checklist', '--version', '9.9.9', ...args], {
      allowPaths: [['release', 'checklist']], stateRoot: dir,
    });
    try {
      expect((await run('add', 'PROOF', 'Original', '--kind', 'ops', '--proof-universe', 'sim', '--proof-command', 'eln sim run ops/OLD')).exitCode).toBe(0);
      expect((await run('set', 'PROOF', '--proof-universe', 'test', '--proof-command', 'bun test src/new.test.ts')).exitCode).toBe(0);
      for (const args of [['--proof-universe', 'sim'], ['--proof-command', 'bun test src/wrong.test.ts']]) {
        expect((await run('set', 'PROOF', ...args)).exitCode).toBe(1);
      }
      const { items } = JSON.parse((await run('list', '--json')).stdout);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ id: 'PROOF', title: 'Original', doneProof: { universe: 'test', command: 'bun test src/new.test.ts' } });
    } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('add/set --kind postpub persists; bogus remains rejected and help identifies the post-publication gate exception', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-postpub-cli-'));
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('add', 'POSTPUB-VERIFY', '발행 뒤 실측', '--kind', 'postpub', '--proof-universe', 'ops-synthetic', '--proof-command', 'eln sim run postpub');
      expect(listChecklist('9.9.9').items[0]?.kind).toBe('postpub');
      await run('add', 'SCREEN', '다섯 화면', '--kind', 'screen');
      await expect(run('set', 'SCREEN', '--proof-universe', 'sim')).rejects.toThrow('Provide both');
      await expect(run('set', 'SCREEN', '--proof-command', 'bun test src/x.test.ts')).rejects.toThrow('Provide both');
      await run('set', 'SCREEN', '--kind', 'postpub', '--proof-universe', 'test', '--proof-command', 'bun test src/x.test.ts');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'SCREEN')?.kind).toBe('postpub');
      await expect(run('add', 'INVALID', 'invalid', '--kind', 'bogus')).rejects.toThrow('잘못된 발사 종류: bogus');
      await expect(run('set', 'SCREEN', '--kind', 'bogus')).rejects.toThrow('잘못된 발사 종류: bogus');
      expect(listChecklist('9.9.9').items).toHaveLength(2);
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'SCREEN')?.kind).toBe('postpub');
      const cmd = new Command(); registerReleaseCommands(cmd);
      const checklist = cmd.commands.find((item) => item.name() === 'release')!.commands.find((item) => item.name() === 'checklist')!;
      for (const name of ['add', 'set']) expect(checklist.commands.find((item) => item.name() === name)!.options.find((option) => option.long === '--kind')?.description).toContain('postpub = 발행 뒤 실측 칸 — 판 관문이 발행 전 판정에서 빼고 따로 센다');
    } finally { output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('DOC-REFS: the real add/set --ref entry stores repo files once, refuses folders and .. segments, and list JSON shows refs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-refs-cli-'));
    setElanousConfigDir(dir);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('add', 'R1', 'refs cell', '--ref', 'package.json');
      await run('add', 'R0', 'no refs');
      await run('set', 'R1', '--ref', 'package.json', 'src/release-loop/checklist.ts#normalizeRefs');
      await expect(run('set', 'R1', '--ref', 'src')).rejects.toBeInstanceOf(CliUserError);
      await expect(run('set', 'R1', '--ref', 'src/../package.json')).rejects.toBeInstanceOf(CliUserError);
      await run('list', '--json');
      const items = JSON.parse(lines.at(-1)!).items as Array<{ id: string; refs?: string[] }>;
      expect(items.find((item) => item.id === 'R1')?.refs).toEqual(['package.json', 'src/release-loop/checklist.ts#normalizeRefs']);
      expect(Object.keys(items.find((item) => item.id === 'R0')!)).not.toContain('refs');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'R1')?.refs).toEqual(['package.json', 'src/release-loop/checklist.ts#normalizeRefs']);
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('DOC-REFS: the real set --ref entry, run inside another git repository, accepts that repository\'s document (installed CLI case)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-refs-repo-cli-'));
    // A git repository outside the code tree: its docs/ exists only there, like the user's repository for an installed CLI.
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'release-refs-repo-')));
    mkdirSync(join(repo, 'docs', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'RFC-x.md'), '# x\n');
    expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
    setElanousConfigDir(dir);
    const before = process.cwd();
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run('add', 'R1', 'refs cell');
      process.chdir(join(repo, 'docs', 'sub'));
      await run('set', 'R1', '--ref', 'docs/RFC-x.md#A5');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'R1')?.refs).toEqual(['docs/RFC-x.md#A5']);
      process.chdir(tmpdir());
      await expect(run('set', 'R1', '--ref', 'docs/RFC-y.md')).rejects.toBeInstanceOf(CliUserError);
    } finally {
      process.chdir(before); output.mockRestore(); resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true });
    }
  });

  test('owner 필터는 자리와 하위 자리 경계를 지키고 claim CLI 의 강제 이력이 JSON 에 보인다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-claim-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('add', 'A', 'release', '--owner', 'TC/rel');
      await run('add', 'B', 'parent', '--owner', 'TC');
      await run('add', 'C', 'marketing', '--owner', 'MK');
      for (const invalid of ['tc/Rel', 'TC/', 'T']) {
        await expect(run('add', `bad-${invalid}`, 'bad', '--owner', invalid)).rejects.toBeInstanceOf(CliUserError);
        await expect(run('set', 'A', '--owner', invalid)).rejects.toBeInstanceOf(CliUserError);
      }
      expect(listChecklist('9.9.9').items).toHaveLength(3);
      for (const mode of ['list', 'status']) {
        await run(mode, '--owner', 'TC', '--json');
        expect(JSON.parse(lines.at(-1)!)).toMatchObject({ items: [{ id: 'A' }, { id: 'B' }], byOwner: { 'TC/rel': 1, TC: 1 }, bySeat: { TC: 2 }, yellow: 2 });
        await run(mode, '--owner', 'TC/rel', '--json');
        expect(JSON.parse(lines.at(-1)!)).toMatchObject({ items: [{ id: 'A' }], bySeat: { TC: 1 }, yellow: 1 });
      }
      await run('status', '--json');
      expect(JSON.parse(lines.at(-1)!).bySeat).toEqual({ TC: 2, MK: 1 });
      process.env.ELANOUS_TRACK = 'TC';
      await run('claim', 'B', '--by', 'TC/rel', '--json');
      expect(JSON.parse(lines.at(-1)!).history.at(-1)).toMatchObject({ field: 'claim', from: 'TC', to: 'TC/rel' });
      process.env.ELANOUS_TRACK = 'MK';
      await expect(run('claim', 'A', '--by', 'TC/docs')).rejects.toThrow('칸 주인 또는 OP만 claim 할 수 있다 (caller: MK)');
      process.env.ELANOUS_TRACK = 'OP';
      await run('claim', 'C', '--by', 'TC/docs', '--force', '--reason', 'fixture repair', '--json');
      expect(JSON.parse(lines.at(-1)!).history.at(-1)).toMatchObject({ field: 'claim', from: 'MK', to: 'TC/docs', force: true, reason: 'fixture repair' });
      await run('history', 'C', '--json');
      expect(JSON.parse(lines.at(-1)!).at(-1)).toMatchObject({ field: 'claim', from: 'MK', to: 'TC/docs', force: true });
      await run('set', 'C', '--evidence', 'proof', '--json');
      expect(JSON.parse(lines.at(-1)!).history.find((entry: { field: string; id: string }) => entry.field === 'claim' && entry.id === 'C')).toMatchObject({ to: 'TC/docs', force: true });
      await run('status', '--json');
      expect(JSON.parse(lines.at(-1)!).history.find((entry: { field: string; id: string }) => entry.field === 'claim' && entry.id === 'C')).toMatchObject({ to: 'TC/docs', force: true });
      await run('evidence', 'add', 'C', '#claim', '--json');
      expect(JSON.parse(lines.at(-1)!).find((entry: { field: string }) => entry.field === 'claim')).toMatchObject({ to: 'TC/docs', force: true });
      await run('export', '--json');
      expect(JSON.parse(lines.at(-1)!).history.find((entry: { field: string; id: string }) => entry.field === 'claim' && entry.id === 'C')).toMatchObject({ to: 'TC/docs', force: true });
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'C')?.owner).toBe('TC/docs');
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack; }
  });

  test('move CLI --reason is persisted across versions in checklistHistory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-move-reason-cli-'));
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    const run = async (...args: string[]) => {
      const cmd = new Command();
      registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' });
    };
    try {
      await run('add', 'K1', 'carry', '--version', '0.2.9');
      await run('add', 'OTHER', 'unrelated', '--version', '0.2.9');
      await expect(run('move', 'K1', '--from', '0.2.9', '--to', '0.2.10')).rejects.toThrow('이동 이유가 필요하다');
      await run('move', 'K1', '--from', '0.2.9', '--to', '0.2.10', '--reason', 'next cut');
      await run('move', 'K1', '--from', '0.2.10', '--to', '0.2.11', '--reason', 'needs more work');
      const entries = checklistHistory('K1');
      expect(entries.map(({ version, field }) => [version, field])).toEqual([
        ['0.2.9', 'add'], ['0.2.10', 'move'], ['0.2.10', 'writer'], ['0.2.11', 'writer'], ['0.2.11', 'move'],
      ]);
      expect(entries.filter(({ field }) => field === 'move').map(({ from, to, at, reason }) => ({ from, to, at, reason }))).toEqual([
        { from: '0.2.9', to: '0.2.10', at: expect.any(String), reason: 'next cut' },
        { from: '0.2.10', to: '0.2.11', at: expect.any(String), reason: 'needs more work' },
      ]);
      expect(entries.every(({ id, at }) => id === 'K1' && !Number.isNaN(Date.parse(at)))).toBe(true);
      expect(entries.every((entry, index) => index === 0 || entry.at >= entries[index - 1]!.at)).toBe(true);
      expect(checklistHistory('OTHER').map(({ field }) => field)).toEqual(['add']);
      expect(listChecklist('0.2.11').history.find((entry) => entry.field === 'move')).toMatchObject({ reason: 'needs more work' });
    } finally {
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  });

  test('move · retitle · evidence add · history · export CLI 가 SQLite 기록과 JSON 스냅샷을 만든다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-features-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      // CELL-GREEN-JUDGE-ONLY (#46525): the green fixture is an ops cell (a contract cell goes green only through the judge door)
      await run('add', 'L13e', '옛 제목', '--version', '0.2.9', '--kind', 'ops');
      await run('set', 'L13e', '--version', '0.2.9', '--status', 'green');
      await run('retitle', 'L13e', '새 제목', '--version', '0.2.9');
      await run('evidence', 'add', 'L13e', '#123', '--version', '0.2.9');
      await run('move', 'L13e', '--from', '0.2.9', '--to', '0.2.10', '--reason', 'next release');
      await run('history', 'L13e', '--json');
      const rows = JSON.parse(lines.at(-1)!);
      expect(rows.map((row: { field: string }) => row.field)).toEqual(['add', 'status', 'title', 'evidence.add', 'move', 'writer']);
      expect(rows.find((row: { field: string }) => row.field === 'move')).toMatchObject({ version: '0.2.10', from: '0.2.9', to: '0.2.10' });
      await run('claim', 'L13e', '--version', '0.2.10', '--by', 'TC');
      lines.length = 0;
      await run('history', 'L13e');
      expect(lines[0]).toMatch(/^L13e · 새 제목 · 담당 TC · 종류 - · 처음 \S+$/);
      expect(lines[1]).toMatch(/^  근거 0\.2\.10 #123 \(\S+ \S+\)$/);
      expect(listChecklist('0.2.9').items).toEqual([]);
      expect(listChecklist('0.2.10').items[0]).toMatchObject({ title: '새 제목', status: 'green', evidence: '#123' });
      await run('export', '--version', '0.2.10');
      // The list view derives claim fields from history. The SQLite export stores the claim event itself.
      const snapshot = listChecklist('0.2.10');
      const [{ claimedBy, claimedAt, ...stored }] = snapshot.items;
      expect(claimedBy).toBe('TC');
      expect(claimedAt).toBe(snapshot.history.find(row => row.field === 'claim')!.at);
      expect(JSON.parse(readFileSync(join(dir, 'release/0.2.10/checklist.json'), 'utf8'))).toEqual({ ...snapshot, items: [stored] });
    } finally {
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  }, 15_000);

  test('판 번호가 다른 판의 별칭과 충돌해도 실제 판 번호를 우선한다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-collision-'));
    setElanousConfigDir(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ release: { codenames: { '0.2.5': '9.9.9', '9.9.9': 'graph' } } }));
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.9', 'add', 'K1', 'real version');
      await run('status', '--version', '9.9.9', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', codename: 'graph', yellow: 1 });
      expect(listChecklist('0.2.5').items).toHaveLength(0);
      await run('status', '--version', 'graph', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', yellow: 1 });
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('기본 개발판·별칭 조회·씨앗 CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-alias-'));
    setElanousConfigDir(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ release: { codenames: { '0.2.5': 'graph' } } }));
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      const roadmap = join(dir, 'roadmap.md');
      writeFileSync(roadmap, '| K1 | 완료 증명 없는 옛 씨앗 | 🟡 |\n');
      await expect(run('seed', '--version', '0.2.5', '--from', roadmap)).rejects.toThrow('완료 증명(doneProof');
      expect(listChecklist('0.2.5')).toMatchObject({ items: [], history: [] });
      await run('add', 'K1', '별칭 조회 픽스처', '--version', '0.2.5');
      await run('status', '--version', 'graph', '--json');
      const result = JSON.parse(lines.at(-1)!);
      expect(result).toMatchObject({ version: '0.2.5', codename: 'graph', dev: devVersion(), items: [{ id: 'K1' }] });
      expect(result.history[0].dev).toBe(devVersion());
      await run('status', '--version', 'graph');
      expect(lines.at(-4)).toContain('0.2.5 (graph)');
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });
});

test('isolated checklist ledger skips HQ adjudication and records the bypass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-hq-cli-'));
  setElanousConfigDir(dir);
  const events: Array<{ category: string; event: string; data: unknown }> = [];
  const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { events.push({ category, event, data }); });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const previous = process.exitCode;
  const hq: HqDeps = { store: { read: () => { throw new Error('HQ adjudicator contacted'); }, cas: () => { throw new Error('HQ adjudicator contacted'); } } };
  const run = async (...args: string[]) => { const cli = new Command(); registerReleaseCommands(cli, {}, {}, hq); await cli.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
  try {
    process.exitCode = 0;
    await run('add', 'K1', 'Isolated');
    await run('set', 'K1', '--status', 'red', '--hq-override');
    await run('evidence', 'add', 'K1', '#proof');
    expect(listChecklist('9.9.9').items[0]).toMatchObject({ status: 'red', evidence: '#proof' });
    expect(process.exitCode).toBe(0);
    expect(events).toContainEqual({ category: 'hq.fence', event: 'skipped-isolated', data: { root: dir, command: 'release checklist set' } });
    expect(events.filter(({ category, event }) => category === 'hq.fence' && event !== 'skipped-isolated')).toEqual([]);
  } finally { process.exitCode = previous ?? 0; observation.mockRestore(); error.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('actual isolated checklist CLI ignores a foreign HQ lease without an override', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-hq-child-'));
  const store = fileLeaseStore(join(dir, 'hq', 'lease.json'), () => 100);
  const run = (...args: string[]) => spawnSync('bun', ['bin/elanous.mjs', `--test=${dir}`, 'release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)],
    { cwd: join(import.meta.dir, '..', '..'), encoding: 'utf8', timeout: 60_000 });
  try {
    expect(store.cas(null, serializeLease({ holder: 'other-host', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    const added = run('add', 'K1', 'Fixture');
    expect(added.status, added.stderr).toBe(0);
    expect(added.stderr).not.toContain('hq override:');
    const updated = run('set', 'K1', '--status', 'red');
    expect(updated.status, updated.stderr).toBe(0);
    expect(JSON.parse(run('list', '--json').stdout).items).toMatchObject([{ id: 'K1', status: 'red' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180_000);

test('isolated schedule and evidence writes bypass the lease; a schedule targeting another ledger remains fenced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-hq-other-'));
  setElanousConfigDir(dir);
  const store = fileLeaseStore(join(dir, 'lease.json'), () => 100);
  const hq: HqDeps = { store, config: { hostName: 'mbp', standby: 'msb1' }, hostPath: join(tmpdir(), 'release-cli-test-no-host-marker-' + process.pid), localPath: join(dir, 'local.json'), seenPath: join(dir, 'seen-generation'), now: () => 100, log: (() => {}) as HqDeps['log'] };
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  const error = spyOn(console, 'error').mockImplementation((line: string) => { lines.push(line); });
  const before = process.exitCode;
  try {
    const cli = new Command();
    registerReleaseCommands(cli, {}, { run: () => ({ status: 0, stdout: '[]', stderr: '' }) }, hq);
    const run = async (...args: string[]) => cli.parseAsync(['release', ...withChecklistProof(args)], { from: 'user' });
    expect(store.cas(null, serializeLease({ holder: 'msb1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    process.exitCode = 0;
    await run('schedule', 'set', '--version', '9.9.9', '--cut-at', '2026-10-04T12:00+09:00');
    expect(process.exitCode).toBe(0);
    expect(getSchedule('9.9.9')?.cutAt).toBe('2026-10-04T03:00:00.000Z');
    await run('checklist', '--version', '9.9.9', 'landed-but-yellow', '--apply-evidence');
    expect(process.exitCode).toBe(0);
    await run('checklist', '--version', '9.9.9', 'landed-but-yellow', '--dry-run');
    expect(process.exitCode).toBe(0);
    const outside = join(dir, '..', 'release-hq-outside-' + process.pid);
    const fenced = new Command();
    registerReleaseCommands(fenced, { ledgerRoot: outside }, {}, hq);
    await fenced.parseAsync(['release', 'schedule', 'set', '--version', '9.9.9', '--cut-at', '2026-10-04T12:00+09:00'], { from: 'user' });
    expect(process.exitCode).toBe(4);
    expect(lines.at(-1)).toContain('본부는 msb1 gen 2');
    expect(existsSync(join(outside, 'release', 'features.sqlite'))).toBe(false);
  } finally { process.exitCode = before ?? 0; error.mockRestore(); log.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('place and rebalance refuse a foreign HQ before writing the schedule ledger; dry-run does not ask the fence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-placement-fence-'));
  const ledger = join(dir, 'external-ledger');
  const store = fileLeaseStore(join(dir, 'lease.json'), () => 100);
  const hq: HqDeps = { store, config: { hostName: 'mbp', standby: 'msb1' }, hostPath: join(tmpdir(), 'release-cli-test-no-host-marker-' + process.pid), localPath: join(dir, 'local.json'), seenPath: join(dir, 'seen-generation'), now: () => 100, log: (() => {}) as HqDeps['log'] };
  const errors: string[] = [];
  const error = spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line); });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  const before = process.exitCode;
  const track = process.env.ELANOUS_TRACK;
  try {
    setElanousConfigDir(join(dir, 'instance'));
    process.env.ELANOUS_TRACK = 'OP';
    const cli = new Command();
    registerReleaseCommands(cli, { ledgerRoot: ledger }, {}, hq);
    const run = (...args: string[]) => cli.parseAsync(['release', ...withChecklistProof(args)], { from: 'user' });
    await run('checklist', 'add', 'K1', 'Fixture', '--version', '9.9.9', '--owner', 'OP', '--priority', 'P1', '--deadline-version', '9.9.9');
    setSchedule('9.9.9', { cutAt: '2099-10-04T12:00+09:00', landBy: '2099-10-04T11:00+09:00' }, 'fixture', ledger);
    expect(store.cas(null, serializeLease({ holder: 'msb1', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    process.exitCode = 0;
    await run('place', 'K1');
    expect(process.exitCode).toBe(4);
    expect(errors.at(-1)).toBe('본부는 msb1 gen 2 — 원장 쓰기는 지금 본부로 보내라 (수동 우회: --hq-override, 관측)');
    expect(listChecklist('9.9.9').items).toMatchObject([{ id: 'K1', priority: 'P1' }]);
    process.exitCode = 0;
    await run('rebalance', '--version', '9.9.9');
    expect(process.exitCode).toBe(4);
    expect(errors.at(-1)).toContain('지금 본부로 보내라');
    expect(listChecklist('9.9.9').items).toHaveLength(1);
    process.exitCode = 0;
    const count = errors.length;
    await run('rebalance', '--version', '9.9.9', '--dry-run');
    expect(errors).toHaveLength(count);
    expect(process.exitCode).toBe(0);
  } finally {
    process.exitCode = before ?? 0;
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    error.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
  }
});

describe('release schedule CLI', () => {
  test('set/show/list KST 와 JSON UTC · 재설정 · 오프셋 없는 시각 오류', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-schedule-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'schedule', ...args], { from: 'user' }); };
    try {
      await run('set', '--version', '0.2.10', '--cut-at', '2026-10-03T08:00+09:00', '--land-by', '2026-10-03T06:30+09:00');
      expect(lines.at(-1)).toBe('0.2.10 컷 10-03(토) 08:00 KST · 착지 마감 06:30');
      await run('show', '--version', '0.2.10');
      expect(lines.at(-2)).toBe(lines.at(-3));
      expect(lines.at(-1)).toStartWith('발행 제안 — 실측 없음');
      await run('show', '--version', '0.2.10', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '0.2.10', cutAt: '2026-10-02T23:00:00.000Z', landBy: '2026-10-02T21:30:00.000Z', updatedBy: 'OP' });
      await run('list', '--json');
      expect(JSON.parse(lines.at(-1)!)).toHaveLength(1);
      await run('set', '--version', '0.2.10', '--cut-at', '2026-10-03T09:00+09:00');
      expect(lines.at(-1)).toBe('0.2.10 컷 10-03(토) 09:00 KST · 착지 마감 06:30');
      await run('sweep-due', '--version', '0.2.10', '--dirty-files', '2', '--at', '2026-10-02T15:00:00Z', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ decision: { reason: 'cadence', dirtyFiles: 2 } });
      await run('sweep-due', '--version', '0.2.10', '--dirty-files', '2', '--at', '2026-10-02T15:00:00Z');
      expect(lines.at(-1)).toContain('대상 2파일 · 증명서 나이 측정 불가');
      await run('sweep-due', '--version', '0.2.10', '--dirty-files', '2', '--last-sweep-at', '2026-10-02T13:00:00Z',
        '--at', '2026-10-02T15:00:00Z', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ decision: null });
      await run('sweep-due', '--version', '0.2.10', '--dirty-files', '1', '--last-sweep-at', '2026-10-02T21:00:00Z',
        '--at', '2026-10-02T22:30:00Z', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ decision: { reason: 'pre-cut', dirtyFiles: 1 } });
      await expect(run('set', '--version', '0.2.10', '--cut-at', '2026-10-03T08:00')).rejects.toThrow('오프셋 필요');
    } finally {
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  });
});

describe('release run CLI', () => {
  scopeReleaseCliFreshnessTestBase();
  test('a non-owner seat gets a --test refusal before any production release graph starts', async () => {
    const previousTrack = process.env.ELANOUS_TRACK;
    const ledgerRoot = mkdtempSync(join(tmpdir(), 'release-seat-launch-guard-'));
    const lines: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
      lines.push(String(chunk).trim());
      (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
      return true;
    }) as typeof process.stdout.write);
    let graphStarts = 0;
    try {
      resetElanousConfigDir();
      setElanousConfigDir(prodInstanceRoot());
      process.env.ELANOUS_TRACK = 'POD-REUSE-2';
      for (let attempt = 0; attempt < 3; attempt++) {
        process.exitCode = 0;
        const command = new Command();
        registerReleaseCommands(command, { ledgerRoot, freezeRoot: ledgerRoot, graph: (async () => {
          graphStarts++;
          throw new Error('production graph must not start in this simulation');
        }) as never });
        await command.parseAsync(['release', 'run', '--version', '0.3.7', '--json'], { from: 'user' });
        expect(process.exitCode).toBe(1);
        expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: false, reason: 'seat-launch-refused', error: expect.stringContaining('--test') });
      }
      expect(graphStarts).toBe(0);
      expect(existsSync(join(ledgerRoot, 'graph-runs', 'release-loop'))).toBe(false);
    } finally {
      output.mockRestore();
      resetElanousConfigDir();
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
      process.exitCode = 0;
      rmSync(ledgerRoot, { recursive: true, force: true });
    }
  });

  test('a live graph runner ledger blocks a second CLI process with its actual run identity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-single-flight-real-ledger-'));
    const graph = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
    let entered!: () => void;
    let release!: () => void;
    const atNode = new Promise<void>((resolve) => { entered = resolve; });
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const runId = 'real-ledger-first';
    const first = runGraph(graph, { runId, input: { version: '0.2.34', previousVersion: '0.2.33', gatePodPool: 'pool' }, deps: { root: dir,
      runBash: async () => { entered(); await waiting; return { exitCode: 1, stdout: '{"outcome":"fail"}\n', stderr: '' }; } } });
    try {
      await atNode;
      const stateFile = join(dir, 'graph-runs', 'release-loop', `${runId}.json`);
      const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { status: string; pid: number; startedAt: string };
      expect(saved.status).toBe('running');
      const second = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../bin/elanous.mjs'), '--config-dir', dir,
        'release', 'run', '--version', '0.2.34', '--json'], { env: { ...process.env, ELANOUS_STATE_DIR: dir }, timeout: 30_000 });
      expect(second.exitCode).toBe(1);
      const refusal = JSON.parse(second.stdout.toString().trim().split('\n').at(-1)!) as Record<string, unknown>;
      expect(refusal).toMatchObject({ ok: false, reason: 'already-running', runId, pid: saved.pid, startedAt: saved.startedAt });
      expect(readFileSync(stateFile, 'utf8')).toContain('"status": "running"');
    } finally { release(); await first; rmSync(dir, { recursive: true, force: true }); }
  }, 45_000);

  test('a second direct or scheduled run refuses a live release-loop ledger record before graph launch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-single-flight-cli-'));
    const runId = 'existing-release-run';
    const startedAt = '2026-10-20T04:40:00.000Z';
    const pidStartedAt = new Date(psProcessStartMs(process.pid)!).toISOString();
    const stateDir = join(dir, 'graph-runs', 'release-loop');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, `${runId}.json`), JSON.stringify({ graphId: 'release-loop', runId,
      status: 'running', pid: process.pid, pidStartedAt, startedAt, path: [], nodes: [], input: { version: '0.2.34' } }));
    let launches = 0;
    const errors: string[] = [];
    const consoleError = spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { errors.push(parts.join(' ')); });
    const before = process.exitCode;
    setElanousConfigDir(dir);
    try {
      for (const args of [[], ['--if-ready']]) {
        process.exitCode = 0;
        const cli = new Command();
        registerReleaseCommands(cli, { ledgerRoot: dir, graph: async () => { launches++; return { status: 'done' } as never; } });
        await cli.parseAsync(['release', 'run', '--version', '0.2.34', ...args], { from: 'user' });
        expect(process.exitCode).toBe(1);
      }
      expect(launches).toBe(0);
      expect(errors).toHaveLength(2);
      for (const message of errors) {
        expect(message).toContain(runId);
        expect(message).toContain(`pid=${process.pid}`);
        expect(message).toContain(`startedAt=${startedAt}`);
        expect(message).not.toContain('--force-new');
      }
      mkdirSync(join(dir, 'release', '0.2.33'), { recursive: true });
      writeFileSync(join(dir, 'release', '0.2.33', 'release.json'), JSON.stringify({ version: '0.2.33', publishedAt: startedAt }));
      process.exitCode = 0;
      const forced = new Command();
      registerReleaseCommands(forced, { ledgerRoot: dir, freezeRoot: dir, assertCliCurrent: () => {}, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: true, red: [], undecided: [], blocked: [] }),
        graph: async () => { launches++; return { status: 'done' } as never; } });
      await forced.parseAsync(['release', 'run', '--version', '0.2.34', '--force-new'], { from: 'user' });
      expect(errors.slice(2)).toHaveLength(1);
      expect(errors[2]).toContain(runId);
      expect(errors[2]).not.toContain('--force-new');
      expect(launches).toBe(0);
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = before ?? 0; consoleError.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 45_000);
  test('direct --force-new rechecks checklist after its start marker before graph launch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-force-start-recheck-'));
    const before = process.exitCode;
    const error = spyOn(console, 'error').mockImplementation(() => {});
    let checks = 0;
    let launches = 0;
    try {
      process.exitCode = 0;
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: dir,
        checklist: () => {
          checks++;
          expect(readActiveForceReleaseRun('0.2.34', dir)).toMatchObject({ pid: process.pid });
          return { ok: false, red: ['hold'], undecided: [], blocked: [] };
        },
        graph: async () => { launches++; return { status: 'done' } as never; } });
      await cli.parseAsync(['release', 'run', '--version', '0.2.34', '--force-new'], { from: 'user' });
      expect(checks).toBe(1);
      expect(launches).toBe(0);
      expect(process.exitCode).toBe(1);
      expect(readActiveForceReleaseRun('0.2.34', dir)).toBeUndefined();
    } finally { process.exitCode = before ?? 0; error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('a resume ledger appearing after CLI preflight is refused under the shared graph flock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-resume-race-'));
    const stateDir = join(dir, 'graph-runs', 'release-loop');
    const before = process.exitCode;
    const error = spyOn(console, 'error').mockImplementation(() => {});
    let launches = 0;
    try {
      mkdirSync(stateDir, { recursive: true });
      process.exitCode = 0;
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
        checklist: () => {
          writeFileSync(join(stateDir, 'late-resume.json'), JSON.stringify({ graphId: 'release-loop', runId: 'late-resume',
            status: 'running', pid: process.pid, pidStartedAt: new Date(psProcessStartMs(process.pid)!).toISOString(),
            startedAt: new Date().toISOString(), input: { version: '0.2.34' } }));
          return { ok: true, red: [], undecided: [], blocked: [] };
        },
        graph: async () => { launches++; return { status: 'done' } as never; } });
      await cli.parseAsync(['release', 'run', '--version', '0.2.34'], { from: 'user' });
      expect(launches).toBe(0);
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = before ?? 0; error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('release resume --dry-run prints the full-gate plan and changes no resume state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-cli-'));
    const repo = join(root, 'repo'), remote = join(root, 'remote.git');
    mkdirSync(repo);
    mkdirSync(join(repo, 'node_modules'), { recursive: true });
    mkdirSync(join(repo, 'apps', 'pwa', 'node_modules'), { recursive: true });
    const git = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=cli-test', '-c', 'user.email=cli-test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    const lines: string[] = [];
    const output = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write);
    const messages: string[] = [];
    const log = spyOn(console, 'error').mockImplementation((message: string) => { messages.push(message); });
    const beforeExit = process.exitCode, previousCwd = process.cwd();
    try {
      git(repo, 'init', '-q', '-b', 'release/0.2.19');
      writeFileSync(join(repo, 'cut.txt'), 'cut\n');
      const graphSnapshot = installPinnedReleaseFiles(repo);
      git(repo, 'add', 'cut.txt', 'graphs/release');
      git(repo, 'commit', '-q', '-m', 'release cut');
      const cut = git(repo, 'rev-parse', 'HEAD');
      git(root, 'init', '-q', '--bare', remote);
      git(repo, 'remote', 'add', 'origin', remote);
      git(repo, 'push', '-q', '-u', 'origin', 'release/0.2.19');
      const runId = 'dry-run-cli';
      const statePath = join(root, 'graph-runs', 'release-loop', `${runId}.json`);
      mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
      const state = {
        graphId: 'release-loop', runId, status: 'failed', input: { version: '0.2.19', branchCut: true },
        path: ['version-release', 'gate', 'tui', 'failed'],
        nodes: [{ nodeId: 'version-release', ok: true, executed: true, exit: 0,
          output: JSON.stringify({ outcome: 'ok', version: '0.2.19', commit: cut, branch: 'release/0.2.19' }) }],
        executed: 1, dryRun: false, statePath, graphSnapshot,
      };
      writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
      const originalState = readFileSync(statePath, 'utf8');
      const refsBefore = git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin');
      setElanousConfigDir(root);
      process.chdir(repo);
      process.exitCode = 0;
      const cli = new Command(); registerReleaseCommands(cli);
      await cli.parseAsync(['release', 'resume', '--run', runId, '--from', 'gate', '--no-partial', '--dry-run', '--command-root', repo, '--json'], { from: 'user' });
      const result = JSON.parse(lines.at(-1)!) as { ok: boolean; gatePlan: { mode: string }; nextAttempt: number; priorCountKnown: boolean; preflight: string };
      expect(result).toMatchObject({ ok: true, gatePlan: { mode: 'full' }, nextAttempt: 1, priorCountKnown: true, preflight: 'passed' });
      expect(messages.join('\n')).toContain('시도 1 · 실행·원장 변경 없음');
      expect(process.exitCode).toBe(0);
      expect(readFileSync(statePath, 'utf8')).toBe(originalState);
      expect(existsSync(join(root, 'release', '0.2.19', 'resume-attempts', `${runId}.json`))).toBe(false);
      expect(git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin')).toBe(refsBefore);
      // Older resumed runs have no attempt ledger. Their earlier count remains unknown.
      writeFileSync(statePath, `${JSON.stringify({ ...state, resume: { from: 'gate', at: new Date().toISOString(), previousStatus: 'failed' } }, null, 2)}\n`);
      const legacyState = readFileSync(statePath, 'utf8');
      lines.length = 0;
      messages.length = 0;
      await cli.parseAsync(['release', 'resume', '--run', runId, '--from', 'gate', '--no-partial', '--dry-run', '--command-root', repo, '--json'], { from: 'user' });
      const legacyResult = JSON.parse(lines.at(-1)!) as { nextAttempt: number; priorCountKnown: boolean };
      expect(legacyResult).toMatchObject({ nextAttempt: 1, priorCountKnown: false });
      expect(messages.join('\n')).toContain('새 원장 기록 1 (이전 횟수 미측정) · 실행·원장 변경 없음');
      expect(readFileSync(statePath, 'utf8')).toBe(legacyState);
      expect(existsSync(join(root, 'release', '0.2.19', 'resume-attempts', `${runId}.json`))).toBe(false);
    } finally {
      process.chdir(previousCwd); process.exitCode = beforeExit ?? 0;
      output.mockRestore(); log.mockRestore(); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true });
    }
  });

  test('--publish-at reaches the publish graph input on direct and --if-ready runs; omission preserves the input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-publish-at-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const inputs: unknown[] = [];
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    try {
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: dir, freezeRoot: dir, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
        graph: async (_path, options) => { inputs.push(options.input); return { status: 'done' } as never; } });
      const run = (...args: string[]) => cli.parseAsync(['release', 'run', '--version', '0.2.4', ...args], { from: 'user' });
      expect(cli.commands.find((c) => c.name() === 'release')!.commands.find((c) => c.name() === 'run')!.helpInformation()).toContain('--publish-at <iso>');
      await run('--publish-at', '2099-10-09T20:00+09:00');
      await run('--if-ready', '--publish-at', '2099-10-09T20:00+09:00');
      await run();
      expect(inputs).toEqual([
        { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', publishAt: '2099-10-09T11:00:00.000Z', branchCut: true, branchCutBaseCommit: verifiedMainForCliTests },
        { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', publishAt: '2099-10-09T11:00:00.000Z', branchCut: true, branchCutBaseCommit: verifiedMainForCliTests },
        { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true, branchCutBaseCommit: verifiedMainForCliTests },
      ]);
      process.exitCode = 0;
      await run('--publish-at', '2099-10-09T20:00');
      expect(inputs).toHaveLength(3);
      expect(process.exitCode).toBe(1);
      // Not ready: --if-ready would defer as a success — a malformed time is refused before readiness is read.
      let readinessReads = 0;
      const notReady = new Command();
      registerReleaseCommands(notReady, { ledgerRoot: dir, freezeRoot: dir, config: { gatePodPool: 'pool' },
        checklist: () => { readinessReads++; return { ok: false, red: ['X'], undecided: [], blocked: [], moved: [], knownIssues: [] } as never; },
        graph: async (_path, options) => { inputs.push(options.input); return { status: 'done' } as never; } });
      process.exitCode = 0;
      await notReady.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--publish-at', '2099-10-09T20:00'], { from: 'user' });
      expect(process.exitCode).toBe(1);
      expect(readinessReads).toBe(0);
      expect(inputs).toHaveLength(3);
      // A day that does not exist is refused, not rolled over into the next month — direct and --if-ready alike.
      for (const args of [['--publish-at', '2099-02-30T20:00+09:00'], ['--if-ready', '--publish-at', '2099-02-30T20:00+09:00'], ['--publish-at', '2099-10-09T24:00+09:00'], ['--if-ready', '--publish-at', '2099-10-09T24:00+09:00']]) {
        process.exitCode = 0;
        await notReady.parseAsync(['release', 'run', '--version', '0.2.4', ...args], { from: 'user' });
        expect(process.exitCode).toBe(1);
      }
      expect(readinessReads).toBe(0);
      expect(inputs).toHaveLength(3);
    } finally { process.exitCode = before ?? 0; output.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('release run while frozen fails (exit 1 · JSON failure); --if-ready defers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cli-freeze-proc-'));
    try {
      enableLandingFreeze({ reason: 'drill', by: 'MK' }, dir);
      const cli = (...args: string[]) => simCli(['release', 'run', '--version', '0.2.4', '--json', ...args], {
        allowPaths: [['release', 'run']], stateRoot: dir,
        env: { ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE: releaseCliTestCheckout },
      });
      const direct = await cli();
      expect(direct.exitCode).toBe(1);
      expect(JSON.parse(direct.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: false, reason: 'frozen' });
      const scheduled = await cli('--if-ready');
      expect(scheduled.exitCode).toBe(0);
      expect(JSON.parse(scheduled.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: true, skipped: true, reason: 'frozen' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a real graph run: the gate node refuses a freeze switched on after the run started, records it, and release run reports frozen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cli-freeze-realgraph-'));
    const root = join(dir, 'state');
    const ledger = join(dir, 'ledger');
    mkdirSync(join(ledger, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(ledger, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    // A graph of the release loop's own gate recipe → done | failed, run by the real graph runner.
    const graphDir = join(dir, 'graph');
    mkdirSync(graphDir, { recursive: true });
    writeFileSync(join(graphDir, 'release-loop.yaml'), [
      'graph_id: release-loop-freeze-probe', 'version: 1', 'entry_node: gate', 'terminal_nodes: [done, failed]', 'nodes:',
      "  - { node_id: gate, kind: gate, recipe: 'cmd:gate', max_visits: 1 }",
      '  - { node_id: done, kind: gate, max_visits: 1 }', '  - { node_id: failed, kind: gate, max_visits: 1 }',
      'edges:', '  - { from: gate, on: outcome, map: { ok: done, fail: failed, error: failed } }', '',
    ].join('\n'));
    writeFileSync(join(graphDir, 'recipes.yaml'), `gate:\n  command: 'bun ${join(import.meta.dir, '../../scripts/release-loop/gate-node.ts')} --json'\n  timeout_ms: 60000\n`);
    const lines: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const previousState = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = root;
      let state: Awaited<ReturnType<typeof runGraph>> | undefined;
      const cli = new Command();
      registerReleaseCommands(cli, { freezeRoot: root, ledgerRoot: ledger, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
        graph: async (_path, options) => {
          enableLandingFreeze({ reason: 'mid-run', by: 'OP' }, root); // after every entry check, before the gate node
          state = await runGraph(join(graphDir, 'release-loop.yaml'), { ...options, input: { ...(options.input as unknown as Record<string, unknown>), commit: 'a'.repeat(40) }, deps: {
            root,
            runBash: async (command, runOptions) => {
              const gateEntrypoint = join(import.meta.dir, '../../scripts/release-loop/gate-node.ts');
              assertReleaseGateNodeRecipe(command, gateEntrypoint);
              const gateLines: string[] = [];
              const log = spyOn(console, 'log').mockImplementation((value: unknown) => { gateLines.push(String(value)); });
              try {
                const env: NodeJS.ProcessEnv = { ...runOptions.env, ELANOUS_STATE_DIR: root };
                const exitCode = await runGateNode([], env, frozenGateRunner, undefined, undefined,
                  () => ({ status: 'measured', empty: true, reservations: 0, authoringLeases: 0, waitingJobs: 0, activeJobs: 0 }));
                return { stdout: gateLines.join('\n') + '\n', stderr: '', exitCode };
              } finally { log.mockRestore(); }
            },
          } });
          return state;
        } });
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(state?.status).toBe('failed');
      const gate = state!.nodes.find((node) => node.nodeId === 'gate')!;
      expect(gate.ok).toBe(false);
      expect(JSON.stringify(gate.output)).toContain('동결 중 · mid-run');
      const saved = JSON.parse(readFileSync(join(root, 'graph-runs', 'release-loop-freeze-probe', `${state!.runId}.json`), 'utf8'));
      expect(JSON.stringify(saved.nodes.find((node: { nodeId: string }) => node.nodeId === 'gate').output)).toContain('동결 중 · mid-run');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: false, reason: 'frozen' });
      expect(process.exitCode).toBe(1);
    } finally {
      write.mockRestore(); process.exitCode = 0;
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
  test('a freeze met by the gate node inside the release graph is reported as frozen; an unrelated failure keeps its reason', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cli-freeze-graph-'));
    const root = join(dir, 'state');
    const ledger = join(dir, 'ledger');
    mkdirSync(join(ledger, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(ledger, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const lines: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    try {
      const { disableLandingFreeze } = await import('../release-loop/landing-freeze.js');
      // Run the real gate node with its existing runner/probe seams: preserve freeze judgment while
      // keeping this test independent of whichever live Pod pool is configured on the host.
      const realGateOutput = async () => {
        enableLandingFreeze({ reason: 'mid-run', by: 'OP' }, root);
        const gateLines: string[] = [];
        const log = spyOn(console, 'log').mockImplementation((value: unknown) => { gateLines.push(String(value)); });
        const previousState = process.env.ELANOUS_STATE_DIR;
        process.env.ELANOUS_STATE_DIR = root;
        const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: root };
        try {
          env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ graphId: 'release-loop-freeze-probe', runId: 'freeze-probe',
            input: { commit: 'a'.repeat(40), version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod' }, outputs: {} });
          await runGateNode([], env, frozenGateRunner, undefined, undefined,
            () => ({ status: 'measured', empty: true, reservations: 0, authoringLeases: 0, waitingJobs: 0, activeJobs: 0 }));
          return gateLines.join('\n');
        } finally {
          log.mockRestore();
          if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
        }
      };
      let failure: 'freeze' | 'other' = 'freeze';
      const cli = new Command();
      registerReleaseCommands(cli, { freezeRoot: root, ledgerRoot: ledger, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
        graph: async () => {
          const output = failure === 'freeze' ? await realGateOutput() : (enableLandingFreeze({ reason: 'unrelated', by: 'OP' }, root), JSON.stringify({ outcome: 'regression', introduced: ['a > b'] }));
          return { status: 'failed', nodes: [{ nodeId: 'gate', ok: false, exit: 1, executed: true, output }] } as never;
        } });
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: false, reason: 'frozen' });
      expect(process.exitCode).toBe(1);
      disableLandingFreeze(root);
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: true, skipped: true, reason: 'frozen' });
      expect(process.exitCode).toBe(0);
      // A gate regression while a freeze happens to be on is still a regression, not a freeze.
      disableLandingFreeze(root);
      failure = 'other';
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      const last = JSON.parse(lines.at(-1)!);
      expect(last.ok).toBe(false);
      expect(last.reason).toBeUndefined();
      expect(process.exitCode).toBe(1);
    } finally { write.mockRestore(); process.exitCode = 0; rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  test('--if-ready defers (not fails) when the freeze is switched on after its entry check, at the run boundary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cli-freeze-late-'));
    const root = join(dir, 'state');
    const ledger = join(dir, 'ledger');
    mkdirSync(join(ledger, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(ledger, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    let graphCalls = 0;
    const lines: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    try {
      const cli = new Command();
      registerReleaseCommands(cli, { freezeRoot: root, ledgerRoot: ledger, config: { gatePodPool: 'pool' },
        checklist: () => { enableLandingFreeze({ reason: 'late', by: 'OP' }, root); return { ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }; },
        graph: async () => { graphCalls++; return { status: 'done' } as never; } });
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: true, skipped: true, reason: 'frozen' });
      expect(graphCalls).toBe(0);
      expect(process.exitCode).toBe(0);
      // A direct run hit by the same late freeze fails with the frozen reason.
      const { disableLandingFreeze } = await import('../release-loop/landing-freeze.js');
      disableLandingFreeze(root);
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: false, reason: 'frozen' });
      expect(graphCalls).toBe(0);
      expect(process.exitCode).toBe(1);
    } finally { write.mockRestore(); process.exitCode = 0; rmSync(dir, { recursive: true, force: true }); }
  });
  test('freeze skips --if-ready before readiness and --force-freeze executes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cli-freeze-'));
    const root = join(dir, 'state');
    const ledger = join(dir, 'ledger');
    mkdirSync(join(ledger, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(ledger, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    enableLandingFreeze({ reason: 'drill', by: 'MK' }, root);
    let checklistCalls = 0;
    let graphCalls = 0;
    const lines: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    try {
      const cli = new Command();
      registerReleaseCommands(cli, { freezeRoot: root, ledgerRoot: ledger, config: { gatePodPool: 'pool' },
        checklist: () => { checklistCalls++; return { ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }; },
        graph: async () => { graphCalls++; return { status: 'done' } as never; } });
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: true, skipped: true, reason: 'frozen' });
      expect([checklistCalls, graphCalls]).toEqual([0, 0]);
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--force-freeze', '--json'], { from: 'user' });
      expect([checklistCalls, graphCalls]).toEqual([1, 1]);
    } finally { write.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('--dry-run --json prints the complete ledger/config input on stdout without invoking the checklist or graph', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-cli-'));
    const ledger = join(dir, 'ledger');
    mkdirSync(join(ledger, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(ledger, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const loop = { gatePodPool: 'gate-pool', gatePodShards: 4, gatePodShardTimeoutSeconds: 240,
      gateRemote: 'msb1', gateRemoteMirror: '/mirror/repo.git', opsHosts: ['local', 'msb1'], internalDist: '~/dist', opsRestart: true };
    const configPath = join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({ release: { loop } }));
    let checklistCalls = 0;
    let graphCalls = 0;
    const stdout: string[] = [];
    const stderr: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write);
    const error = spyOn(console, 'error').mockImplementation((line: string) => { stderr.push(line); });
    const before = process.exitCode;
    try {
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: ledger, configPath,
        checklist: () => { checklistCalls++; throw new Error('dry-run invoked checklist'); },
        graph: async () => { graphCalls++; throw new Error('dry-run invoked graph'); } });
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--dry-run', '--json'], { from: 'user' });
      expect(stdout).toHaveLength(1);
      expect(stdout[0]!.endsWith('\n')).toBe(true);
      expect(JSON.parse(stdout[0]!)).toEqual({ ok: true, dryRun: true, input: { ...loop, version: '0.2.4', previousVersion: '0.2.3', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true } });
      expect(stderr.join('\n')).toContain('"previousVersion":"0.2.3"');
      expect([checklistCalls, graphCalls]).toEqual([0, 0]);
      expect(process.exitCode ?? 0).toBe(0);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('cut-branch CLI previews a temporary remote then pushes the picked release tip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cut-cli-git-'));
    const repo = join(dir, 'repo');
    const remote = join(dir, 'remote.git');
    const git = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      expect(result.status).toBe(0);
      return result.stdout.trim();
    };
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const previous = process.cwd();
    try {
      git(dir, 'init', '--bare', '-q', remote);
      git(dir, 'init', '-q', '-b', 'main', repo);
      git(repo, 'config', 'user.name', 'Fixture');
      git(repo, 'config', 'user.email', 'fixture@example.invalid');
      // This disposable repository must exercise the real push even when the parent pod installs a global hook.
      const hooks = join(dir, 'empty-hooks');
      mkdirSync(hooks);
      git(repo, 'config', 'core.hooksPath', hooks);
      git(repo, 'remote', 'add', 'origin', remote);
      writeFileSync(join(repo, 'package.json'), '{"version":"0.2.4"}\n');
      git(repo, 'add', 'package.json');
      git(repo, 'commit', '-q', '-m', 'cut');
      const base = git(repo, 'rev-parse', 'HEAD');
      writeFileSync(join(repo, 'fix.txt'), 'fix\n');
      git(repo, 'add', 'fix.txt');
      git(repo, 'commit', '-q', '-m', 'fix');
      const pick = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'push', '-q', '-u', 'origin', 'main');
      process.chdir(repo);
      const cli = new Command(); registerReleaseCommands(cli);
      await cli.parseAsync(['release', 'cut-branch', '--version', '0.2.4', '--base', base, '--pick', pick, '--dry-run'], { from: 'user' });
      expect(lines).toEqual([`release/0.2.4: ${base} + ${pick} (dry-run)`]);
      expect(git(repo, 'ls-remote', '--heads', 'origin', 'refs/heads/release/0.2.4')).toBe('');
      lines.length = 0;
      await cli.parseAsync(['release', 'cut-branch', '--version', '0.2.4', '--base', base, '--pick', pick], { from: 'user' });
      const tip = git(repo, 'ls-remote', '--heads', 'origin', 'refs/heads/release/0.2.4').split('\t')[0];
      expect(tip).toMatch(/^[0-9a-f]{40}$/);
      expect(lines).toEqual([`release/0.2.4: ${base} + ${pick}`, `release/0.2.4 → ${tip}`]);
      const help = cli.commands.find((c) => c.name() === 'release')!.commands.find((c) => c.name() === 'cut-branch')!.helpInformation();
      expect(help).toContain('--append');
    } finally { process.chdir(previous); output.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('--cut-commit reaches graph input in both normal and --if-ready runs, while the default stays unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cut-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const inputs: unknown[] = [];
    const currentCommit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8' }).stdout.trim();
    expect(currentCommit).toMatch(/^[0-9a-f]{40}$/u);
    const previous = process.exitCode;
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const cli = new Command(); registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
        graph: async (_path, opts) => { inputs.push(opts.input); return { status: 'done' } as never; } });
      for (const flags of [[], ['--cut-commit', currentCommit], ['--if-ready', '--cut-commit', currentCommit]])
        await cli.parseAsync(['release', 'run', '--version', '0.2.4', ...flags], { from: 'user' });
      expect(inputs).toEqual([
        { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true, branchCutBaseCommit: verifiedMainForCliTests },
        { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', cutCommit: currentCommit },
        { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', cutCommit: currentCommit },
      ]);
    } finally { output.mockRestore(); process.exitCode = previous ?? 0; rmSync(dir, { recursive: true, force: true }); }
  });

  test('an unresolved parent CLI revision refuses a cut before graph launch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-stale-cli-'));
    const stalePackage = join(dir, 'cli-package.git');
    const staleCli = '1'.repeat(40);
    const currentCut = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8' }).stdout.trim();
    const gitCommonDir = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: process.cwd(), encoding: 'utf8' }).stdout.trim();
    expect(staleCli).toMatch(/^[0-9a-f]{40}$/u);
    expect(currentCut).toMatch(/^[0-9a-f]{40}$/u);
    expect(spawnSync('git', ['init', '--bare', '-q', stalePackage], { encoding: 'utf8' }).status).toBe(0);
    writeFileSync(join(stalePackage, 'objects/info/alternates'), `${resolve(process.cwd(), gitCommonDir, 'objects')}\n`);
    mkdirSync(join(stalePackage, 'refs/heads'), { recursive: true });
    writeFileSync(join(stalePackage, 'refs/heads/stale-cli'), `${staleCli}\n`);
    writeFileSync(join(stalePackage, 'HEAD'), 'ref: refs/heads/stale-cli\n');
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    let graphCalls = 0;
    const errors: string[] = [];
    const errorOutput = spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line); });
    const previousExit = process.exitCode;
    // A partial-clone checkout would lazy-fetch the fake unresolved CLI sha over the network (88s measured on msb1); keep the check local.
    const previousLazyFetch = process.env.GIT_NO_LAZY_FETCH;
    process.env.GIT_NO_LAZY_FETCH = '1';
    try {
      setElanousConfigDir(dir);
      setCodeRevisionRootForTesting(stalePackage);
      const cli = new Command(); registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool' }, graph: async () => { graphCalls++; return { status: 'done' } as never; } });
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--cut-commit', currentCut], { from: 'user' });
      expect(graphCalls).toBe(0);
      expect(errors.join('\n')).not.toBeEmpty();
      expect(process.exitCode).toBe(1);
    } finally {
      if (previousLazyFetch === undefined) delete process.env.GIT_NO_LAZY_FETCH; else process.env.GIT_NO_LAZY_FETCH = previousLazyFetch;
      setCodeRevisionRootForTesting(undefined); resetElanousConfigDir(); errorOutput.mockRestore(); process.exitCode = previousExit ?? 0; rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('--dry-run --if-ready preserves the input preview without checking readiness, running the graph or writing a lock', async () => {
    for (const blocked of [true, false]) {
      const dir = mkdtempSync(join(tmpdir(), 'release-run-preview-'));
      const ledger = join(dir, 'ledger');
      mkdirSync(join(ledger, 'release', '0.2.3'), { recursive: true });
      writeFileSync(join(ledger, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
      const target = join(ledger, 'release', '0.2.4');
      const stdout: string[] = [];
      const human: string[] = [];
      const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { stdout.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
      const output = spyOn(console, 'log').mockImplementation((line: string) => { human.push(line); });
      const before = process.exitCode;
      let checklistCalls = 0;
      let graphCalls = 0;
      try {
        process.exitCode = 0;
        const cli = new Command();
        registerReleaseCommands(cli, { ledgerRoot: ledger, config: { gatePodPool: 'preview-pool' },
          checklist: () => { checklistCalls++; return { ok: !blocked, red: blocked ? ['K13'] : [], undecided: [], blocked: [], moved: [], knownIssues: [] }; },
          graph: async () => { graphCalls++; throw new Error('preview invoked graph'); } });
        await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--dry-run', '--if-ready', '--json'], { from: 'user' });
        expect(stdout).toHaveLength(1);
        expect(JSON.parse(stdout[0]!)).toEqual({ ok: true, dryRun: true, input: { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'preview-pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true } });
        expect([checklistCalls, graphCalls]).toEqual([0, 0]);
        expect(existsSync(target)).toBe(false);
        expect(process.exitCode).toBe(0);
        await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--dry-run', '--if-ready'], { from: 'user' });
        expect(human).toHaveLength(1);
        expect(human[0]).toStartWith('· 드라이런 0.2.4 · 입력 ');
        expect(JSON.parse(human[0]!.split(' · 입력 ')[1]!)).toEqual({ version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'preview-pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true });
        expect([checklistCalls, graphCalls]).toEqual([0, 0]);
        expect(existsSync(target)).toBe(false);
        expect(process.exitCode).toBe(0);
      } finally { process.exitCode = before ?? 0; write.mockRestore(); output.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
    }
  });

  test('--dry-run human output includes every graph input field without running the graph', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const before = process.exitCode;
    try {
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool', gateRemote: 'msb1' },
        graph: async () => { throw new Error('dry-run invoked graph'); } });
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--dry-run'], { from: 'user' });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('드라이런');
      expect(JSON.parse(lines[0]!.split(' · 입력 ')[1]!)).toEqual({ version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', gateRemote: 'msb1', branchCut: true });
      expect(process.exitCode ?? 0).toBe(0);
    } finally { process.exitCode = before ?? 0; output.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('schedule CLI and --if-ready use the injected run ledger even when the default ledger differs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-schedule-run-ledger-'));
    const globalLedger = join(dir, 'global');
    const runLedger = join(dir, 'run');
    setElanousConfigDir(globalLedger);
    const version = '0.2.10';
    const cutAt = '2099-10-03T08:00+09:00';
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const before = process.exitCode;
    let checklistCalls = 0;
    let graphCalls = 0;
    try {
      setSchedule(version, { cutAt: '2000-10-03T08:00+09:00' }, 'global-only');
      const cli = new Command();
      registerReleaseCommands(cli, {
        ledgerRoot: runLedger,
        checklist: () => { checklistCalls++; throw new Error('gate ran before injected cut'); },
        graph: async () => { graphCalls++; throw new Error('graph ran before injected cut'); },
      });
      const run = async (...args: string[]) => cli.parseAsync(['release', ...withChecklistProof(args)], { from: 'user' });
      await run('schedule', 'set', '--version', version, '--cut-at', cutAt);
      expect(lines.at(-1)).toBe('0.2.10 컷 10-03(토) 08:00 KST');
      await run('schedule', 'show', '--version', version, '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version, cutAt: '2099-10-02T23:00:00.000Z' });
      await run('schedule', 'list', '--json');
      expect(JSON.parse(lines.at(-1)!)).toHaveLength(1);
      expect(JSON.parse(lines.at(-1)!)[0].cutAt).toBe('2099-10-02T23:00:00.000Z');
      expect(existsSync(join(runLedger, 'release/features.sqlite'))).toBe(true);
      expect(getSchedule(version)?.cutAt).toBe('2000-10-02T23:00:00.000Z');
      expect(getSchedule(version, runLedger)?.cutAt).toBe('2099-10-02T23:00:00.000Z');
      await run('run', '--version', version, '--if-ready');
      expect(lines.at(-1)).toBe('· 준비 안 됨 0.2.10 · before-cut · before-cut (10-03(토) 08:00 KST)');
      expect([checklistCalls, graphCalls]).toEqual([0, 0]);
      expect(existsSync(join(runLedger, 'release', version, 'run.lock'))).toBe(false);
      expect(process.exitCode ?? 0).toBe(0);
    } finally {
      process.exitCode = before ?? 0; output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--if-ready skips a scheduled pre-cut release without creating a lock or running the graph', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-cut-cli-'));
    setElanousConfigDir(dir);
    const output: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, callback?: (error?: Error | null) => void) => { output.push(String(chunk)); callback?.(); return true; }) as typeof process.stdout.write);
    const before = process.exitCode;
    let graphCalls = 0;
    try {
      setSchedule('0.2.10', { cutAt: '2099-10-03T08:00+09:00' }, 'OP');
      const cli = new Command(); registerReleaseCommands(cli, { ledgerRoot: dir,
        checklist: () => { throw new Error('checklist before cut'); },
        graph: async () => { graphCalls++; throw new Error('graph before cut'); } });
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.10', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(output[0]!)).toEqual({ skipped: true, reason: 'before-cut', detail: 'before-cut (10-03(토) 08:00 KST)' });
      expect(graphCalls).toBe(0);
      expect(existsSync(join(dir, 'release/0.2.10/run.lock'))).toBe(false);
      expect(process.exitCode).toBe(0);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('--if-ready skips a blocked checklist with exit 0 and one JSON line; plain run remains exit 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-if-ready-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const stdout: string[] = [];
    const human: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, callback?: (error?: Error | null) => void) => { stdout.push(String(chunk)); callback?.(); return true; }) as typeof process.stdout.write);
    const output = spyOn(console, 'log').mockImplementation((line: string) => { human.push(line); });
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    let graphCalls = 0;
    const args = { ledgerRoot: dir, config: { gatePodPool: 'pool' },
      checklist: () => ({ ok: false, red: ['K13'], undecided: ['K14'], blocked: ['K15'], moved: [], knownIssues: [] }),
      graph: async () => { graphCalls++; throw new Error('blocked release invoked graph'); } };
    const cli = new Command(); registerReleaseCommands(cli, args);
    try {
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(stdout).toEqual([`${JSON.stringify({ skipped: true, reason: 'checklist-blocked', detail: 'K13, K14, K15' })}\n`]);
      expect(graphCalls).toBe(0);
      expect(process.exitCode).toBe(0);
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready'], { from: 'user' });
      expect(human).toEqual(['· 준비 안 됨 0.2.4 · checklist-blocked · K13, K14, K15']);
      expect(process.exitCode).toBe(0);
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(JSON.parse(stdout[1]!)).toMatchObject({ ok: false, error: expect.stringContaining('K13') });
      expect(graphCalls).toBe(0);
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); output.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('--if-ready honors publishedAt and holds a lock while the real graph runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-if-ready-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const target = join(dir, 'release', '0.2.4');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'release.json'), JSON.stringify({ version: '0.2.4', publishedAt: 'published now' }));
    const stdout: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, callback?: (error?: Error | null) => void) => { stdout.push(String(chunk)); callback?.(); return true; }) as typeof process.stdout.write);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    let graphCalls = 0;
    const cli = new Command(); registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
      checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
      graph: async () => { graphCalls++; expect(JSON.parse(readFileSync(join(target, 'run.lock'), 'utf8')).pid).toBe(process.pid); return { status: 'done' } as never; } });
    try {
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(stdout[0]!)).toEqual({ skipped: true, reason: 'already-published', detail: 'published now' });
      expect(graphCalls).toBe(0);
      rmSync(join(target, 'release.json'));
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(stdout[1]!)).toMatchObject({ ok: true, state: { status: 'done' } });
      expect(graphCalls).toBe(1);
      expect(existsSync(join(target, 'run.lock'))).toBe(false);
      expect(process.exitCode).toBe(0);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('--if-ready graph error keeps exit 1 and removes the lock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-if-ready-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const stdout: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, callback?: (error?: Error | null) => void) => { stdout.push(String(chunk)); callback?.(); return true; }) as typeof process.stdout.write);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    const lock = join(dir, 'release', '0.2.4', 'run.lock');
    const cli = new Command(); registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
      checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
      graph: async () => { expect(existsSync(lock)).toBe(true); throw new Error('graph failed'); } });
    try {
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--if-ready', '--json'], { from: 'user' });
      expect(stdout).toEqual([`${JSON.stringify({ ok: false, error: 'graph failed' })}\n`]);
      expect(existsSync(lock)).toBe(false);
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('run executes the runner, reports graph status, and keeps blocked releases fail-closed in JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-run-cli-'));
    mkdirSync(join(dir, 'release', '0.2.3'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.3', 'release.json'), JSON.stringify({ version: '0.2.3', publishedAt: 'now' }));
    const stdout: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    let checklistCalls = 0;
    let graphCalls = 0;
    const cli = new Command();
    registerReleaseCommands(cli, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
      checklist: (version) => { expect(version).toBe('0.2.4'); checklistCalls++; return { ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }; },
      graph: async (path, opts) => { expect(path).toEndWith('graphs/release/release-loop.yaml'); expect((opts.input as unknown as Record<string, unknown>).previousVersion).toBe('0.2.3'); graphCalls++; return { status: 'awaiting-approval', runId: 'run-1' } as never; } });
    try {
      await cli.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(JSON.parse(stdout[0]!)).toEqual({ ok: true, dryRun: false, input: { version: '0.2.4', previousVersion: '0.2.3', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true, branchCutBaseCommit: verifiedMainForCliTests }, state: { status: 'awaiting-approval', runId: 'run-1' } });
      expect([checklistCalls, graphCalls]).toEqual([1, 1]);
      expect(process.exitCode ?? 0).toBe(0);
      const blocked = new Command();
      registerReleaseCommands(blocked, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: false, red: ['K13'], undecided: [], blocked: [], moved: [], knownIssues: [] }),
        graph: async () => { graphCalls++; throw new Error('blocked release invoked graph'); } });
      await blocked.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(JSON.parse(stdout[1]!)).toMatchObject({ ok: false, error: expect.stringContaining('K13') });
      expect(graphCalls).toBe(1);
      expect(process.exitCode).toBe(1);
      process.exitCode = 0;
      const failed = new Command();
      registerReleaseCommands(failed, { ledgerRoot: dir, config: { gatePodPool: 'pool' },
        checklist: () => ({ ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [] }),
        graph: async () => ({ status: 'failed' }) as never });
      await failed.parseAsync(['release', 'run', '--version', '0.2.4', '--json'], { from: 'user' });
      expect(JSON.parse(stdout[2]!)).toMatchObject({ ok: false, state: { status: 'failed' } });
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('release CLI freshness test baseline', () => {
  scopeReleaseCliFreshnessTestBase();
  test('release run CLI honors test-only freshness pinning and explicit cut precedence', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-cli-freshness-entrypoint-'));
    const repo = join(root, 'repo');
    const state = join(root, 'state');
    mkdirSync(root, { recursive: true });
    const git = (args: string[], env: NodeJS.ProcessEnv = process.env) => {
      const result = spawnSync('git', ['-c', 'user.name=release-cli-test', '-c', 'user.email=release-cli-test@example.invalid', ...args], { cwd: repo, encoding: 'utf8', env });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    try {
      const clone = spawnSync('git', ['clone', '--shared', '--quiet', process.cwd(), repo], { encoding: 'utf8' });
      expect(clone.status, clone.stderr).toBe(0);
      const checkout = git(['rev-parse', 'HEAD']);
      const target = 'scripts/release-loop/gate-runtime.ts';
      const advancedFile = join(root, 'advanced-gate-runtime.ts');
      writeFileSync(advancedFile, 'export const gateRuntime = "synthetic origin main advance";\n');
      const blob = spawnSync('git', ['hash-object', '-w', advancedFile], { cwd: repo, encoding: 'utf8' });
      expect(blob.status, blob.stderr).toBe(0);
      const index = join(root, 'synthetic.index');
      const gitEnv = { ...process.env, GIT_INDEX_FILE: index };
      expect(git(['read-tree', 'HEAD'], gitEnv)).toBe('');
      expect(git(['update-index', '--cacheinfo', '100644', blob.stdout.trim(), target], gitEnv)).toBe('');
      const tree = git(['write-tree'], gitEnv);
      const advancedCut = git(['commit-tree', tree, '-p', checkout], { ...process.env, GIT_AUTHOR_NAME: 'release-cli-test', GIT_AUTHOR_EMAIL: 'release-cli-test@example.invalid', GIT_COMMITTER_NAME: 'release-cli-test', GIT_COMMITTER_EMAIL: 'release-cli-test@example.invalid' });
      git(['update-ref', 'refs/remotes/origin/main', advancedCut]);

      const run = (nodeEnv: string, args: string[] = [], testBase = checkout) => simCli(
        ['release', 'run', '--version', '0.2.4', '--json', ...args],
        { allowPaths: [['release', 'run']], cwd: repo, stateRoot: state,
          env: { NODE_ENV: nodeEnv, ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE: testBase, HOME: root } },
      );

      const production = await run('production');
      expect(production.exitCode).toBe(1);
      expect(JSON.parse(production.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: false, reason: 'stale-cli' });

      enableLandingFreeze({ reason: 'freshness-integration', by: 'MVP-C' }, state);
      const testDefault = await run('test');
      expect(testDefault.exitCode).toBe(1);
      expect(JSON.parse(testDefault.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: false, reason: 'frozen' });

      const explicitCut = await run('test', ['--cut-commit', advancedCut]);
      expect(explicitCut.exitCode).toBe(1);
      expect(JSON.parse(explicitCut.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: false, reason: 'stale-cli' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});

test('actual release resume --dry-run executable prints JSON without mutating run state or refs', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-resume-dry-child-'));
  const repo = join(root, 'repo'), remote = join(root, 'remote.git');
  mkdirSync(repo);
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  mkdirSync(join(repo, 'apps', 'pwa', 'node_modules'), { recursive: true });
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=cli-test', '-c', 'user.email=cli-test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  const run = (...args: string[]) => spawnSync('bun', [join(import.meta.dir, '../../bin/elanous.mjs'), `--test=${root}`, 'release', 'resume', ...args], {
    cwd: repo, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, ELANOUS_TRACK: 'OP', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  try {
    git(repo, 'init', '-q', '-b', 'release/0.2.19');
    writeFileSync(join(repo, 'cut.txt'), 'cut\n');
    const graphSnapshot = installPinnedReleaseFiles(repo);
    git(repo, 'add', 'cut.txt', 'graphs/release');
    git(repo, 'commit', '-q', '-m', 'release cut');
    const cut = git(repo, 'rev-parse', 'HEAD');
    git(root, 'init', '-q', '--bare', remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'release/0.2.19');
    const runId = 'dry-run-executable';
    const statePath = join(root, 'graph-runs', 'release-loop', `${runId}.json`);
    mkdirSync(join(root, 'graph-runs', 'release-loop'), { recursive: true });
    const state = { graphId: 'release-loop', runId, status: 'failed', input: { version: '0.2.19', branchCut: true },
      path: ['version-release', 'gate', 'tui', 'failed'],
      nodes: [{ nodeId: 'version-release', ok: true, executed: true, exit: 0,
        output: JSON.stringify({ outcome: 'ok', version: '0.2.19', commit: cut, branch: 'release/0.2.19' }) }],
      executed: 1, dryRun: false, statePath, graphSnapshot };
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
    const beforeState = readFileSync(statePath, 'utf8');
    const beforeRefs = git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin');
    const result = run('--run', runId, '--from', 'gate', '--no-partial', '--dry-run', '--command-root', repo, '--json');
    expect(result.status, JSON.stringify({ stdout: result.stdout, stderr: result.stderr })).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, gatePlan: { mode: 'full' }, nextAttempt: 1, preflight: 'passed' });
    expect(readFileSync(statePath, 'utf8')).toBe(beforeState);
    expect(existsSync(join(root, 'release', '0.2.19', 'resume-attempts', `${runId}.json`))).toBe(false);
    expect(git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin')).toBe(beforeRefs);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

describe('release — 버전·자산', () => {
  test('버전 모양: x.y.z 와 -rc/-alpha/-beta.N 만 · 접두 v 는 아니다', () => {
    expect(['0.1.0', '0.2.0-rc.1', '1.0.0-beta.2'].every(isReleaseVersion)).toBe(true);
    expect(['v0.1.0', '0.1', '0.1.0-dev', ''].some(isReleaseVersion)).toBe(false);
    expect(isPrerelease('0.2.0-rc.1')).toBe(true);
    expect(isPrerelease('0.2.0')).toBe(false);
  });

  test('체크섬 재대조가 바뀐 파일의 «이름»을 댄다', () => {
    const f = fixture();
    try {
      expect(verifyChecksums(f.dist)).toEqual([]);
      writeFileSync(join(f.dist, 'install.sh'), 'tampered');
      expect(verifyChecksums(f.dist)).toEqual(['install.sh']);
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });
});

function tagRunner(calls: string[], opts: { releaseFails?: boolean; tagPushFails?: boolean; local?: string; remote?: string } = {}): Runner {
  return (command, args) => {
    calls.push(`${command} ${args.join(' ')}`);
    const success = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (command === 'gh' && args[1] === 'view') return { status: 1, stdout: '', stderr: '' };
    if (command === 'gh' && args[1] === 'create' && opts.releaseFails) return { status: 1, stdout: '', stderr: 'release failed' };
    if (command === 'git' && args[0] === 'push' && args[2]?.startsWith('refs/tags/') && opts.tagPushFails) return { status: 1, stdout: '', stderr: 'tag push failed' };
    // 실제 git 처럼: 없는 ref 는 `--quiet` 이면 1, 아니면 128
    if (command === 'git' && args[0] === 'show-ref') return opts.local ? success(opts.local) : { status: args.includes('--quiet') ? 1 : 128, stdout: '', stderr: args.includes('--quiet') ? '' : `fatal: '${args[args.length - 1]}' - not a valid ref` };
    if (command === 'git' && args[0] === 'ls-remote') return success(opts.remote ? `${opts.remote}\trefs/tags/v0.1.1^{}\n` : '');
    if (command === 'git' && args[0] === 'rev-parse') return success(args[2]?.startsWith('refs/tags/') ? opts.local : 'a'.repeat(40));
    return success();
  };
}

describe('release publish — 되돌릴 수 없으니 기본은 «보기만»', () => {
  test('계획: 공개 커밋 푸시 → 태그 릴리스(자산 전부 · 공개 커밋을 target · prerelease 면 표시)', () => {
    const f = fixture();
    try {
      const steps = planPublish(f.manifest, f.notes);
      expect(steps.map((s) => s.command)).toEqual(['git', 'gh']);
      expect(steps[0]!.args).toEqual(['push', 'origin', 'HEAD:main']);
      expect(steps[1]!.args).toContain('--target');
      expect(steps[1]!.args[steps[1]!.args.indexOf('--target') + 1]).toBe('b'.repeat(40));
      expect(steps[1]!.args).not.toContain('--prerelease');
      const preSteps = planPublish({ ...f.manifest, version: '0.2.18-rc.0', tag: 'v0.2.18-rc.0', prerelease: true }, f.notes);
      const pre = preSteps[1]!.args;
      expect(pre).toContain('--prerelease');
      expect(pre).toContain('--latest=false');
      expect(pre).toContain('--verify-tag');
      // RELEASE-REHEARSAL-RC public push: release/<v> branch ⊕ tag, atomically — never public main.
      expect(preSteps[0]!.args).toEqual(['push', '--atomic', 'origin', `${'b'.repeat(40)}:refs/heads/release/0.2.18-rc.0`, `${'b'.repeat(40)}:refs/tags/v0.2.18-rc.0`]);
      expect(preSteps.flatMap((s) => s.args).some((a) => /(^|:)(refs\/heads\/)?main$/.test(a))).toBe(false);
      expect(steps[1]!.args).not.toContain('--verify-tag');
      expect(pre[pre.indexOf('--title') + 1]).toEndWith('(pre-release)');
      expect(steps[1]!.args).not.toContain('--latest=false');
      // ⛔ 설치기가 읽는 SHA256SUMS 를 반드시 올린다(release-build 의 files 에는 없다)
      expect(steps[1]!.args).toContain(join(f.dist, 'SHA256SUMS'));
      expect(steps[1]!.args.filter((a) => a.startsWith(f.dist))).toHaveLength(4);
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('--yes 없으면 아무것도 실행하지 않는다 · 이미 있는 태그는 거부 · 자산이 바뀌었으면 거부', async () => {
    const f = fixture();
    const calls: string[] = [];
    const noRelease: Runner = (c, a) => { calls.push(`${c} ${a[0]} ${a[1]}`); return { status: c === 'gh' && a[1] === 'view' ? 1 : 0, stdout: '', stderr: '' }; };
    try {
      const dry = await publishRelease({ dir: f.out, notesFile: f.notes, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, noRelease);
      expect(dry.published).toBe(false);
      expect(calls).toEqual(['gh release view']);
      const exists: Runner = () => ({ status: 0, stdout: '', stderr: '' });
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, exists)).rejects.toThrow('이미 있는 릴리스');
      writeFileSync(join(f.dist, 'elanous.tgz'), 'changed');
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, noRelease)).rejects.toThrow('elanous.tgz');
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('--yes 면 공개 성공 뒤 원본 주석 태그를 push 하고 인스턴스에 0600 판 기록을 남긴다', async () => {
    const f = fixture();
    const calls: string[] = [];
    const observations: Array<{ category: string; event: string; data: unknown }> = [];
    const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { observations.push({ category, event, data }); });
    // The machine release ledger is real state (the next gate reads it) — a test must never write there.
    const realRecord = join(releaseLedgerRoot(), 'release', '0.1.1', 'release.json');
    const realBefore = existsSync(realRecord) ? statSync(realRecord).mtimeMs : null;
    try {
      const r = await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls));
      expect(r.published).toBe(true);
      expect(existsSync(realRecord) ? statSync(realRecord).mtimeMs : null).toBe(realBefore);
      const published = calls.findIndex((c) => c.startsWith('gh release create'));
      const tagged = calls.findIndex((c) => c.startsWith('git tag -a v0.1.1 '));
      expect(published).toBeGreaterThan(calls.findIndex((c) => c === 'git push origin HEAD:main'));
      expect(tagged).toBeGreaterThan(published);
      expect(calls[tagged]).toBe(`git tag -a v0.1.1 ${'a'.repeat(40)} -m elanous v0.1.1`);
      expect(calls).toContain('git push origin refs/tags/v0.1.1:refs/tags/v0.1.1');
      const path = join(f.out, 'release', '0.1.1', 'release.json');
      expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ ...f.manifest, publishedAt: expect.any(String) });
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(observations).toContainEqual({ category: 'release.publish', event: 'tagged', data: { version: '0.1.1', commit: 'a'.repeat(40) } });
    } finally { observation.mockRestore(); rmSync(f.out, { recursive: true, force: true }); }
  });

  test('RELEASE-REHEARSAL-RC: an rc publication pushes release/<v> ⊕ its tag and never public main; the GitHub release uses that tag', async () => {
    const f = fixture();
    const rc = { ...f.manifest, version: '0.2.18-rc.0', tag: 'v0.2.18-rc.0', prerelease: true };
    writeFileSync(join(f.out, 'release.json'), JSON.stringify(rc));
    const calls: string[] = [];
    try {
      // Without --yes: the plan shows the branch ⊕ tag target and runs nothing but the read-only release lookup.
      const lines: string[] = [];
      const plan = await publishRelease({ dir: f.out, notesFile: f.notes, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: (l) => { lines.push(l); } }, tagRunner(calls));
      expect(plan.published).toBe(false);
      expect(calls).toEqual(['gh release view v0.2.18-rc.0 --repo ElanvitalAI/elanous']);
      expect(lines.join('\n')).toContain(`git push --atomic origin ${'b'.repeat(40)}:refs/heads/release/0.2.18-rc.0 ${'b'.repeat(40)}:refs/tags/v0.2.18-rc.0`);
      expect(lines.join('\n')).toContain('--verify-tag');
      expect(lines.join('\n')).not.toContain('HEAD:main');
      calls.length = 0;
      const r = await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls));
      expect(r.published).toBe(true);
      const pushes = calls.filter((c) => c.startsWith('git push'));
      expect(pushes[0]).toBe(`git push --atomic origin ${'b'.repeat(40)}:refs/heads/release/0.2.18-rc.0 ${'b'.repeat(40)}:refs/tags/v0.2.18-rc.0`);
      expect(pushes.some((c) => /\bHEAD:main\b|:refs\/heads\/main\b/.test(c))).toBe(false);
      const create = calls.find((c) => c.startsWith('gh release create v0.2.18-rc.0 '))!;
      expect(calls.indexOf(create)).toBeGreaterThan(calls.indexOf(pushes[0]!));
      expect(create).toContain('--prerelease --latest=false --verify-tag');
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('공개 릴리스 실패면 내부 태그와 판 기록은 없다', async () => {
    const f = fixture();
    const calls: string[] = [];
    try {
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls, { releaseFails: true }))).rejects.toThrow('release failed');
      expect(calls.filter((c) => c.startsWith('git tag ') || c.startsWith('git push origin refs/tags/'))).toHaveLength(0);
      expect(() => readFileSync(join(f.out, 'release', '0.1.1', 'release.json'))).toThrow();
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('내부 태그 push 실패면 판 기록을 남기지 않는다', async () => {
    const f = fixture();
    const calls: string[] = [];
    try {
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls, { tagPushFails: true }))).rejects.toThrow('tag push failed');
      expect(calls.some((c) => c.startsWith('git tag -a v0.1.1 '))).toBe(true);
      expect(() => readFileSync(join(f.out, 'release', '0.1.1', 'release.json'))).toThrow();
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('로컬 또는 origin 태그가 다른 원본이면 공개·태그 변경 전에 거부한다', async () => {
    const f = fixture();
    try {
      for (const conflict of [{ local: 'b'.repeat(40) }, { remote: 'b'.repeat(40) }]) {
        const calls: string[] = [];
        await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls, conflict))).rejects.toThrow('태그 충돌');
        expect(calls.filter((c) => c.startsWith('git tag ') || c.startsWith('git push ') || c.startsWith('gh release create'))).toHaveLength(0);
      }
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('같은 원본이면 태그 생성·push 는 각각 멱등이다', async () => {
    const f = fixture();
    try {
      const calls: string[] = [];
      await tagRelease({ version: '0.1.1', source: 'a'.repeat(40), repoRoot: f.out, yes: true, log: () => {} }, tagRunner(calls, { local: 'a'.repeat(40), remote: 'a'.repeat(40) }));
      expect(calls.filter((c) => c.startsWith('git tag ') || c.startsWith('git push '))).toHaveLength(0);
      const missingRemote: string[] = [];
      await tagRelease({ version: '0.1.1', source: 'a'.repeat(40), repoRoot: f.out, yes: true, log: () => {} }, tagRunner(missingRemote, { local: 'a'.repeat(40) }));
      expect(missingRemote.filter((c) => c.startsWith('git tag '))).toHaveLength(0);
      expect(missingRemote).toContain('git push origin refs/tags/v0.1.1:refs/tags/v0.1.1');
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('release tag CLI: --yes 없는 소급 판은 한 줄 계획 · exit 0 · 태그 미생성', async () => {
    const cli = new Command();
    registerReleaseCommands(cli);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    try {
      await cli.parseAsync(['release', 'tag', '--version', '0.2.2', '--source', '0a3902fb104f8d0501811a5402d1455b7d0e1a77'], { from: 'user' });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('v0.2.2 → 0a3902fb104f8d0501811a5402d1455b7d0e1a77');
      expect(process.exitCode ?? 0).toBe(0);
    } finally { output.mockRestore(); }
  });

  test('release tag --yes 없으면 계획만 · 버전/커밋 유효성 검사', async () => {
    const calls: string[] = [];
    const lines: string[] = [];
    expect(await tagRelease({ version: '0.2.2', source: '0a3902fb104f8d0501811a5402d1455b7d0e1a77', log: (line) => lines.push(line) }, tagRunner(calls))).toEqual({ tagged: false });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('v0.2.2 → 0a3902fb104f8d0501811a5402d1455b7d0e1a77');
    expect(calls).toHaveLength(0);
    await expect(tagRelease({ version: 'v0.2.2', source: 'a'.repeat(40) }, tagRunner(calls))).rejects.toThrow('버전 모양');
    await expect(tagRelease({ version: '0.2.2', source: 'HEAD' }, tagRunner(calls))).rejects.toThrow('커밋 SHA');
  });
});

// 상태 왕복 가짜 — memory add 로 받은 nonce 를 search 가 돌려주고, logs 는 «지금» 쓰인 행을 낸다.
let lastNonce = '';
function stateOk(a: readonly string[]): { status: number; stdout: string; stderr: string } {
  if (String(a[0]).endsWith('/nexus-first-run.ts')) return { status: 0, stdout: JSON.stringify({ ok: true,
    versionLine: `0.1.1 ${'a'.repeat(40)}`, health: 200, healthOk: true, app: 200,
    testUniverse: true, pid: 12345, ownPidStopped: true, forcedKill: false, exitCode: 0 }), stderr: '' };
  if (a[0] === 'nexus' && a[1] === '--status') return { status: 0, stdout: '  status    not running\n', stderr: '' };
  if (a[0] === 'memory' && a[1] === 'add') { lastNonce = String(a[3]).replace('release-verify-', ''); return { status: 0, stdout: 'saved', stderr: '' }; }
  if (a[0] === 'memory' && a[1] === 'search') return { status: 0, stdout: `match release-verify-${lastNonce}`, stderr: '' };
  if (a[0] === 'logs') return { status: 0, stdout: `{"_meta":{}}\n{"id":2,"ts_ms":${Date.now()}}\n`, stderr: '' };
  return { status: 0, stdout: '', stderr: '' };
}

// 노트 페이지 확인 curl(-w %{http_code}) 가짜 — 기본 200.
const notesCurl = (a: readonly string[], code = '200') => (a.includes('-w') ? { status: 0, stdout: code, stderr: '' } : null);

describe('release verify — 공개 주소로 끝까지', () => {
  test('verify fails a successful installer when Nexus first-run health/app or PID receipt fails', async () => {
    const lines: string[] = [];
    const run: Runner = (c, a) => {
      if (String(a[0]).endsWith('/nexus-first-run.ts')) return { status: 0, stdout: JSON.stringify({
        ok: false, health: 200, healthOk: true, app: 404, testUniverse: true, pid: 12345,
        ownPidStopped: true, forcedKill: false, exitCode: 0 }), stderr: '' };
      if (c === 'curl') return notesCurl(a) ?? { status: 0, stdout: 'installer', stderr: '' };
      if (a[0] === '--version') return { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}`, stderr: '' };
      return stateOk(a);
    };
    const result = await verifyRelease({ version: '0.1.1', log: line => lines.push(line) }, run);
    expect(result.ok).toBe(false);
    expect(result.nexusFirstRun?.app).toBe(404);
    expect(lines.some(line => line.includes('A158 nexus health=200') && line.includes('FAIL'))).toBe(true);
  });

  test('prepare cannot skip mandatory first startup verification', async () => {
    await expect(prepareRelease({ version: '0.3.25', skipE2e: true })).rejects.toThrow('A158');
  });
  test('verify stops its daemon and releases the default loopback port before cleanup', async () => {
    const daemon = createServer();
    await new Promise<void>((resolve, reject) => {
      daemon.once('error', reject);
      daemon.listen(0, '127.0.0.1', () => resolve());
    });
    const address = daemon.address();
    if (!address || typeof address === 'string') throw new Error('test daemon did not bind a TCP port');
    const port = address.port;
    let stopCalled = false;
    let daemonClosed: Promise<void> | undefined;
    const runner: Runner = (command, args) => {
      if (command.endsWith('/bin/elanous') && args[0] === 'nexus' && args[1] === '--stop') {
        stopCalled = true;
        daemonClosed = new Promise<void>((resolve, reject) => daemon.close((error) => error ? reject(error) : resolve()));
        return { status: 0, stdout: 'stopping\n', stderr: '' };
      }
      if (command.endsWith('/bin/elanous') && args[0] === 'nexus' && args[1] === '--status')
        return { status: 0, stdout: '  status    not running\n', stderr: '' };
      if (command === 'curl') return notesCurl(args) ?? { status: 0, stdout: 'installer', stderr: '' };
      if (args[0] === '--version') return { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' };
      return stateOk(args);
    };
    try {
      const verified = await verifyRelease({ version: '0.1.1', log: () => {} }, runner);
      expect(verified.daemonStopped).toBe(true);
      expect(stopCalled).toBe(true);
      await daemonClosed;
      const portProbe = createServer();
      await new Promise<void>((resolve, reject) => {
        portProbe.once('error', reject);
        portProbe.listen(port, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
    } finally {
      if (daemon.listening) await new Promise<void>((resolve) => daemon.close(() => resolve()));
    }
  });

  test('prepare와 verify의 로컬 설치기는 명시적 동의 --yes를 전달한다', async () => {
    const calls: Array<{ command: string; args: readonly string[]; input?: string }> = [];
    const runner: Runner = (command, args, _cwd, options) => {
      calls.push({ command, args, input: options?.input });
      return { status: 0, stdout: '', stderr: '' };
    };
    runReleaseInstaller('local installer', '/tmp/prepare-home', {}, runner);
    expect(calls[0]).toEqual({ command: 'bash', args: ['-s', '--', '--yes', '--no-modify-path', '--no-setup'], input: 'local installer' });

    const verifyCalls: Array<{ command: string; args: readonly string[] }> = [];
    const verifyRunner: Runner = (command, args) => {
      verifyCalls.push({ command, args });
      if (command === 'curl') return notesCurl(args) ?? { status: 0, stdout: 'installer', stderr: '' };
      return args[0] === '--version' ? { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}`, stderr: '' } : stateOk(args);
    };
    await verifyRelease({ version: '0.1.1', log: () => {} }, verifyRunner);
    expect(verifyCalls.find((call) => call.command === 'bash')).toEqual({ command: 'bash', args: ['-s', '--', '--yes', '--no-modify-path', '--no-setup'] });
  });

  test('prepare preserves all public export leak diagnostics', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-prepare-leaks-'));
    const repoRoot = join(root, 'repo');
    mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
    const markers = Array.from({ length: 80 }, (_, i) => `marker src/example-${i}.ts:${i + 1}`).join('\n');
    let exportArgs: readonly string[] = [];
    const runner: Runner = (command, args) => {
      if (command === 'git') {
        if (args[0] === 'clone') return { status: 1, stdout: '', stderr: 'remote: Repository not found.' };
        if (args[0] === 'worktree' && args[1] === 'add') {
          mkdirSync(join(root, 'out', 'source'), { recursive: true });
          writeFileSync(join(root, 'out', 'source', 'package.json'), JSON.stringify({ version: '0.1.1' }));
        }
        return { status: 0, stdout: 'fixture\n', stderr: '' };
      }
      if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
        exportArgs = args;
        return { status: 1, stdout: '', stderr: markers };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    try {
      await expect(prepareRelease({ version: '0.1.1', source: 'HEAD', out: join(root, 'out'), repoRoot, log: () => {} }, runner)).rejects.toThrow(markers);
      expect(exportArgs).toContain('--all');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('RELEASE-PUBLIC-CLONE-STOP: a DNS failure on the public clone stops prepare — never a new public history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-prepare-clone-dns-'));
    const repoRoot = join(root, 'repo');
    mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
    const calls: string[] = [];
    const runner: Runner = (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (command === 'git') {
        if (args[0] === 'clone') return { status: 128, stdout: '', stderr: "fatal: unable to access 'https://github.com/ElanvitalAI/elanous.git/': Could not resolve host: github.com" };
        if (args[0] === 'worktree' && args[1] === 'add') {
          mkdirSync(join(root, 'out', 'source'), { recursive: true });
          writeFileSync(join(root, 'out', 'source', 'package.json'), JSON.stringify({ version: '0.1.1' }));
        }
        return { status: 0, stdout: 'fixture\n', stderr: '' };
      }
      if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
        mkdirSync(String(args[args.indexOf('--out') + 1]), { recursive: true });
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    try {
      await expect(prepareRelease({ version: '0.1.1', source: 'HEAD', out: join(root, 'out'), repoRoot, log: () => {} }, runner))
        .rejects.toThrow('새 이력으로 시작하지 않는다');
      expect(calls.some((c) => c.startsWith('git init'))).toBe(false);
      expect(PUBLIC_REPO_ABSENT.test('remote: Repository not found.')).toBe(true);
      expect(PUBLIC_REPO_ABSENT.test('Could not resolve host: github.com')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each(['installer', 'Nexus'])('prepare %s failure preserves diagnostics in the node log and error', async (failure) => {
    const root = mkdtempSync(join(tmpdir(), 'release-prepare-installer-failure-'));
    const repoRoot = join(root, 'repo');
    const out = join(root, 'out');
    mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
    const git = (...args: string[]) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    expect(git('init', '-q').status).toBe(0);
    expect(git('config', 'user.name', 'Fixture').status).toBe(0);
    expect(git('config', 'user.email', 'fixture@example.invalid').status).toBe(0);
    expect(git('add', 'package.json').status).toBe(0);
    expect(git('commit', '-qm', 'fixture').status).toBe(0);
    const stderrTail = 'installer-failure-'.repeat(70).slice(-1_000);
    const log: string[] = [];
    const runner: Runner = (command, args, cwd) => {
      if (command === 'git') {
        if (args[0] === 'clone') return { status: 1, stdout: '', stderr: 'remote: Repository not found.' };
        const result = spawnSync(command, [...args], { cwd, encoding: 'utf8' });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr };
      }
      if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
        const exportDir = String(args[args.indexOf('--out') + 1]);
        mkdirSync(join(exportDir, 'scripts'), { recursive: true });
        mkdirSync(join(exportDir, 'apps', 'pwa'), { recursive: true });
        writeFileSync(join(exportDir, 'scripts', 'uninstall.sh'), '#!/bin/bash\n');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === 'bun' && args[0] === 'bin/elanous.mjs') {
        mkdirSync(join(cwd, 'apps', 'pwa', 'out'), { recursive: true });
        writeFileSync(join(cwd, 'apps', 'pwa', 'out', 'index.html'), '<html></html>');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === 'bun' && String(args[0]).endsWith('scripts/release-build.ts')) {
        const distDir = String(args[args.indexOf('--out') + 1]);
        mkdirSync(distDir, { recursive: true });
        const files = ['elanous.tgz', 'install.sh', 'install.ps1'].map((name) => {
          const body = `fixture ${name}`;
          writeFileSync(join(distDir, name), body);
          return { name, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length };
        });
        writeFileSync(join(distDir, 'SHA256SUMS'), files.map((file) => `${file.sha256}  ${file.name}`).join('\n') + '\n');
        return { status: 0, stdout: JSON.stringify({ files }), stderr: '' };
      }
      if (command === 'bash' && args[0] === '-s') return { status: failure === 'installer' ? 1 : 0, stdout: '', stderr: `prefix${stderrTail}` };
      if (command === 'bash') return { status: 0, stdout: '', stderr: '' };
      if (failure === 'Nexus' && args[0] === '--version') {
        const commit = runner('git', ['rev-parse', 'HEAD'], join(out, 'public')).stdout.trim();
        return { status: 0, stdout: `0.1.1 ${commit}`, stderr: '' };
      }
      if (String(args[0]).endsWith('nexus-first-run.ts')) return { status: 1, stdout: '{"ok":false,"error":"health timeout"}', stderr: '' };
      if (args[0] === '--version') return { status: 1, stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    try {
      await expect(prepareRelease({ version: '0.1.1', source: 'HEAD', out, repoRoot, log: (line) => log.push(line) }, runner))
        .rejects.toThrow(failure === 'Nexus' ? '로컬 끝까지 실패 — A158 Nexus: health timeout' : `설치 stderr tail «${stderrTail}»`);
      expect(log.some((line) => line.includes(`설치 stderr tail «${stderrTail}»`))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('고정 버전이면 download/v<버전> 설치기를 받고, --version 이 그 버전으로 시작해야 ok', async () => {
    const urls: string[] = [];
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const run: Runner = (c, a) => {
      calls.push({ command: c, args: a });
      if (c === 'curl') { const n = notesCurl(a); if (n) return n; urls.push(String(a[1])); return { status: 0, stdout: 'echo installer', stderr: '' }; }
      if (a[0] === '--version') return { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' };
      return stateOk(a);
    };
    const r = await verifyRelease({ version: '0.1.1', log: () => {} }, run);
    expect(urls).toEqual(['https://github.com/ElanvitalAI/elanous/releases/download/v0.1.1/install.sh']);
    expect(r.ok).toBe(true);
    expect(r.daemonStopped).toBe(true);
    expect(r.steps?.daemonStop).toBe(0);
    expect(calls.find((call) => call.command === 'bash' && call.args[0] === '-s')?.args).toContain('--no-setup');
    expect(calls.some((call) => call.args[0] === 'nexus' && call.args[1] === '--stop')).toBe(true);
    expect(calls.some((call) => call.args[0] === 'nexus' && call.args[1] === '--status')).toBe(true);
    const wrong: Runner = (c, a) => (c === 'curl' && notesCurl(a) ? notesCurl(a)! : a[0] === '--version' ? { status: 0, stdout: `0.1.0 261121_0855 ${'a'.repeat(40)}`, stderr: '' } : stateOk(a));
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, wrong)).ok).toBe(false);
  });

  test('검증 환경은 물려받은 ELANOUS_*·XDG_* 를 걷는다 — 상태 왕복이 운영 저장소에 쓰지 않게', async () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const saved = { s: process.env.ELANOUS_STATE_DIR, x: process.env.XDG_DATA_HOME };
    process.env.ELANOUS_STATE_DIR = '/real/state'; process.env.XDG_DATA_HOME = '/real/xdg';
    try {
      const run: Runner = (c, a, cwd, o) => { if (o?.env) seen.push(o.env); return c === 'curl' ? (notesCurl(a) ?? { status: 0, stdout: 'x', stderr: '' }) : a[0] === '--version' ? { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}`, stderr: '' } : stateOk(a); };
      await verifyRelease({ version: '0.1.1', log: () => {} }, run);
    } finally {
      if (saved.s === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.s;
      if (saved.x === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = saved.x;
    }
    expect(seen.length).toBeGreaterThan(3);
    for (const env of seen) { expect(env.ELANOUS_STATE_DIR).toBeUndefined(); expect(env.XDG_DATA_HOME).toBeUndefined(); expect(env.HOME).toContain('elanous-release-verify-'); }
  });

  test('--version 이 맞아도 상태 왕복(기억 · 로그)이 안 되면 ok 가 아니다', async () => {
    const base: Runner = (c, a) => (c === 'curl' ? (notesCurl(a) ?? { status: 0, stdout: 'echo installer', stderr: '' }) : a[0] === '--version' ? { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a));
    const noMemory: Runner = (c, a, cwd, o) => (a[0] === 'memory' && a[1] === 'search' ? { status: 0, stdout: 'no matches', stderr: '' } : base(c, a, cwd, o));
    const oldLogs: Runner = (c, a, cwd, o) => (a[0] === 'logs' ? { status: 0, stdout: '{"id":1,"ts_ms":1}\n', stderr: '' } : base(c, a, cwd, o));
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, base)).ok).toBe(true);
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, noMemory)).ok).toBe(false);
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, oldLogs)).ok).toBe(false);
    // 빈 HOME — 데몬이 한 번도 안 떠 로그 스토어가 없다(📏 09-25 이 맥 실측). 실패도 통과도 아니고 «안 쟀다»고 말한다.
    const lines: string[] = [];
    const noStore: Runner = (c, a, cwd, o) => (a[0] === 'logs' ? { status: 1, stdout: '', stderr: 'elanous logs: 열 수 있는 로그 스토어 없음 — scope={"registeredStores":0,"unopenedStores":0}' } : base(c, a, cwd, o));
    expect((await verifyRelease({ version: '0.1.1', log: (l) => lines.push(l) }, noStore)).ok).toBe(true);
    expect(lines.join('\n')).toContain('로그 왕복 안 잼');
  });
});

import { planYank, yankRelease, type ReleaseInfo } from './release-cli.js';
describe('release yank — 내리기(지우지 않음 · 되돌릴 수 있음)', () => {
  const rel: ReleaseInfo[] = [
    { tagName: 'v0.1.1', isPrerelease: false, isDraft: false, isLatest: true, publishedAt: '2026-09-25T21:05:00Z' },
    { tagName: 'v0.1.0', isPrerelease: false, isDraft: false, isLatest: false, publishedAt: '2026-09-25T11:30:00Z' },
    { tagName: 'v0.2.0-rc.1', isPrerelease: true, isDraft: false, isLatest: false, publishedAt: '2026-09-26T00:00:00Z' },
  ];
  test('내리기 = 대상 강등 ⊕ 직전 «정식» 판(미리보기 제외)을 Latest 로', () => {
    const steps = planYank(rel, 'v0.1.1', 'o/r');
    expect(steps.map((s) => s.args.slice(0, 3).join(' '))).toEqual(['release edit v0.1.1', 'release edit v0.1.0']);
    expect(steps[0]!.args).toContain('--prerelease');
    expect(steps[0]!.args).toContain('--latest=false');
    expect(steps[1]!.args).toContain('--latest');
  });
  test('정식 판이 하나뿐이면 내리지 않는다(Latest 가 비면 한 줄 설치가 전부 실패) · 없는 판·이미 강등된 판은 이름을 댄다', () => {
    expect(() => planYank([rel[0]!], 'v0.1.1', 'o/r')).toThrow('정식 판이 없다');
    expect(() => planYank(rel, 'v9.9.9', 'o/r')).toThrow('없는 릴리스');
    expect(() => planYank(rel, 'v0.2.0-rc.1', 'o/r')).toThrow('이미 pre-release');
  });
  test('--undo = 정식 판 ⊕ Latest ⊕ 제목 원래대로', () => {
    const [s] = planYank(rel, 'v0.1.1', 'o/r', true);
    expect(s!.args).toEqual(['release', 'edit', 'v0.1.1', '--repo', 'o/r', '--prerelease=false', '--latest', '--title', 'elanous v0.1.1']);
  });
  test('--yes 없으면 바꾸지 않는다 · --yes 면 실행 뒤 latest 설치기가 가리키는 판을 잰다', async () => {
    const calls: string[] = [];
    const run: Runner = (c, a) => {
      calls.push(`${c} ${a.slice(0, 3).join(' ')}`);
      if (c === 'gh' && a[1] === 'list') return { status: 0, stdout: JSON.stringify(rel), stderr: '' };
      if (c === 'curl') return { status: 0, stdout: 'HTTP/2 302\nlocation: https://github.com/o/r/releases/download/v0.1.0/install.sh\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    expect((await yankRelease({ version: '0.1.1', publicRepo: 'o/r', log: () => {} }, run)).applied).toBe(false);
    expect(calls.filter((c) => c.startsWith('gh release edit'))).toHaveLength(0);
    const r = await yankRelease({ version: '0.1.1', publicRepo: 'o/r', yes: true, log: () => {}, sleep: async () => {} }, run);
    expect(r).toMatchObject({ applied: true, latestNow: 'v0.1.0', propagated: true, waitedMs: 0 });
    expect(calls.filter((c) => c.startsWith('gh release edit'))).toHaveLength(2);
  });
});

describe('release yank — 설치기 리다이렉트 반영을 기다린다(📏 CDN 약 100~120초)', () => {
  const rel: ReleaseInfo[] = [
    { tagName: 'v0.1.1', isPrerelease: false, isDraft: false, isLatest: true, publishedAt: '2026-09-25T21:05:00Z' },
    { tagName: 'v0.1.0', isPrerelease: false, isDraft: false, isLatest: false, publishedAt: '2026-09-25T11:30:00Z' },
  ];
  const runWith = (redirects: string[]): Runner => (c, a) => {
    if (c === 'gh' && a[1] === 'list') return { status: 0, stdout: JSON.stringify(rel), stderr: '' };
    if (c === 'curl') return { status: 0, stdout: `location: https://github.com/o/r/releases/download/${redirects.shift() ?? 'v0.1.1'}/install.sh`, stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  test('옛 판을 주는 동안 기다렸다가, 바뀌면 걸린 시간과 함께 반영됐다고 말한다', async () => {
    const r = await yankRelease({ version: '0.1.1', publicRepo: 'o/r', yes: true, log: () => {}, sleep: async () => {}, pollMs: 10_000 }, runWith(['v0.1.1', 'v0.1.1', 'v0.1.0']));
    expect(r).toMatchObject({ propagated: true, latestNow: 'v0.1.0', waitedMs: 20_000 });
  });
  test('끝내 안 바뀌면 ✅ 가 아니다 — propagated false · rc 2', async () => {
    const lines: string[] = [];
    const before = process.exitCode;
    const r = await yankRelease({ version: '0.1.1', publicRepo: 'o/r', yes: true, log: (l) => lines.push(l), sleep: async () => {}, pollMs: 10_000, timeoutMs: 30_000 }, runWith([]));
    expect(r.propagated).toBe(false);
    expect(lines.join('\n')).toContain('아직 v0.1.1 을 준다');
    expect(process.exitCode).toBe(2);
    process.exitCode = before ?? 0;
  });
});

describe('release --json — stdout 은 결과 한 줄(T-R 그래프 간선용)', () => {
  test('yank --json 보기만: stdout 이 JSON 한 줄 · ok true · applied false', () => {
    const r = Bun.spawnSync(['bun', 'bin/elanous.mjs', '--test', 'release', 'yank', '--version', '9.9.9', '--json', '--public-repo', 'nobody-xyz/none'], { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' });
    const lines = r.stdout.toString().trim().split('\n');
    expect(lines).toHaveLength(1);
    const d = JSON.parse(lines[0]!);
    expect(d.ok).toBe(false);   // 없는 저장소 → 오류도 JSON 한 줄
    expect(typeof d.error).toBe('string');
    expect(r.exitCode).toBe(1);
  }, 60_000);
});

describe('release verify — 노트 페이지가 문서 사이트에 있나(🅕 09-27 · 0.2.2 노트 누락)', () => {
  test('정식 판은 docs 노트 페이지가 200 이어야 ok · 없으면 경로를 말한다 · 선행 판은 안 잰다', async () => {
    const pages: string[] = [];
    const mk = (code: string): Runner => (c, a) => {
      if (c === 'curl' && a.includes('-w')) { pages.push(String(a[a.length - 1])); return { status: 0, stdout: code, stderr: '' }; }
      if (c === 'curl') return { status: 0, stdout: 'echo installer', stderr: '' };
      return a[0] === '--version' ? { status: 0, stdout: `0.2.2 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a);
    };
    const ok = await verifyRelease({ version: '0.2.2', log: () => {} }, mk('200'));
    expect(ok.ok).toBe(true);
    expect(ok.notesPage).toBe('ok');
    expect(pages).toEqual(['https://docs.elanous.ai/releases/0-2-2/']);
    const lines: string[] = [];
    const missing = await verifyRelease({ version: '0.2.2', log: (l) => lines.push(l) }, mk('404'));
    expect(missing.ok).toBe(false);
    expect(missing.notesPage).toBe('missing');
    expect(lines.join('\n')).toContain('release/public/docs/releases/0.2.2.md');
    expect(releaseNotesPageUrl('0.3.0-rc.1')).toBeNull();
  });

  test('RELEASE-TAIL-VERIFY-NOTES: isolated self-update carries rail actor (no rc=2 refusal) and notes page honors docs-result.json (local & remote)', async () => {
    const saved = { a: process.env.ELANOUS_ACTOR, t: process.env.ELANOUS_TRACK, s: process.env.ELANOUS_SEAT };
    delete process.env.ELANOUS_ACTOR;
    delete process.env.ELANOUS_TRACK;
    delete process.env.ELANOUS_SEAT;
    const tmp = mkdtempSync(join(tmpdir(), 'verify-tail-notes-'));
    try {
      let selfUpdateEnv: NodeJS.ProcessEnv | undefined;
      let otherEnv: NodeJS.ProcessEnv | undefined;
      const runWithCode = (code: string): Runner => (c, a, _cwd, o) => {
        if (a[0] === 'self-update') selfUpdateEnv = o?.env;
        else if (a[0] === '--version') otherEnv = o?.env;
        if (c === 'curl' && a.includes('-w')) return { status: 0, stdout: code, stderr: '' };
        if (c === 'curl') return { status: 0, stdout: 'echo installer', stderr: '' };
        return a[0] === '--version' ? { status: 0, stdout: `0.4.4 261204_0600 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a);
      };

      // 1. Post-publish on gcp1 (pagesHost=local): docs rc=0, notes not yet landed on origin/main, live 404 → deferred (ok=true)
      const docsReceiptPath = join(tmp, 'docs-result.json');
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: false, pagesRegistered: false,
      }));
      const deferredLines: string[] = [];
      const deferred = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: (l) => deferredLines.push(l) }, runWithCode('404'));
      expect(deferred.ok).toBe(true);
      expect(deferred.notesPage).toBe('deferred');
      expect(deferredLines.join('\n')).toContain('보류(docs rc=0 (local)');
      expect(deferredLines.join('\n')).toContain('release/public/docs/releases/0.4.4.md');

      // Verify rail actor isolation: only self-update gets ELANOUS_ACTOR, never base first-run calls, and liveRailDoor accepts it non-interactively
      expect(selfUpdateEnv?.ELANOUS_ACTOR).toBe(DEFAULT_VERIFY_RAIL_ACTOR);
      expect(selfUpdateEnv?.ELANOUS_WHY).toBe('release verify 0.4.4');
      expect(selfUpdateEnv?.ELANOUS_STATE_DIR).toBeUndefined();
      expect(otherEnv?.ELANOUS_ACTOR).toBeUndefined();

      const railStateRoot = join(tmp, 'rail-state');
      const incidents: string[] = [];
      const bareRefused = await liveRailDoor(
        { kind: 'self-update', door: 'self-update' },
        async () => ({ value: 'ran', rc: 0 }),
        { stateRoot: railStateRoot, host: 'gcp1', terminal: { tty: false, user: null }, env: otherEnv ?? {}, incident: (i) => incidents.push(i.key) },
      );
      expect(bareRefused.refused).toBe(true);
      expect(incidents.length).toBe(1);

      const accepted = await liveRailDoor(
        { kind: 'self-update', door: 'self-update' },
        async () => ({ value: 'ran', rc: 0 }),
        { stateRoot: railStateRoot, host: 'gcp1', terminal: { tty: false, user: null }, env: selfUpdateEnv ?? {}, incident: (i) => incidents.push(i.key) },
      );
      expect(accepted.refused).toBe(false);
      expect(incidents.length).toBe(1);

      // Caller rail actor (e.g. ELANOUS_TRACK=REL) propagates cleanly into verifySelfUpdateEnv
      const inherited = verifySelfUpdateEnv({ HOME: '/tmp/h' }, '0.4.4', { ELANOUS_TRACK: 'REL' });
      expect(inherited.ELANOUS_ACTOR).toBe('REL');

      // 2. Live 200 always wins as 'ok' regardless of docs receipt
      const liveOk = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('200'));
      expect(liveOk.ok).toBe(true);
      expect(liveOk.notesPage).toBe('ok');

      // 3. Fail-closed: docs rc!=0 + 404 → missing (ok=false)
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.4', pagesHost: 'local', rc: 1, notesSourcePresent: false, pagesRegistered: false,
      }));
      const docsFailed = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(docsFailed.ok).toBe(false);
      expect(docsFailed.notesPage).toBe('missing');

      // 4. Fail-closed: source + pages.json WERE on main, docs rc=0, yet live 404 → broken deploy (ok=false)
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: true, pagesRegistered: true,
      }));
      const brokenDeploy = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(brokenDeploy.ok).toBe(false);
      expect(brokenDeploy.notesPage).toBe('missing');

      // 5. Fail-closed: version mismatch or corrupt receipt + 404 → missing (ok=false)
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.3', pagesHost: 'minim5', rc: 0, notesSourcePresent: false, pagesRegistered: false,
      }));
      const staleReceipt = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(staleReceipt.ok).toBe(false);
      expect(staleReceipt.notesPage).toBe('missing');

      writeFileSync(docsReceiptPath, '{bad json');
      expect(readVerifyDocsResult(docsReceiptPath)).toBeNull();
      const corruptReceipt = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(corruptReceipt.ok).toBe(false);
      expect(corruptReceipt.notesPage).toBe('missing');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      if (saved.a === undefined) delete process.env.ELANOUS_ACTOR; else process.env.ELANOUS_ACTOR = saved.a;
      if (saved.t === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = saved.t;
      if (saved.s === undefined) delete process.env.ELANOUS_SEAT; else process.env.ELANOUS_SEAT = saved.s;
    }
  });

  test('publish persists identical 0600 release metadata in the machine ledger and worktree universe', async () => {
    const f = fixture();
    const ledgerRoot = join(f.out, 'machine-ledger');
    const instanceRoot = join(f.out, 'worktree-universe');
    try {
      expect((await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot, ledgerRoot, log: () => {} }, tagRunner([]))).published).toBe(true);
      const paths = [ledgerRoot, instanceRoot].map((root) => join(root, 'release/0.1.1/release.json'));
      expect(readFileSync(paths[0]!, 'utf8')).toBe(readFileSync(paths[1]!, 'utf8'));
      for (const path of paths) {
        expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ sourceCommit: f.manifest.sourceCommit, publishedAt: expect.any(String) });
        expect(statSync(path).mode & 0o777).toBe(0o600);
      }
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('explicit config directory prevents publish from writing to another ledger universe', async () => {
    const f = fixture();
    const instanceRoot = join(f.out, 'explicit-universe');
    const other = join(f.out, 'outside-ledger');
    setElanousConfigDir(instanceRoot);
    try {
      expect((await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot, ledgerRoot: other, log: () => {} }, tagRunner([]))).published).toBe(true);
      expect(existsSync(join(instanceRoot, 'release/0.1.1/release.json'))).toBe(true);
      expect(existsSync(join(other, 'release/0.1.1/release.json'))).toBe(false);
      await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: other, ledgerRoot: other, log: () => {} }, tagRunner([]));
      expect(existsSync(join(other, 'release/0.1.1/release.json'))).toBe(false);
    } finally { resetElanousConfigDir(); rmSync(f.out, { recursive: true, force: true }); }
  });

});

// 09-30: 이 파일의 publish 시험이 ledgerRoot 를 안 넘겨 `releaseLedgerRoot()` = 본집 `~/.elanous` 에 가짜 0.1.1 release.json 을 썼다
// (진짜 v0.1.1 기록을 덮어 released 해석이 0.1.1 로 틀어졌다). 모든 publishRelease 호출은 두 뿌리를 시험 폴더로 못 박는다.
test('every publishRelease call in this file pins both instanceRoot and ledgerRoot, so no run can write the production ledger', () => {
  const source = readFileSync(import.meta.path, 'utf8');
  const calls = [...source.matchAll(/publishRelease\(\{([^}]*)\}/g)].map((m) => m[1]!);
  expect(calls.length).toBeGreaterThan(5);
  expect(calls.filter((args) => !/\binstanceRoot\b/.test(args) || !/\bledgerRoot\b/.test(args))).toEqual([]);
});

describe('RELEASE-REHEARSAL-RC CLI freshness scope', () => {
  scopeReleaseCliFreshnessTestBase();
  test('RELEASE-REHEARSAL-RC CLI: --prerelease rc numbers the run, never reads checklist readiness (even with --if-ready), and rejects other kinds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-rc-cli-'));
    mkdirSync(join(dir, 'release', '0.2.17'), { recursive: true });
    writeFileSync(join(dir, 'release', '0.2.17', 'release.json'), JSON.stringify({ version: '0.2.17', publishedAt: 'now' }));
    const stdout: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { stdout.push(String(chunk)); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const before = process.exitCode;
    const inputs: unknown[] = [];
    try {
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: dir, freezeRoot: dir, config: { gatePodPool: 'pool' }, releaseRefs: () => ['refs/heads/release/0.2.18-rc.0'],
        checklist: () => { throw new Error('rc read the checklist'); },
        graph: async (_path, opts) => { inputs.push(opts.input); return { status: 'done' } as never; } });
      process.exitCode = 0;
      await cli.parseAsync(['release', 'run', '--version', '0.2.18', '--prerelease', 'rc', '--if-ready', '--json'], { from: 'user' });
      expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ ok: true, input: { version: '0.2.18-rc.1', branchCut: true } });
      expect(inputs).toEqual([{ version: '0.2.18-rc.1', previousVersion: '0.2.17', gatePodPool: 'pool', gateExecutor: 'pod', gateImagePin: 'cut-commit', graphCutover: 'legacy', opApprovalMarker: 'publish requires human approval', branchCut: true, branchCutBaseCommit: verifiedMainForCliTests }]);
      expect(process.exitCode).toBe(0);
      await cli.parseAsync(['release', 'run', '--version', '0.2.18', '--prerelease', 'beta', '--json'], { from: 'user' });
      expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ ok: false, error: '--prerelease supports rc only: beta' });
      expect(process.exitCode).toBe(1);
      expect(inputs).toHaveLength(1);
    } finally { process.exitCode = before ?? 0; write.mockRestore(); error.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('CHECKLIST-PRED-CLEAR — set --no-predecessor', () => {
  test('clears the predecessor list, records history, and still rejects empty ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-pred-clear-'));
    setElanousConfigDir(dir);
    const quiet = spyOn(console, 'log').mockImplementation(() => {});
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.9', 'add', 'A', '앞 칸');
      await run('--version', '9.9.9', 'add', 'B', '뒤 칸', '--predecessor', 'A');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'B')?.predecessors).toEqual(['A']);
      await run('--version', '9.9.9', 'set', 'B', '--no-predecessor');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'B')?.predecessors ?? []).toEqual([]);
      expect(JSON.stringify(checklistHistory('B'))).toContain('predecessors');
      // --predecessor 로 목록을 바꾸는 동작은 그대로 · 빈 id 는 여전히 거부
      await run('--version', '9.9.9', 'set', 'B', '--predecessor', 'A');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'B')?.predecessors).toEqual(['A']);
      await expect(run('--version', '9.9.9', 'set', 'B', '--predecessor', '')).rejects.toBeInstanceOf(CliUserError);
    } finally {
      quiet.mockRestore();
      resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('LBY-VERSION-OPEN-MISMATCH — --version 의 since 는 --open 과 같은 판 전체 최초 수정일', () => {
  test('같은 판·같은 owner 에서 --version 과 --open 결과 집합이 같다 (가짜 gh 러너)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-lby-version-open-'));
    setElanousConfigDir(dir);
    // 같은 판(열린 0.2.11 + 선택 0.2.12) · 같은 owner(UX). W3 칸(10-03 갱신)보다 먼저 병합된 PR #4059(10-01) 가 회수 대상.
    const mergedPrs = [
      { number: 4060, title: '이전 판 칸 회수 수확', body: '칸: OLD', mergedAt: '2026-09-30T12:00:00Z' },
      { number: 4059, title: '현재 판 칸 회수 수확', body: '칸: W3', mergedAt: '2026-10-01T12:00:00Z' },
    ];
    const itemsBy: Record<string, ChecklistItem[]> = {
      '0.2.11': [{ id: 'OLD', title: '이전 판 칸 회수', status: 'yellow', owner: 'UX', updatedAt: '2026-09-28T09:00:00Z', updatedBy: 'UX' }],
      '0.2.12': [{ id: 'W3', title: '현재 판 칸 회수', status: 'yellow', owner: 'UX', updatedAt: '2026-10-03T09:00:00Z', updatedBy: 'UX' }],
    };
    const ghCalls: Array<{ since: string; limit: number; fields: string }> = [];
    // 진짜 gh 처럼 --search merged:>=<since> 를 지키는 가짜 gh 러너 — since 가 늦으면 그 PR 은 돌려주지 않는다
    const ghRunner: Runner = (command, args) => {
      if (command !== 'gh' || args[0] !== 'pr' || args[1] !== 'list') return { status: 1, stdout: '', stderr: `unexpected ${command} ${args.join(' ')}` };
      const since = (args[args.indexOf('--search') + 1] ?? '').replace(/^merged:>=/, '');
      const limit = Number(args[args.indexOf('--limit') + 1] ?? 0);
      const fields = args[args.indexOf('--json') + 1] ?? '';
      ghCalls.push({ since, limit, fields });
      return { status: 0, stdout: JSON.stringify(mergedPrs.filter((pr) => pr.mergedAt.slice(0, 10) >= since)), stderr: '' };
    };
    const checklist = (version: string): Checklist => ({ version, released: '0.2.10', dev: '9.9.9', items: itemsBy[version] ?? [], history: [] });
    const lines: string[] = [];
    const run = async (...args: string[]): Promise<string> => {
      const cli = new Command();
      registerReleaseCommands(cli, {}, {
        run: ghRunner,
        checklist,
        schedules: () => [
          { version: '0.2.11', cutAt: '2026-09-29T13:00:00Z', landBy: null, updatedAt: '2026-09-27T09:00:00Z', updatedBy: 'UX' },
          { version: '0.2.12', cutAt: '2026-10-06T13:00:00Z', landBy: null, updatedAt: '2026-09-30T09:00:00Z', updatedBy: 'UX' },
        ],
        released: () => '',
        now: () => new Date('2026-10-04T04:00:00.000Z'),
      });
      const out = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
        lines.push(String(chunk).trim());
        const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
        if (typeof done === 'function') done();
        return true;
      }) as typeof process.stdout.write);
      try { await cli.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); } finally { out.mockRestore(); }
      return lines[lines.length - 1] ?? '';
    };
    try {
      const openJson = await run('--json', 'landed-but-yellow', '--open', '--owner', 'UX');
      const versionJson = await run('--json', '--version', '0.2.12', 'landed-but-yellow', '--owner', 'UX');
      const openResults = JSON.parse(openJson) as Array<{ version: string; rows: unknown[] }>;
      const versionRows = JSON.parse(versionJson) as unknown[];
      // --version 도 --open 과 같은 판 전체 최초 수정일(2026-09-28) 로 gh 를 조회한다
      expect(ghCalls).toHaveLength(2);
      expect(ghCalls[0]).toEqual(ghCalls[1]);
      expect(ghCalls[0]).toMatchObject({ since: '2026-09-28', limit: 400, fields: 'number,title,body,mergedAt' });
      // ghCalls[1] 은 --version 호출 — 칸 updatedAt(2026-10-03) 이 아닌 판 전체 최초 수정일로 조회해야 한다(버그 회귀면 여기서 실패한다)
      expect(ghCalls[1].since).toBe('2026-09-28');
      // 같은 판 · 같은 owner — 결과 집합이 같다
      const openRows12 = openResults.find((entry) => entry.version === '0.2.12')?.rows ?? [];
      expect(openRows12).toHaveLength(1);
      expect(versionRows).toEqual(openRows12);
      // 회귀 방어: 칸 자신의 updatedAt(2026-10-03) 보다 먼저 병합된 PR 도 --version 이 놓치지 않는다
      expect(versionRows).toMatchObject([{ id: 'W3', status: 'yellow', prs: [{ number: 4059, basis: 'cell-line' }] }]);
    } finally {
      resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('release run forwards --gate-pod-pool and --op-approval-marker without editing config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-cli-run-flags-'));
    try {
      mkdirSync(join(dir, 'release', '0.10.0'), { recursive: true });
      writeFileSync(join(dir, 'release', '0.10.0', 'release.json'), JSON.stringify({ version: '0.10.0', publishedAt: 'now' }));
      const cli = new Command();
      registerReleaseCommands(cli, { ledgerRoot: dir, config: {}, assertCliCurrent: () => {} });
      const lines: string[] = [];
      const out = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
        lines.push(String(chunk).trim());
        const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
        if (typeof done === 'function') done();
        return true;
      }) as typeof process.stdout.write);
      const err = spyOn(console, 'error').mockImplementation(() => {});
      try {
        await cli.parseAsync([
          'release', 'run',
          '--version', '0.11.0',
          '--dry-run',
          '--json',
          '--gate-pod-pool', 'pool-cli@synth-host:2',
          '--op-approval-marker', 'OP: dry-run rehearsal marker',
        ], { from: 'user' });
      } finally {
        out.mockRestore();
        err.mockRestore();
      }
      const parsed = JSON.parse(lines.at(-1) ?? '{}') as { ok?: boolean; dryRun?: boolean; input?: { gatePodPool?: string; opApprovalMarker?: string; gateExecutor?: string } };
      expect(parsed.ok).toBe(true);
      expect(parsed.dryRun).toBe(true);
      expect(parsed.input?.gatePodPool).toBe('pool-cli@synth-host:2');
      expect(parsed.input?.opApprovalMarker).toBe('OP: dry-run rehearsal marker');
      expect(parsed.input?.gateExecutor).toBe('pod');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
