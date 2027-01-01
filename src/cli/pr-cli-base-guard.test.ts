import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetEffectiveInstanceRoot } from '../instance/resolve.js';
import { resetResourceFactsCache } from '../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../resource-ledger/resource-ledger.js';
import { runPrLand as realRunPrLand, type PrLandDeps, type PrLandOpts } from './pr-cli.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from './pr-land-heavy-remote.js';
import { runPrLandRemoteGit, type PrLandRemoteGitInput, type PrLandRemoteGitResult } from './pr-land-remote-git.js';
import { debug } from '../debug/log.js';

// LAND-BASE-MAIN-GUARD: 10-11 #26022 was squash-merged into bench/base-night-* because the base was read only AFTER the merge.
let freezeRoot = '';
let stateDir = '';
let ledgerDir = '';
let savedStateDir: string | undefined;
let savedTrack: string | undefined;
let savedTrainRunner: string | undefined;
let savedLedger: string | undefined;
let savedPolicy: string | undefined;
beforeEach(() => {
  freezeRoot = mkdtempSync(join(tmpdir(), 'pr-base-guard-freeze-'));
  stateDir = mkdtempSync(join(tmpdir(), 'pr-base-guard-state-'));
  ledgerDir = mkdtempSync(join('/tmp', 'pr-base-guard-ledger-'));
  savedStateDir = process.env.ELANOUS_STATE_DIR;
  savedTrack = process.env.ELANOUS_TRACK;
  savedTrainRunner = process.env.ELANOUS_TRAIN_RUNNER;
  savedLedger = process.env.RESOURCE_FACTS_LEDGER;
  savedPolicy = process.env.RESOURCE_FACTS_POLICY;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.RESOURCE_FACTS_LEDGER = join(ledgerDir, 'events.jsonl');
  process.env.RESOURCE_FACTS_POLICY = join(ledgerDir, 'absent-policy.json');
  delete process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRAIN_RUNNER;
  recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian',
    actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'RES',
      meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], process.env.RESOURCE_FACTS_LEDGER);
  resetResourceFactsCache();
  resetEffectiveInstanceRoot();
});
afterEach(() => {
  if (savedStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedStateDir;
  if (savedTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = savedTrack;
  if (savedTrainRunner === undefined) delete process.env.ELANOUS_TRAIN_RUNNER; else process.env.ELANOUS_TRAIN_RUNNER = savedTrainRunner;
  if (savedLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = savedLedger;
  if (savedPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = savedPolicy;
  resetResourceFactsCache();
  resetEffectiveInstanceRoot();
  rmSync(freezeRoot, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(ledgerDir, { recursive: true, force: true });
});

const PR_URL = 'https://github.com/example/repo/pull/26022';
const passingHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = (input) => ({
  ok: true,
  source: 'remote',
  elapsedMs: 0,
  evidencePath: `${input.pr}.json`,
  host: 'msb1',
});
const failingHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = (input) => ({
  ok: false,
  source: 'unmeasured',
  reason: 'gate-rc-19',
  elapsedMs: 1,
  evidencePath: `${input.pr}.json`,
});

function land(
  prBase: string,
  opts: PrLandOpts = {},
  baseReads: Array<{ ok: boolean; out: string; err?: string }> = [],
  finalBaseReads: Array<{ ok: boolean; out: string; err?: string }> = [],
  runHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = passingHeavyRemote,
  runRemoteGit?: (input: PrLandRemoteGitInput) => PrLandRemoteGitResult,
  remoteIdentity: { head: string; main: string; sourceRepository: string; baseRepository: string } = {
    head: 'a'.repeat(40), main: 'b'.repeat(40),
    sourceRepository: 'example/repo', baseRepository: 'example/repo',
  },
  mainTips: readonly string[] = [],
) {
  const lines: string[] = [];
  const waits: number[] = [];
  let merges = 0;
  let baseRead = 0;
  let finalBaseRead = 0;
  let mainTipRead = 0;
  const finalBaseTargets: string[] = [];
  const gitCommands: string[] = [];
  const ghCommands: string[] = [];
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
    sleep: async (ms) => { waits.push(ms); },
    currentBranch: () => 'feat/guard',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git') gitCommands.push(args.join(' '));
      if (command === 'gh') ghCommands.push(args.join(' '));
      if (command === 'git' && args[0] === 'ls-remote') return { ok: true, out: `${remoteIdentity.main}\trefs/heads/main\n` };
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view' && args[args.indexOf('--json') + 1] === 'url') {
        return { ok: true, out: JSON.stringify({ url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` }) };
      }
      if (command === 'gh' && args[0] === 'api' && String(args[1] ?? '').includes('/pulls/')) return { ok: true, out: `${remoteIdentity.baseRepository}\n` };
      if (command === 'gh' && args[0] === 'api') return { ok: true,
        out: mainTips[Math.min(mainTipRead++, mainTips.length - 1)] ?? remoteIdentity.main };
      if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? `https://github.com/${remoteIdentity.sourceRepository}.git` : 'origin' };
      if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? remoteIdentity.head : args[2] === `${'c'.repeat(40)}^1` || args[2] === 'origin/main' ? remoteIdentity.main : '/tmp/guard-test' };
      if (command === 'gh' && args.some((arg) => arg.includes('mergeCommit'))) return { ok: true, out: JSON.stringify({ state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } }) };
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
      if (command === 'gh' && opts.heavyRemote && args.includes('--json') && args.some((arg) => arg.includes('headRefOid'))) {
        const [headOwner, headName] = remoteIdentity.sourceRepository.split('/');
        return { ok: true, out: JSON.stringify({ headRefOid: remoteIdentity.head, headRefName: 'feat/guard',
          headRepository: { name: headName }, headRepositoryOwner: { login: headOwner },
          baseRefName: prBase, state: 'OPEN', isDraft: false,
          url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` }) };
      }
      if (command === 'gh' && opts.heavyRemote && args.includes('--json') && args.some((arg) => arg.includes('baseRefName')) && args[args.indexOf('--json') + 1] === 'baseRefName,url') {
        if (merges > 0) finalBaseTargets.push(args[2] ?? '');
        const response = merges > 0 ? finalBaseReads[finalBaseRead++] : baseReads[baseRead++];
        return response ?? { ok: true, out: JSON.stringify({ baseRefName: prBase, url: PR_URL }) };
      }
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: `${prBase}\n` };
      return { ok: true, out: '' };
    },
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('observation unavailable'); },
    runTypecheckGate: () => true,
    runIsolationGate: () => true,
    runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true,
    runDaemonPortGate: () => true,
    runPublicLeakGate: () => 0,
    runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    runTestInterferenceGate: async () => 0,
    runLandGlobalChecks: () => true,
    runAndroidGate: () => true,
    runPwaGate: () => true,
    runIosGate: () => true,
    runHeavyRemote,
    runRemoteGit: runRemoteGit ?? ((input) => ({ ok: true, resultHead: input.head, host: input.host })),
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => opts.pr ? { status: 'ok OUTPUT', url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022` } : ({ status: 'NOT_FOUND' }),
      upsertPr: () => ({ ok: true, url: `https://github.com/${remoteIdentity.baseRepository}/pull/26022`, reused: true }),
      mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
    } as unknown as PrLandDeps['manager'],
  };
  return realRunPrLand({ body: 'Human-requested atomic PR landing.', ...opts }, deps).then((code) => ({ code, lines, merges: () => merges, waits, baseReads: baseRead, finalBaseReads: finalBaseRead, finalBaseTargets, gitCommands, ghCommands }));
}

test('real land orchestration sends pinned identity to remote Git and refuses its failure without HQ fetch or merge', async () => {
  const calls: PrLandRemoteGitInput[] = [];
  const remote = (input: PrLandRemoteGitInput): PrLandRemoteGitResult => {
    calls.push(input);
    return { ok: false, reason: 'remote-git-worktree-failed:ssh unavailable', host: input.host };
  };
  const heavy = (input: HeavyRemoteInput): HeavyRemoteResult => ({ ...passingHeavyRemote(input), host: 'msb1' });
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [], heavy, remote);
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
  expect(calls).toEqual([expect.objectContaining({ pr: 26022, repository: 'example/repo', baseRepository: 'example/repo',
    headRef: 'refs/heads/feat/guard',
    head: 'a'.repeat(40), main: 'b'.repeat(40), host: 'msb1' })]);
  expect(result.gitCommands.some((command) => command.startsWith('fetch '))).toBe(false);
  expect(result.lines.some((line) => line.includes('remote-git-worktree-failed'))).toBe(true);
});

test('matching remote Git result lets real land orchestration reach merge without HQ fetch', async () => {
  const remote = (input: PrLandRemoteGitInput): PrLandRemoteGitResult => ({ ok: true, resultHead: input.head, host: input.host });
  const heavy = (input: HeavyRemoteInput): HeavyRemoteResult => ({ ...passingHeavyRemote(input), host: 'msb1' });
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [], heavy, remote);
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.gitCommands.some((command) => command.startsWith('fetch '))).toBe(false);
  expect(result.lines.some((line) => line.startsWith('✓ remote-git: host=msb1'))).toBe(true);
});

test('heavy remote remeasures when main moves after the first premerge stability check', async () => {
  const oldMain = 'b'.repeat(40);
  const newMain = 'c'.repeat(40);
  const measured: string[] = [];
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) },
    [], [], input => { measured.push(input.main); return passingHeavyRemote(input); }, undefined, undefined,
    [oldMain, oldMain, newMain, newMain, newMain]);
  expect(result.code).toBe(0);
  expect(measured).toEqual([oldMain, newMain]);
  expect(result.merges()).toBe(1); // Source: PRLAND-REUSE-EXACT-HEAD-CHECKS merge follows the gate for the moved base.
});

test('real land path runs the real remote Git worker with fork head and upstream base boundaries', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pr-land-fork-integration-'));
  const source = join(scratch, 'source');
  const sourceBare = join(scratch, 'fork.git');
  const baseBare = join(scratch, 'upstream.git');
  const git = (args: string[], cwd = source) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  try {
    expect(spawnSync('git', ['init', '-q', source]).status).toBe(0);
    git(['config', 'user.name', 'PR Land Integration']);
    git(['config', 'user.email', 'pr-land@example.test']);
    git(['commit', '--allow-empty', '-qm', 'base']);
    const main = git(['rev-parse', 'HEAD']);
    git(['branch', '-M', 'main']);
    git(['checkout', '-qb', 'feature/topic']);
    git(['commit', '--allow-empty', '-qm', 'feature']);
    const head = git(['rev-parse', 'HEAD']);
    expect(spawnSync('git', ['init', '--bare', '-q', sourceBare]).status).toBe(0);
    expect(spawnSync('git', ['init', '--bare', '-q', baseBare]).status).toBe(0);
    git(['push', '-q', sourceBare, 'HEAD:refs/heads/feat/guard']);
    git(['push', '-q', baseBare, 'main']);

    const sourceUrl = 'git@github.com:contributor/elanous-agent.git';
    const baseUrl = 'https://github.com/joosung80/elanous-agent.git';
    const remoteGit = (input: PrLandRemoteGitInput) => runPrLandRemoteGit(input, {
      ssh: (_host, script) => {
        const mapped = script.replaceAll(sourceUrl, sourceBare).replaceAll(baseUrl, baseBare);
        // Source: #35917 follows docker/harness/build.test.ts 20s bound for subprocess-based hermetic tests.
        const result = spawnSync('sh', ['-s'], { input: mapped, encoding: 'utf8', timeout: 20_000 });
        return { rc: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      },
      run: (command, args) => {
        expect(command).toBe('gh');
        expect(args).toEqual(['api', 'repos/contributor/elanous-agent/git/ref/heads/feat/guard', '--jq', '.object.sha']);
        const result = spawnSync('git', ['ls-remote', '--heads', sourceBare, 'refs/heads/feat/guard'], { cwd: source, encoding: 'utf8' });
        return { ok: result.status === 0, out: result.stdout?.split(/\s/u)[0] ?? '', err: result.stderr ?? '' };
      },
    });
    const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: head },
      [], [], (input) => ({ ...passingHeavyRemote(input), host: 'msb1' }), remoteGit, {
        head, main, sourceRepository: 'contributor/elanous-agent', baseRepository: 'joosung80/elanous-agent',
      });
    expect(result.code).toBe(0);
    expect(result.merges()).toBe(1);
    expect(result.lines.some((line) => line.includes('authenticated GitHub API source-ref check matched'))).toBe(true);
    expect(result.ghCommands).toContain('api repos/joosung80/elanous-agent/git/ref/heads/main --jq .object.sha');
    expect(result.ghCommands).toContain(`api repos/joosung80/elanous-agent/git/commits/${'c'.repeat(40)} --jq .parents[0].sha`);
    expect(result.ghCommands.some((command) => command.includes('repos/:owner/:repo/git/commits/'))).toBe(false);
    expect(result.gitCommands).not.toContain('ls-remote --heads origin refs/heads/main');
    expect(result.gitCommands).not.toContain('rev-parse --verify origin/main');
    expect(git(['ls-remote', '--heads', sourceBare, 'refs/heads/main'])).toBe('');
    expect(git(['ls-remote', '--heads', baseBare, 'refs/heads/main']).split(/\s+/u)[0]).toBe(main);
    expect(git(['ls-remote', '--heads', sourceBare, 'refs/heads/feat/guard']).split(/\s+/u)[0]).toBe(head);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  // ⏱ RECOVERY FF6604AA6A37E9AE3C9B-463 — 이 시험은 실제 원격 Git 워커가 포크/업스트림 베어 저장소를
  //   새로 만들고 ls-remote·푸시까지 실제로 돌린다(scratch 3개 저장소 + spawnSync git 다수).
  //   기본 5s 예산은 호스트 부하에 따라 초과된다(실측: 단독 결정적 timeout 2회 연속 ~9s, 파일 전체 5.5~7.3s).
  //   논리 단정은 그대로 두고 시간 예산만 형제 RECOVERY 수리 선례(#59193, 30_000)에 맞춘다.
}, 30_000);

