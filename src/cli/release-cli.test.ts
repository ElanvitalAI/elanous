import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { withChecklistProof } from '../../test/helpers/checklist-proof.js';
import { Command } from 'commander';
import { Database } from 'bun:sqlite';
import { bindingOf, liveBindingContext } from '../land-graph/pr-binding.js';
import { collectChecklistEvidenceStages } from './release-checklist-read-cli.js';
import { simE4Receipt } from '../kit/requirement-judge/sim-evidence.js';
import type { Job } from '../kit/gate-desk/index.js';
import { CHECKLIST_EVIDENCE_RUN_EVENT } from '../release-loop/checklist.js';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { listChecklist, type Checklist, type ChecklistItem } from '../release-loop/checklist.js';
import '../../scripts/release-loop/resume-test-traffic.js';
import { getSchedule, setSchedule } from '../release-loop/release-schedule.js';
import type { RehearsalDeps } from '../release-loop/rehearsal.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';
import { LIGHT_RC_DEFAULT_SHARDS, type LightRcResult } from '../release-loop/light-rc.js';
import type { ResumeReleaseDeps } from '../../scripts/release-loop/resume-release.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';
import { psProcessStartMs } from '../harness/harness-stop.js';
import { prodInstanceRoot } from '../instance/resolve.js';
import { codeRevision, setCodeRevisionRootForTesting } from '../version/code-revision.js';
import { enableLandingFreeze } from '../release-loop/landing-freeze.js';
import { fileLeaseStore, serializeLease } from '../hq/lease.js';
import type { HqDeps } from '../hq/hq.js';
import { formatResumeGatePlan, GATE_SHARD_JSON_PAGE_MAX_BYTES, type Runner } from './release-cli.js';
import { readActiveForceReleaseRun } from './release-single-flight.js';
import { appendGateShardLedger, gateShardLedgerPath, readGateShardLedger, type GateShardLedgerRow } from '../release-loop/gate-shard-ledger.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { contractRoundTrip } from '../ux-sim/sim-world/supervisors/release-cli-contract-cell-roundtrip-test.js';
import { runGateNode } from '../../scripts/release-loop/gate-node.js';
import { registerReleaseCommands } from './release-cli-test-helpers.js';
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
  const state = await runGraph(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), { runId, input: { version, branchCut: true }, deps: { root,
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

test('RELEASE-CLI-CONTRACT-CELL-ROUNDTRIP-TEST: signed green contract survives retitle, evidence add, move, history and export', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-contract-cli-'));
  try {
    const { original, contract, history, moved, exported, leftBehind } = await contractRoundTrip(dir);
    expect<unknown>(contract).toEqual(original);
    expect(history).toContainEqual(expect.objectContaining({ field: 'status', by: 'JUDGE-BUTLER', to: 'green' }));
    expect(history.map(row => row.field)).toEqual(['add', 'evidence', 'status', 'title', 'evidence.add', 'move', 'writer']);
    expect(leftBehind).toBeFalse();
    expect(moved).toMatchObject({ title: 'Revised', status: 'green', evidence: 'signed\n#123' });
    expect<unknown>(moved?.contract).toEqual(original);
    expect<unknown>(exported?.contract).toEqual(original);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 15_000);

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

describe('CHECKLIST-CELL-ID-RENAME', () => {
  test('release checklist rename moves row, history, PR links, and predecessors atomically; old id answers renamed; existing id is refused (CHECKLIST-CELL-ID-RENAME)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-rename-'));
    try {
      setElanousConfigDir(dir);
      const run = async (...args: string[]) => {
        const cmd = new Command();
        registerReleaseCommands(cmd);
        const logs: string[] = [];
        const logSpy = spyOn(console, 'log').mockImplementation((...parts: unknown[]) => logs.push(parts.map(String).join(' ')));
        const writeSpy = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
          logs.push(String(chunk).trimEnd());
          const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
          if (typeof done === 'function') done();
          return true;
        }) as typeof process.stdout.write);
        try {
          await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' });
        } finally {
          logSpy.mockRestore();
          writeSpy.mockRestore();
        }
        return logs.join('\n');
      };

      await run('--version', '0.4.10', 'add', 'CUST-OLD', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops');
      await run('--version', '0.4.10', 'evidence', 'add', 'CUST-OLD', '#40101');
      await run('--version', '0.4.10', 'evidence', 'add', 'CUST-OLD', '#40102');
      await run('--version', '0.4.16', 'add', 'DOWNSTREAM', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops', '--predecessor', 'CUST-OLD');
      await run('--version', '0.4.16', 'add', 'EXISTING-CELL', '대상 경로: src/cli/release-cli.ts', '--kind', 'ops');

      // Collision on another board must be refused without changing anything.
      await expect(run('--version', '0.4.10', 'rename', 'CUST-OLD', 'EXISTING-CELL')).rejects.toThrow(/already exists/i);
      expect(listChecklist('0.4.10').items.map((item) => item.id)).toContain('CUST-OLD');
      expect(listChecklist('0.4.16').items.find((item) => item.id === 'DOWNSTREAM')?.predecessors).toEqual(['CUST-OLD']);

      // Atomic rename moves row, history, PR links, and predecessors.
      const out = await run('--version', '0.4.10', 'rename', 'CUST-OLD', 'ANON-NEW', '--json');
      const renameJson = JSON.parse(out) as { ok: boolean; from: string; to: string; updatedPredecessors: number };
      expect(renameJson.ok).toBe(true);
      expect(renameJson.from).toBe('CUST-OLD');
      expect(renameJson.to).toBe('ANON-NEW');
      expect(renameJson.updatedPredecessors).toBe(1);

      expect(listChecklist('0.4.10').items.map((item) => item.id)).toEqual(['ANON-NEW']);
      expect(listChecklist('0.4.16').items.find((item) => item.id === 'DOWNSTREAM')?.predecessors).toEqual(['ANON-NEW']);

      const newHistory = JSON.parse(await run('--version', '0.4.10', 'history', 'ANON-NEW', '--json')) as Array<{ field: string }>;
      expect(newHistory.map((h) => h.field)).toContain('add');
      expect(newHistory.map((h) => h.field)).toContain('evidence.add');
      expect(newHistory.map((h) => h.field)).toContain('rename');

      const newEvidence = JSON.parse(await run('--version', '0.4.10', 'evidence', 'ANON-NEW', '--json')) as { id: string; status: string };
      expect(newEvidence.id).toBe('ANON-NEW');

      // Lookups of old ID answer renamed -> ANON-NEW.
      const oldHistoryOut = await run('--version', '0.4.10', 'history', 'CUST-OLD');
      expect(oldHistoryOut).toContain('renamed → ANON-NEW');
      const oldEvidenceOut = JSON.parse(await run('--version', '0.4.10', 'evidence', 'CUST-OLD', '--json')) as { status: string; renamedTo: string; message: string };
      expect(oldEvidenceOut.status).toBe('renamed');
      expect(oldEvidenceOut.renamedTo).toBe('ANON-NEW');
      expect(oldEvidenceOut.message).toContain('renamed → ANON-NEW');

      // Repeating rename of old ID is refused cleanly.
      await expect(run('--version', '0.4.10', 'rename', 'CUST-OLD', 'ANON-NEW-2')).rejects.toThrow(/already renamed/i);
    } finally {
      resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RENAME-E4-BINDING', () => {
  test('checklist rename preserves E4 real-event and sim-receipt binding via verifiable alias', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-rename-e4-'));
    setElanousConfigDir(dir);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const run = async (...args: string[]) => {
      const cmd = new Command();
      registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' });
      return lines.at(-1)!;
    };
    try {
      const version = '9.9.7';
      const head = 'a'.repeat(40);
      const pr = 47108;
      const runId = 'run-12345678-1234-1234-1234-1234567890ab';
      const at = '2026-12-01T00:05:00.000Z';
      const jobKey = 'sim-scene-0123456789abcdef';
      const job: Job = {
        key: jobKey, attempt: 1, kind: 'sim-scene', by: 'JUDGE-BUTLER', status: 'done',
        params: { cell: 'CELL-OLD', version, pr: String(pr), head, world: 'supervisors', scene: 'GOAL-CHECKLIST-CELL-ID-RENAME-PROOF' },
        createdAt: at, updatedAt: at,
        result: { rc: 0, simHead: head },
      } as unknown as Job;
      const simLine = simE4Receipt(job, { cell: 'CELL-OLD', version, pr, head })!;
      expect(simLine).toBeTruthy();

      const realEvidence = `PR #${pr} · merge ${head}\nrunId=${runId} · event=${CHECKLIST_EVIDENCE_RUN_EVENT} · ${at}`;
      const simEvidence = `PR #${pr} · merge ${head}\n${simLine}`;

      await run('add', 'CELL-OLD', 'CELL-OLD title · 완료 경계 증거 명령: bun test src/example.test.ts', '--version', version);
      await run('add', 'CELL-OTHER', 'unrelated · 완료 경계 증거 명령: bun test src/example.test.ts', '--version', version);
      await run('set', 'CELL-OLD', '--version', version, '--evidence', realEvidence);
      // Set doneCriterion directly in the board snapshot for sim E4 verification.
      const db = new Database(join(dir, 'release', 'features.sqlite'), { readwrite: true });
      try {
        db.run('UPDATE assignments SET done_criterion = ? WHERE feature_id = ? AND version = ?',
          ['sim: supervisors/GOAL-CHECKLIST-CELL-ID-RENAME-PROOF', 'CELL-OLD', version]);
      } finally { db.close(); }

      const logRunner = (_cmd: string, args: string[]) => {
        if (args[0] === 'logs') {
          return {
            status: 0,
            stdout: JSON.stringify({ event: CHECKLIST_EVIDENCE_RUN_EVENT, data: JSON.stringify({ runId, cellId: 'CELL-OLD' }) }) + '\n',
            stderr: '',
          };
        }
        return { status: 1, stdout: '', stderr: '' };
      };
      const hosts = { localHost: () => 'mshq', isRegisteredHost: () => true };

      const prRunner = (_cmd: string, args: string[]) => {
        if (args.includes('state,headRefOid,title,body,headRefName')) {
          return {
            status: 0,
            stdout: JSON.stringify({ state: 'MERGED', headRefOid: head, title: 'CELL-OLD fix', body: '칸: CELL-OLD', headRefName: 'fix/cell-old' }),
            stderr: '',
          };
        }
        return { status: 1, stdout: '', stderr: '' };
      };
      const simOpts = () => {
        const ctx = liveBindingContext(dir, listChecklist(version).items);
        return {
          version,
          job: (k: string) => k === jobKey ? job : null,
          binding: (p: number, meta: { title?: string; body?: string | null; headRef?: string | null }) => bindingOf(p, meta, ctx),
        };
      };

      const beforeReal = listChecklist(version).items.find(i => i.id === 'CELL-OLD')!;
      expect(collectChecklistEvidenceStages(beforeReal, logRunner, hosts).find(s => s.id === 'E4')?.state).toBe('observed');
      const beforeSim = { ...beforeReal, evidence: simEvidence };
      expect(collectChecklistEvidenceStages(beforeSim, prRunner, hosts, simOpts()).find(s => s.id === 'E4')?.state).toBe('observed');

      await run('rename', 'CELL-OLD', 'CELL-NEW');

      const afterReal = listChecklist(version).items.find(i => i.id === 'CELL-NEW')!;
      expect(collectChecklistEvidenceStages(afterReal, logRunner, hosts).find(s => s.id === 'E4')?.state).toBe('observed');
      const afterSim = { ...afterReal, evidence: simEvidence };
      expect(collectChecklistEvidenceStages(afterSim, prRunner, hosts, simOpts()).find(s => s.id === 'E4')?.state).toBe('observed');

      // An unrelated cell must NOT inherit CELL-OLD's E4 receipts.
      const otherItem = listChecklist(version).items.find(i => i.id === 'CELL-OTHER')!;
      expect(collectChecklistEvidenceStages({ ...otherItem, evidence: realEvidence }, logRunner, hosts).find(s => s.id === 'E4')?.state).toBe('missing');
      expect(collectChecklistEvidenceStages({ ...otherItem, doneCriterion: afterReal.doneCriterion, evidence: simEvidence }, prRunner, hosts, simOpts()).find(s => s.id === 'E4')?.state).toBe('missing');
    } finally { output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

});