test('failed heavy remote gate refuses production landing before merge', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [], failingHeavyRemote);
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
  expect(result.lines.some((line) => line.includes('heavy-remote: 원격 게이트 gate-rc-19'))).toBe(true);
});

test('a reused PR whose base is not main is refused before any merge call (exit 1)', async () => {
  const result = await land('bench/x');
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
  expect(result.lines).toContain('✗ base-guard: base=bench/x ≠ main · gh pr edit 26022 --base main 뒤 다시');
  expect(result.lines.some((line) => line.startsWith('✓ merge:'))).toBe(false);
});

test('a reused PR whose base is main lands normally', async () => {
  const result = await land('main');
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.lines).toContain(`✓ merge: squash ${PR_URL} → main`);
});

test('runPrLand records an append-only conflict shadow plan without changing refs or applying the merge', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'pr-land-conflict-shadow-'));
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  writeFileSync(join(repo, '.gitignore'), '.state/\n');
  writeFileSync(join(repo, 'notes.md'), 'base\n');
  git('add', '.'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  writeFileSync(join(repo, 'notes.md'), 'base\nPR line\n');
  git('commit', '-qam', 'PR intent');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  writeFileSync(join(repo, 'notes.md'), 'base\nmain line\n');
  git('commit', '-qam', 'main intent');
  const main = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'feature');
  git('remote', 'add', 'origin', 'https://github.com/example/repo.git');
  git('update-ref', 'refs/remotes/origin/main', main);
  const reviewResultsDir = join(repo, '.state', 'review-results');
  mkdirSync(reviewResultsDir, { recursive: true });
  writeFileSync(join(reviewResultsDir, `pr-26022-${head.slice(0, 12)}.json`), JSON.stringify({
    pr: 26022, headCommit: head, reviewed: true, verdict: 'pass', mustFix: [],
  }));
  const rows: Array<{ event: string; data?: Record<string, unknown> }> = [];
  const commands: string[] = [];
  const errors: string[] = [];
  const off = debug.registerSink({ name: `pr-land-conflict-shadow-${Math.random()}`, emit: (row) => {
    if (row.category === 'pr.land' && row.event.startsWith('conflict-')) rows.push(row as { event: string; data?: Record<string, unknown> });
  } });
  const manager: PrLandDeps['manager'] = {
    findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
    upsertPr: () => ({ ok: true, url: PR_URL, reused: true }),
    mergePrOutcome: () => ({ ok: false, kind: 'not-merged', state: 'OPEN' }),
  } as unknown as PrLandDeps['manager'];
  const run: NonNullable<PrLandDeps['run']> = (command, args, options) => {
    commands.push(`${command} ${args.join(' ')}`);
    if (command === 'git' && args[0] === 'fetch') return { ok: true, out: '' };
    if (command === 'gh' && args.includes('mergeable,mergeStateStatus')) return { ok: true, out: 'CONFLICTING DIRTY' };
    if (command === 'gh' && args.includes('title,body')) return { ok: true, out: JSON.stringify({ title: 'PR title intent', body: 'PR body intent' }) };
    if (command === 'gh') return { ok: true, out: JSON.stringify({ headRefOid: head, headRefName: 'feature', baseRefName: 'main', state: 'OPEN', isDraft: false, url: PR_URL }) };
    const result = spawnSync(command, [...args], { cwd: options?.cwd ?? repo, encoding: 'utf8' });
    return { ok: result.status === 0, out: result.stdout ?? '', err: result.stderr ?? '' };
  };
  try {
    const code = await realRunPrLand({ base: 'main', cwd: repo }, {
      prodFreezeRoot: freezeRoot, manager, run, reviewResultsDir, currentBranch: () => 'feature', resolveBase: () => 'origin/main',
      listUnfinishedRuns: () => [], listOpenPrs: () => [], isInteractive: () => false,
      runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
      runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
      runExportLeakCheck: () => ({ measured: true, hits: [] }), runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
      runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true, runAndroidGate: () => true,
      runPwaGate: () => true, runIosGate: () => true, out: { log: () => {}, error: (message) => errors.push(message) },
    });
    expect(code).toBe(1);
    if (!rows.length) throw new Error(`shadow event missing; commands=${JSON.stringify(commands.filter((line) => line.startsWith('gh ') || line.startsWith('git fetch') || line.startsWith('git rev-parse')))} errors=${JSON.stringify(errors)}`);
    expect(rows).toContainEqual(expect.objectContaining({ event: 'conflict-would-automerge', data: expect.objectContaining({
      pr: 26022, head, base: main, files: ['notes.md'], decision: 'automerge', reason: 'append-only',
    }) }));
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('rev-parse', 'main')).toBe(main);
    expect(git('show', 'HEAD:notes.md')).toBe('base\nPR line');
    expect(git('show', 'main:notes.md')).toBe('base\nmain line');
  } finally { off(); rmSync(repo, { recursive: true, force: true }); }
}, 60_000);

test('heavy-remote landing retries an empty final base read and observes gh stderr', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [
    { ok: false, out: JSON.stringify({ baseRefName: '' }), err: 'temporary gh read failure' },
    { ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) },
  ]);
  expect(result.lines.some((line) => line.startsWith('✓ merge: squash'))).toBe(true);
  expect(result.lines).toContain('⚠ heavy-remote: gh pr view base read attempt 1/3 stderr: temporary gh read failure');
  expect(result.lines.some((line) => line.includes('PR base≠main'))).toBe(false);
  expect(result.merges()).toBe(1);
  expect(result.waits).toEqual([1_000]);
});

test('heavy-remote landing backs off 1s then 3s while two base reads fail and recovers on the third', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [
    { ok: false, out: '', err: 'temporary gh read failure 1' },
    { ok: false, out: '', err: 'temporary gh read failure 2' },
    { ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) },
  ]);
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.waits).toEqual([1_000, 3_000]);
  expect(result.lines).toContain('⚠ heavy-remote: gh pr view base read attempt 1/3 stderr: temporary gh read failure 1');
  expect(result.lines).toContain('⚠ heavy-remote: gh pr view base read attempt 2/3 stderr: temporary gh read failure 2');
  expect(result.lines).toContain(`✓ merge: squash ${PR_URL} → main`);
});

test('heavy-remote final base read retries and preserves a successful landing', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [
    { ok: false, out: '', err: 'temporary final read failure' },
    { ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) },
  ]);
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.finalBaseReads).toBe(2);
  expect(result.finalBaseTargets).toEqual([PR_URL, PR_URL]);
  expect(result.lines).toContain('⚠ heavy-remote: final gh pr view base read attempt 1/3 stderr: temporary final read failure');
  expect(result.lines).toContain(`✓ merge: squash ${PR_URL} → main`);
});

test('heavy-remote final base read retries an empty successful gh response', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [
    { ok: true, out: '' },
    { ok: true, out: JSON.stringify({ baseRefName: 'main', url: PR_URL }) },
  ]);
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.finalBaseReads).toBe(2);
  expect(result.lines).toContain(`✓ merge: squash ${PR_URL} → main`);
});

test('heavy-remote final base read is bounded and unreadable output does not fail a completed merge', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [
    { ok: false, out: '', err: 'final read unavailable 1' },
    { ok: false, out: '', err: 'final read unavailable 2' },
    { ok: false, out: '', err: 'final read unavailable 3' },
  ]);
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.finalBaseReads).toBe(3);
  expect(result.lines).toContain('⚠ heavy-remote: final PR base 조회 불가 (3회) — 병합 결과를 실패 처리하지 않습니다.');
  expect(result.lines).toContain(`✓ merge: squash ${PR_URL} → <base unavailable>`);
});

test('heavy-remote final base read refuses a confirmed non-main base', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [], [
    { ok: true, out: JSON.stringify({ baseRefName: 'bench/release', url: PR_URL }) },
  ]);
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(1);
  expect(result.finalBaseReads).toBe(1);
  expect(result.lines).toContain('✗ heavy-remote: PR base=bench/release ≠ main — 병합된 base를 확인했습니다.');
});

test('heavy-remote final base read accepts a confirmed non-main base', async () => {
  const result = await land('bench/release', { heavyRemote: true, pr: '26022', base: 'bench/release', expectedHead: 'a'.repeat(40) }, [], [
    { ok: true, out: JSON.stringify({ baseRefName: 'bench/release', url: PR_URL }) },
  ]);
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(result.finalBaseReads).toBe(1);
  expect(result.lines).toContain(`✓ merge: squash ${PR_URL} → bench/release`);
});

test('heavy-remote lands on an explicitly confirmed non-main base', async () => {
  const gated: string[] = [];
  const result = await land('bench/release', { heavyRemote: true, pr: '26022', base: 'bench/release', expectedHead: 'a'.repeat(40) }, [], [], (input) => {
    gated.push(input.main);
    return passingHeavyRemote(input);
  });
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
  expect(gated).toEqual(['b'.repeat(40)]);
  expect(result.ghCommands).toContain('api repos/example/repo/git/ref/heads/bench/release --jq .object.sha');
});

test('heavy-remote landing still refuses a confirmed non-main base', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [
    { ok: true, out: JSON.stringify({ baseRefName: 'bench/release', url: PR_URL }) },
  ]);
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
  expect(result.lines.some((line) => line.includes('base=bench/release ≠ main'))).toBe(true);
  expect(result.lines.some((line) => line.includes('base 조회 불가'))).toBe(false);
});

test('heavy-remote landing refuses an unreadable base after exactly three reads', async () => {
  const result = await land('main', { heavyRemote: true, pr: '26022', base: 'main', expectedHead: 'a'.repeat(40) }, [
    { ok: false, out: '', err: 'read unavailable 1' },
    { ok: false, out: '', err: 'read unavailable 2' },
    { ok: false, out: '', err: 'read unavailable 3' },
  ]);
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
  expect(result.baseReads).toBe(3);
  expect(result.waits).toEqual([1_000, 3_000]);
  expect(result.lines).toContain('✗ heavy-remote: PR base 조회 불가 (3회) — 통과한 head/main 쌍을 확인하지 못했다. 병합하지 않는다.');
  expect(result.lines.some((line) => line.includes('base=unreadable ≠ main'))).toBe(false);
});

test('an explicit --base passes through the guard', async () => {
  const result = await land('bench/x', { base: 'bench/x' });
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
});

// BENCH-ISOLATED-ARMS: a bench arm PR carries `elanous:bench` and never lands, even with an explicit --base.
function landWithLabels(labels: string, prBase = 'main', opts: PrLandOpts = {}, found = false) {
  const lines: string[] = [];
  let merges = 0;
  const upserts: Array<{ base?: string }> = [];
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
    currentBranch: () => 'feat/guard',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
      if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : args[2] === 'origin/main' ? 'b'.repeat(40) : '/tmp/guard-test' };
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: `${prBase}\n` };
      if (command === 'gh' && args.includes('labels')) return { ok: true, out: labels };
      return { ok: true, out: '' };
    },
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('observation unavailable'); },
    runTypecheckGate: () => true,
    runIsolationGate: () => true,
    runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true,
    runDaemonPortGate: () => true,
    runPublicLeakGate: () => 0,
    runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    runTestInterferenceGate: async () => 0,
    runLandGlobalChecks: () => true,
    runAndroidGate: () => true,
    runPwaGate: () => true,
    runIosGate: () => true,
    runHeavyRemote: passingHeavyRemote,
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => (found ? { status: 'ok OUTPUT', url: PR_URL } : { status: 'NOT_FOUND' }),
      upsertPr: (input: { base?: string }) => { upserts.push(input); return { ok: true, url: PR_URL, reused: true }; },
      mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
    } as unknown as PrLandDeps['manager'],
  };
  return realRunPrLand({ body: 'Human-requested atomic PR landing.', ...opts }, deps).then((code) => ({ code, lines, merges: () => merges, upserts }));
}

test('a reused PR labelled elanous:bench is refused before any merge call, even on base main', async () => {
  const result = await landWithLabels('elanous:superseded\nelanous:bench\n');
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
  expect(result.lines.some((line) => line.startsWith('✗ bench-guard: #26022'))).toBe(true);
});

test('an explicit --base does not pass a bench-labelled PR', async () => {
  const result = await landWithLabels('elanous:bench\n', 'bench/x', { base: 'bench/x' });
  expect(result.code).toBe(1);
  expect(result.merges()).toBe(0);
});

test('other labels land normally', async () => {
  const result = await landWithLabels('elanous:harvestable\n');
  expect(result.code).toBe(0);
  expect(result.merges()).toBe(1);
});

// LAND-BASE-GUARD-ORDER: 10-11 #26150 — upsert retargeted the bench PR to main BEFORE the base was read, so the guard never
//   fired and a refused land still left the PR changed. The guards now run on the found PR before upsert touches it.
test('an existing PR on a bench base is refused before upsert touches it', async () => {
  const result = await landWithLabels('', 'bench/base-night-x', {}, true);
  expect(result.code).toBe(1);
  expect(result.upserts).toHaveLength(0);
  expect(result.merges()).toBe(0);
  expect(result.lines).toContain('✗ base-guard: base=bench/base-night-x ≠ main · gh pr edit 26022 --base main 뒤 다시');
});

test('an existing bench-labelled PR is refused before upsert touches it', async () => {
  const result = await landWithLabels('elanous:bench\n', 'main', {}, true);
  expect(result.code).toBe(1);
  expect(result.upserts).toHaveLength(0);
  expect(result.lines.some((line) => line.startsWith('✗ bench-guard: #26022'))).toBe(true);
});

test('reusing an existing PR without --base does not pass an inferred base to upsert', async () => {
  const result = await landWithLabels('', 'main', {}, true);
  expect(result.code).toBe(0);
  expect(result.upserts).toHaveLength(1);
  expect(result.upserts[0]!.base).toBeUndefined();
});

test('reusing an existing PR with an explicit --base passes it to upsert', async () => {
  const result = await landWithLabels('', 'release/x', { base: 'origin/release/x' }, true);
  expect(result.upserts[0]!.base).toBe('origin/release/x');
});
