import { fixtureSource } from '../agent-substrate/self-review-cli-test-fixture.js';
import { oldFormText } from '../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../kit/ops-work/index.js';
import { readStepContext, runOpsStep, type ShellPort } from '../kit/ops-work/step.js';
import {
  classifyGhQuotaFailure,
  directLandQuotaIncidentPath,
  executeDirectLandGitFirst,
  defaultDirectLandGit,
  landReguardMax,
  readPrMetaViaGit,
  type DirectLandQuotaIncident,
} from './direct-land-git.js';
import {
  ghGovernorPolicyPath,
  governGhRun,
  GOVERNOR_EXIT,
  governorActor,
  laneOf,
  parseGhGovernorPolicy,
  type GovernorDeps,
  type RawGhRun,
} from '../kit/gh-governor/index.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../agent-substrate/self-review-cli.js';
import { fileLeaseStore } from '../hq/lease.js';
import type { HqDeps } from '../hq/hq.js';

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

afterEach(() => {
  while (temps.length) {
    const d = temps.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setupPrRepo(pr: number, syncMain = false): { remote: string; repo: string; mainSha: string; headSha: string } {
  const root = mkTemp('dl-git-');
  const remote = join(root, 'remote.git');
  const work = join(root, 'work');
  const repo = join(root, 'repo');
  mkdirSync(remote, { recursive: true });
  git(remote, ['init', '--bare', '-b', 'main']);

  git(root, ['clone', remote, work]);
  git(work, ['config', 'user.email', 'test@example.com']);
  git(work, ['config', 'user.name', 'Test User']);
  writeFileSync(join(work, 'README.md'), 'main line\n');
  git(work, ['add', 'README.md']);
  git(work, ['commit', '-q', '-m', 'init']);
  git(work, ['push', '-q', '-u', 'origin', 'main']);

  git(work, ['checkout', '-q', '-b', `feat/pr-${pr}`, 'origin/main']);
  writeFileSync(join(work, 'feature.ts'), `export const prId = ${pr};\n`);
  git(work, ['add', 'feature.ts']);
  git(work, ['commit', '-q', '-m', `feat: add pr ${pr}`]);
  if (syncMain) {
    git(work, ['checkout', '-q', 'main']);
    git(work, ['commit', '-q', '--allow-empty', '-m', 'Advance main']);
    git(work, ['push', '-q', 'origin', 'main']);
    git(work, ['checkout', '-q', `feat/pr-${pr}`]);
    git(work, ['merge', '-q', '--no-ff', '-m', 'Sync branch with main', 'origin/main']);
  }
  const mainSha = git(work, ['rev-parse', 'origin/main']);
  const headSha = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', '-q', 'origin', `HEAD:refs/heads/feat/pr-${pr}`, `HEAD:refs/pull/${pr}/head`]);

  git(root, ['clone', remote, repo]);
  git(repo, ['fetch', '-q', 'origin', 'main']);
  return { remote, repo, mainSha, headSha };
}

const okGh = (out = ''): RawGhRun => ({ status: 0, stdout: Buffer.from(out), stderr: Buffer.alloc(0) });

function holderDeps(): HqDeps {
  const root = mkTemp('dl-hq-');
  const path = join(root, 'lease.json');
  writeFileSync(path, JSON.stringify({ holder: 'new-hq', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
  return { config: { hostName: 'new-hq', standby: '' }, hostPath: join(root, 'host'), localPath: join(root, 'local.json'),
    store: fileLeaseStore(path, () => 200), now: () => 200, log: () => {} };
}

describe('direct land execution boundary', () => {
  test('direct landing follows the valid lease holder after headquarters relocation', () => {
    const { repo, headSha } = setupPrRepo(41807, true);
    const root = mkTemp('dl-lease-');
    const leasePath = join(root, 'lease.json');
    writeFileSync(leasePath, JSON.stringify({ holder: 'old-hq', generation: 1, acquiredAt: 50, renewedAt: 50, ttlSeconds: 1500 }));
    const store = fileLeaseStore(leasePath, () => 200);
    const previous = store.read().raw;
    expect(JSON.parse(previous!).holder).toBe('old-hq');
    expect(store.cas(previous, JSON.stringify({ holder: 'new-hq', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    const deps = (host: string): HqDeps => ({ config: { hostName: host, standby: '' }, hostPath: join(root, `${host}.host`),
      localPath: join(root, `${host}.json`), store: fileLeaseStore(leasePath, () => 200), now: () => 200, log: () => {} });
    const calls: string[] = [];
    const gh = (_repo: string, args: readonly string[]) => {
      calls.push(args.join(' '));
      return { ok: true, status: 0, stdout: 'merged\n', stderr: '' };
    };
    const common = { repo, pr: 41807, expectedHead: headSha, snapshotRow: null, gh };
    const former = executeDirectLandGitFirst({ ...common, hqDeps: deps('old-hq') });
    expect(former.outcome).toBe('refused');
    if (!former.ok) expect(former.reason).toBe('Direct landing must run on lease holder new-hq.');
    expect(calls).toEqual([]);
    const current = executeDirectLandGitFirst({ ...common, hqDeps: deps('new-hq') });
    expect(current.outcome).toBe('landed');
    expect(calls).toEqual([`pr merge 41807 --squash --match-head-commit ${headSha} --body feat: add pr 41807\n\nPR: #41807\n\nSeat: -\nRuntime: -\nModel: -\nLand-Path: -`]);
    const titled = executeDirectLandGitFirst({
      ...common, hqDeps: deps('new-hq'),
      snapshotRow: { number: 41807, headRefOid: headSha, files: [], title: 'Actual PR title', body: 'Preserve this PR summary.' },
    });
    expect(titled.outcome).toBe('landed');
    expect(calls[1]).toBe(`pr merge 41807 --squash --match-head-commit ${headSha} --subject Actual PR title (#41807) --body Preserve this PR summary.\n\nPR: #41807\n\nSeat: -\nRuntime: -\nModel: -\nLand-Path: -`);

    const stateRoot = mkTemp('dl-names-');
    mkdirSync(join(stateRoot, 'land-graph'));
    writeFileSync(join(stateRoot, 'land-graph', 'customer-names.txt'), 'Acmeco\n');
    const scrubbed = executeDirectLandGitFirst({
      ...common, hqDeps: deps('new-hq'), stateRoot,
      snapshotRow: { number: 41807, headRefOid: headSha, files: [], title: 'Acmeco rehearsal', body: 'Preserve this PR summary.' },
    });
    expect(scrubbed.outcome).toBe('landed');
    expect(calls[2]).toBe(`pr merge 41807 --squash --match-head-commit ${headSha} --subject Pull request (#41807) --body Preserve this PR summary.\n\nPR: #41807\n\nSeat: -\nRuntime: -\nModel: -\nLand-Path: -`);
  });

  test('expired, released, absent or unreadable leases refuse without writes', () => {
    const { repo, headSha } = setupPrRepo(41808);
    const root = mkTemp('dl-invalid-lease-');
    const path = join(root, 'lease.json');
    const hqDeps: HqDeps = { config: { hostName: 'new-hq', standby: '' }, hostPath: join(root, 'host'),
      localPath: join(root, 'local.json'), store: fileLeaseStore(path, () => 2000), now: () => 2000, log: () => {} };
    const calls: string[] = [];
    const gh = (_repo: string, args: readonly string[]) => {
      calls.push(args.join(' '));
      return { ok: true, status: 0, stdout: '', stderr: '' };
    };
    for (const text of [null, '{', JSON.stringify({ holder: 'new-hq', generation: 2, renewedAt: 100, ttlSeconds: 100 }),
      JSON.stringify({ holder: 'new-hq', generation: 2, renewedAt: 0, ttlSeconds: 1500 })]) {
      if (text === null) rmSync(path, { force: true }); else writeFileSync(path, text);
      const result = executeDirectLandGitFirst({ repo, pr: 41808, expectedHead: headSha, snapshotRow: null, gh, hqDeps });
      expect(result.outcome).toBe('refused');
      if (!result.ok) expect(result.reason).toBe('Direct landing requires a valid headquarters lease.');
    }
    expect(calls).toEqual([]);
  });

  test('lease transfer after ready stops before merge', () => {
    const { repo, headSha } = setupPrRepo(41809);
    const hqDeps = holderDeps();
    const calls: string[] = [];
    const result = executeDirectLandGitFirst({ repo, pr: 41809, expectedHead: headSha, hqDeps, readyIfDraft: true,
      snapshotRow: { number: 41809, headRefOid: headSha, baseRefName: 'main', isDraft: true, files: [] },
      gh: (_repo, args) => {
        calls.push(args.join(' '));
        hqDeps.store!.cas(hqDeps.store!.read().raw, JSON.stringify({ holder: 'other-hq', generation: 3, renewedAt: 100, ttlSeconds: 1500 }));
        return { ok: true, status: 0, stdout: '', stderr: '' };
      } });
    expect(result.outcome).toBe('refused');
    if (!result.ok) expect(result.reason).toBe('Direct landing must run on lease holder other-hq.');
    expect(calls).toEqual(['pr ready 41809']);
  });

  test('repeated and concurrent requests report only one landing when the merge service rejects an already merged PR', async () => {
    const root = mkTemp('dl-concurrent-');
    const leasePath = join(root, 'lease.json');
    const mergedPath = join(root, 'merged');
    writeFileSync(leasePath, JSON.stringify({ holder: 'new-hq', generation: 2, renewedAt: 100, ttlSeconds: 1500 }));
    const directUrl = new URL('./direct-land-git.ts', import.meta.url).href;
    const leaseUrl = new URL('../hq/lease.ts', import.meta.url).href;
    const program = `
      import { executeDirectLandGitFirst } from ${JSON.stringify(directUrl)};
      import { fileLeaseStore } from ${JSON.stringify(leaseUrl)};
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const root = process.env.TEST_ROOT, id = process.env.TEST_ID;
      const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const git = (_repo, args) => ({ ok: true, status: 0, stderr: '', stdout:
        args[0] === 'ls-remote' ? head + '\\trefs/pull/41810/head\\n' :
        args[0] === 'rev-parse' || args[0] === 'merge-base' ? 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\n' :
        args[0] === 'diff' ? 'feature.ts\\n' : '' });
      const gh = () => {
        try { writeFileSync(join(root, 'merged'), 'merged', { flag: 'wx' });
          return { ok: true, status: 0, stdout: 'merged', stderr: '' };
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          return { ok: false, status: 1, stdout: '', stderr: 'already merged' };
        }
      };
      const hqDeps = { config: { hostName: 'new-hq', standby: '' }, hostPath: join(root, id + '.host'),
        localPath: join(root, id + '.json'), store: fileLeaseStore(join(root, 'lease.json'), () => 200), now: () => 200, log: () => {} };
      console.log(JSON.stringify(executeDirectLandGitFirst({ repo: root, pr: 41810, expectedHead: head, snapshotRow: null, git, gh, hqDeps }).outcome));
    `;
    const invoke = async (id: string): Promise<string> => {
      const child = Bun.spawn([process.execPath, '-e', program], { env: { ...process.env, TEST_ROOT: root, TEST_ID: id }, stdout: 'pipe', stderr: 'pipe' });
      const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ exit, err }).toEqual({ exit: 0, err: '' });
      return JSON.parse(out.trim()) as string;
    };
    const concurrent = await Promise.all([invoke('one'), invoke('two'), invoke('three')]);
    expect(concurrent.filter(outcome => outcome === 'landed')).toHaveLength(1);
    expect(concurrent.filter(outcome => outcome === 'failed')).toHaveLength(2);
    expect(await invoke('repeat')).toBe('failed');
    expect(readFileSync(mergedPath, 'utf8')).toBe('merged');
  });

  test('the existing direct-land graph stops before merge at each failed gate on the lease holder', async () => {
    const { repo, headSha } = setupPrRepo(41811);
    const hqDeps = holderDeps();
    const runtime = resolve(import.meta.dir, '../..');
    const graph = join(runtime, 'graphs/ops/direct-land.yaml');
    const oldGraph = join(mkTemp('dl-old-graph-'), 'direct-land.yaml');
    writeFileSync(oldGraph, oldFormText(readFileSync(graph, 'utf8'), graph));
    writeFileSync(join(oldGraph, '..', 'recipes.yaml'), readFileSync(join(runtime, 'graphs/ops/recipes.yaml')));
    const policy = loadOpsWorkPolicy();
    const guards = ['name-diff-base', 'fetch-main', 'base-main', 'stale-base-revert', 'shared-guard-reach', 'name-diff-main', 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 'hold-check', 'squash-message', 'go'];
    for (const graphFile of [graph, oldGraph]) for (const failing of [null, ...guards]) {
      const root = mkTemp('dl-graph-');
      const calls: string[] = [];
      const writes: string[] = [];
      const shell: ShellPort = async (_body, options) => {
        const node = String(options.env.OPS_NODE);
        calls.push(node);
        if (node === 'merge') {
          const result = executeDirectLandGitFirst({ repo, pr: 41811, expectedHead: headSha, snapshotRow: null, hqDeps,
            gh: (_repo, args) => { writes.push(args.join(' ')); return { ok: true, status: 0, stdout: 'merged', stderr: '' }; } });
          return { rc: result.ok ? 0 : 1, stdout: '', stderr: '', timedOut: false };
        }
        return { rc: node === failing ? 1 : node === 'batch-receipt' ? 3 : 0, stdout: '', stderr: '', timedOut: false };
      };
      const deps = { root, runBash: async (_body: string, options: { env?: NodeJS.ProcessEnv }) => {
        const env = { ...process.env, ...options.env, ELANOUS_ACTOR: 'OP' };
        const { ctx, doc } = readStepContext(env);
        const result = await runOpsStep(ctx, doc, { shell, policy, header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-01T05:00:00Z'),
          vars: { stateRoot: root, seatState: join(root, 'seat-state'), runtime }, raise: () => 'opened', pidAlive: () => true });
        return { stdout: `${JSON.stringify(result)}\n`, stderr: '', exitCode: 0 };
      } } as never;
      const result = await runGraph(graphFile, { quiet: true, input: { pr: '41811', head: headSha, reason: 'test', extra: '/tmp/test' }, deps });
      if (failing === null) {
        expect(result.status).toBe('done');
        expect(calls).toEqual(['name-diff-base', 'fetch-main', 'base-main', 'stale-base-revert', 'shared-guard-reach', 'name-diff-main', 'batch-receipt', 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 'hold-check', 'squash-message', 'go', 'merge', 'post-fetch']);
        expect(writes).toEqual([`pr merge 41811 --squash --match-head-commit ${headSha} --body feat: add pr 41811\n\nPR: #41811\n\nSeat: -\nRuntime: -\nModel: -\nLand-Path: -`]);
      } else {
        expect(result.status).toBe('failed');
        expect(calls).toContain(failing);
        expect(calls).not.toContain('merge');
        expect(writes).toEqual([]);
      }
    }
  }, 30000);

  test('head and base gates refuse before any merge write', () => {
    const { repo, headSha } = setupPrRepo(41806);
    const writes: string[] = [];
    const gh = (_repo: string, args: readonly string[]) => {
      writes.push(args.join(' '));
      return { ok: true, status: 0, stdout: 'ok\n', stderr: '' };
    };
    const hqDeps = holderDeps();
    const wrongHead = executeDirectLandGitFirst({ repo, pr: 41806, expectedHead: 'f'.repeat(40), snapshotRow: null, gh, hqDeps });
    const wrongBase = executeDirectLandGitFirst({ repo, pr: 41806, expectedHead: headSha, hqDeps,
      snapshotRow: { number: 41806, headRefOid: headSha, baseRefName: 'release/0.4', files: [] }, gh });
    expect(wrongHead.outcome).toBe('refused');
    expect(wrongBase.outcome).toBe('refused');
    expect(writes).toEqual([]);
  });
});

describe('GH-BUDGET-DIRECT-LAND-GIT', () => {
  test('done criterion: direct land succeeds under GraphQL read exhaustion with <= 2 gh calls (1 merge, 0 reads)', () => {
    const { repo, mainSha, headSha } = setupPrRepo(41801);
    const stateRoot = mkTemp('dl-state-');
    const seenGh: string[][] = [];

    const res = executeDirectLandGitFirst({
      repo,
      pr: 41801,
      expectedHead: headSha,
      hqDeps: holderDeps(),
      stateRoot,
      snapshotRow: null,
      gh: (_r, args) => {
        seenGh.push([...args]);
        // Simulate total GraphQL read exhaustion (HTTP 403/409); only write `pr merge` / `pr ready` succeeds.
        if (args[0] === 'pr' && (args[1] === 'view' || args[1] === 'diff' || args[1] === 'list')) {
          return { ok: false, status: 1, stdout: '', stderr: 'GraphQL: API rate limit already exceeded (HTTP 403)' };
        }
        if (args[0] === 'pr' && args[1] === 'merge') {
          return { ok: true, status: 0, stdout: 'Merged #41801\n', stderr: '' };
        }
        return { ok: false, status: 1, stdout: '', stderr: `unexpected gh call: ${args.join(' ')}` };
      },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.outcome).toBe('landed');
    expect(res.head).toBe(headSha);
    expect(res.mainSha).toBe(mainSha);
    expect(res.mergeBase).toBe(mainSha);
    expect(res.base).toBe('main');
    expect(res.baseSource).toBe('git-merge-base');
    expect(res.diffFiles).toEqual(['feature.ts']);
    expect(res.ghCalls).toBe(1);
    expect(res.ghCalls).toBeLessThanOrEqual(2);
    expect(seenGh).toEqual([['pr', 'merge', '41801', '--squash', '--match-head-commit', headSha, '--body', 'feat: add pr 41801\n\nPR: #41801\n\nSeat: -\nRuntime: -\nModel: -\nLand-Path: -']]);

    // Draft PR path: ready + merge = 2 gh calls (still <= 2).
    const draftSeen: string[][] = [];
    const draftRes = executeDirectLandGitFirst({
      repo,
      pr: 41801,
      expectedHead: headSha,
      hqDeps: holderDeps(),
      stateRoot,
      readyIfDraft: true,
      snapshotRow: { number: 41801, headRefOid: headSha, baseRefName: 'main', isDraft: true, files: [{ path: 'feature.ts' }] },
      gh: (_r, args) => {
        draftSeen.push([...args]);
        return { ok: true, status: 0, stdout: 'ok\n', stderr: '' };
      },
    });
    expect(draftRes.ok).toBe(true);
    expect(draftRes.ghCalls).toBe(2);
    expect(draftSeen.map(a => `${a[0]} ${a[1]}`)).toEqual(['pr ready', 'pr merge']);
  });

  test('never proceeds with empty values on gh quota error; records gh 한도 waiting incident', () => {
    const { repo, headSha } = setupPrRepo(41802);
    const stateRoot = mkTemp('dl-quota-');
    const fixedNow = () => new Date('2026-12-01T11:00:00.000Z');

    const r409 = executeDirectLandGitFirst({
      repo,
      pr: 41802,
      expectedHead: headSha,
      hqDeps: holderDeps(),
      stateRoot,
      now: fixedNow,
      snapshotRow: null,
      gh: () => ({ ok: false, status: 1, stdout: '', stderr: 'HTTP 409: GraphQL API rate limit already exceeded' }),
    });
    expect(r409.ok).toBe(false);
    if (r409.ok) return;
    expect(r409.outcome).toBe('gh-quota-wait');
    expect(r409.reason).toContain('gh 한도');
    expect(r409.reason).not.toContain('REFUSE base=');
    expect(r409.incident?.key).toBe('direct-land-gh-quota:41802');

    const rGov = executeDirectLandGitFirst({
      repo,
      pr: 41802,
      expectedHead: headSha,
      hqDeps: holderDeps(),
      stateRoot,
      now: fixedNow,
      snapshotRow: null,
      gh: () => ({ ok: false, status: GOVERNOR_EXIT, stdout: '', stderr: '[gh-governor] SKIPPED pr merge · GitHub cooldown' }),
    });
    expect(rGov.ok).toBe(false);
    if (!rGov.ok) {
      expect(rGov.outcome).toBe('gh-quota-wait');
      expect(rGov.reason).toContain('gh 한도');
    }

    const ledgerLines = readFileSync(directLandQuotaIncidentPath(stateRoot), 'utf8').trim().split('\n').map(l => JSON.parse(l) as DirectLandQuotaIncident);
    expect(ledgerLines.length).toBe(2);
    expect(ledgerLines.every(i => i.outcome === 'gh-quota-wait' && i.reason.includes('gh 한도'))).toBe(true);

    expect(classifyGhQuotaFailure(1, '', 'HTTP 400: GraphQL rate limit quota exceeded').isQuota).toBe(true);
    expect(classifyGhQuotaFailure(1, '', 'merge conflict on branch').isQuota).toBe(false);
  });

  test('PREFLIGHT-FETCH-LOCK: one «cannot lock ref» is retried; a persistent lock is requeue, never refused', () => {
    const { repo, headSha } = setupPrRepo(44755);
    let locks = 1;
    const git = (cwd: string, args: readonly string[], timeoutMs: number) => {
      if (args[0] === 'fetch' && locks > 0) {
        locks -= 1;
        return { ok: false, status: 1, stdout: '', stderr: "error: cannot lock ref 'refs/remotes/origin/main': is at abc" };
      }
      return defaultDirectLandGit(cwd, args, timeoutMs);
    };
    const once = readPrMetaViaGit({ repo, pr: 44755, expectedHead: headSha, snapshotRow: null, git });
    expect(once.ok).toBe(true);
    expect(locks).toBe(0);

    const stuck = (_cwd: string, args: readonly string[]) => args[0] === 'fetch'
      ? { ok: false, status: 1, stdout: '', stderr: "error: cannot lock ref 'refs/remotes/origin/main'" }
      : { ok: true, status: 0, stdout: `${headSha}\trefs/pull/44755/head\n`, stderr: '' };
    const held = readPrMetaViaGit({ repo, pr: 44755, expectedHead: headSha, snapshotRow: null, git: stuck });
    expect(held.ok).toBe(false);
    if (!held.ok) {
      expect(held.hold).toBe(true);
      expect(held.code).toBe('fetch-failed');
    }
    const land = executeDirectLandGitFirst({
      repo, pr: 44755, expectedHead: headSha, snapshotRow: null, git: stuck, hqDeps: holderDeps(),
    });
    expect(land.ok).toBe(false);
    if (!land.ok) expect(land.outcome).toBe('requeue');
  });

  test('fail-closed on non-main base and head mismatch with 0 gh calls', () => {
    const { repo, headSha } = setupPrRepo(41803);
    const badBase = readPrMetaViaGit({
      repo,
      pr: 41803,
      expectedHead: headSha,
      snapshotRow: { number: 41803, headRefOid: headSha, baseRefName: 'release/0.4', files: [] },
    });
    expect(badBase.ok).toBe(false);
    if (!badBase.ok) {
      expect(badBase.code).toBe('base-not-main');
      expect(badBase.why).toContain('REFUSE base=release/0.4');
      expect(badBase.ghCalls).toBe(0);
    }

    const mismatch = readPrMetaViaGit({
      repo,
      pr: 41803,
      expectedHead: 'f'.repeat(40),
      snapshotRow: null,
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.code).toBe('head-mismatch');
      expect(mismatch.head).toBe(headSha);
      expect(mismatch.why).toContain(headSha);
      expect(mismatch.ghCalls).toBe(0);
    }
  });

  test('gh-governor reserves dedicated global headroom for land lanes (including direct-land actors)', () => {
    const shippedText = readFileSync(ghGovernorPolicyPath(), 'utf8');
    const shipped = parseGhGovernorPolicy(shippedText);
    expect(shipped.budget.landLaneReservePerHour).toBe(1000);
    expect(laneOf(shipped, governorActor({ ELANOUS_ACTOR: 'direct-land' }, '/tmp'))?.name).toBe('op-land-chain');
    expect(laneOf(shipped, governorActor({ ELANOUS_ACTOR: 'op-direct-land' }, '/tmp'))?.name).toBe('op-land-chain');
    expect(laneOf(shipped, 'graph:direct-land/run-42')?.name).toBe('op-land-chain');

    // Scale policy: global=10, land_lane_reserve=4 → non-lane seats stop at 6, land lanes still get all 4 reserved calls.
    const scaled = parseGhGovernorPolicy(
      shippedText
        .replace('graphql_global_per_hour: 4000', 'graphql_global_per_hour: 10')
        .replace('land_lane_reserve_per_hour: 1000', 'land_lane_reserve_per_hour: 4'),
    );
    const stateRoot = mkTemp('dl-gov-');
    let t = Date.parse('2026-12-01T11:00:00.000Z');
    const now = () => (t += 1000);
    const seatDeps = (seat: string, actor?: string): GovernorDeps => ({ stateRoot, now, seat, ...(actor ? { actor } : {}), policy: scaled });

    // Non-lane seats consume 6 GraphQL reads (nonLaneCap = 10 - 4 = 6).
    const nonLaneCap = 6; // 출처: #41508 — scaled fixture global(10) - reserve(4).
    for (let i = 0; i < nonLaneCap; i++) {
      const r = governGhRun(seatDeps(`SEAT${i}`), ['pr', 'view', String(i + 1)], () => okGh('{}'));
      expect(r.status).toBe(0);
    }
    // 7th non-lane read is refused to protect the land lane reserve.
    const refusedSeat = governGhRun(seatDeps('SEAT9'), ['pr', 'view', '99'], () => okGh('{}'));
    expect(refusedSeat.status).toBe(GOVERNOR_EXIT);
    expect(refusedSeat.refused).toBe('budget');
    expect(refusedSeat.stderr.toString('utf8')).toContain('non-land GraphQL budget 6/6 (land-lane reserve 4/h)');

    // Land lanes (direct-land + land-graph) still pass all 4 reserved calls.
    const landActors = ['graph:direct-land/r1', 'actor:op-land-chain', 'graph:land-graph/r1', 'actor:direct-land'];
    for (const actor of landActors) {
      const r = governGhRun(seatDeps('OP', actor), ['pr', 'view', '41801'], () => okGh('{}'));
      expect(r.status).toBe(0);
    }
  });

  test('self review requires PR metadata even with a pull ref, then reads the confirmed diff locally', async () => {
    const { repo, headSha } = setupPrRepo(41804);
    const stateRoot = mkTemp('dl-self-review-state-');
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    const ghCalls: string[][] = [];
    let metadataAvailable = false;
    const reviewedInputs: Array<{ prDiff: string; phaseIntent: string }> = [];

    const deps: SelfReviewCliDeps = {
      reviewRepositoryPath: repo,
      gh: (args) => {
        ghCalls.push([...args]);
        if (metadataAvailable && args.at(-1)?.includes('headRefOid')) return { status: 0, stderr: '',
          stdout: JSON.stringify({ headRefOid: headSha, headRefName: 'feat/pr-41804', isCrossRepository: false, ...fixtureSource }) };
        return { status: 1, stdout: '', stderr: 'GraphQL: API rate limit already exceeded (HTTP 403)' };
      },
      git: (args, timeoutMs) => {
        if (args[0] === 'ls-remote') args = ['ls-remote', 'origin', ...args.slice(2)];
        const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: timeoutMs });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      },
      reviewPullRequest: async (input, llm) => {
        reviewedInputs.push({ prDiff: input.prDiff, phaseIntent: input.phaseIntent });
        await llm('prompt');
        return {
          reviewed: true,
          verdict: 'pass',
          mustFix: [],
          shouldFix: [],
        };
      },
      renderReview: (r) => `${r.verdict}`,
      makeApiLlm: (model, options) => async () => {
        options?.onResolved?.('fake-api', model);
        return 'VERDICT: PASS\n';
      },
      makeAcpLlm: (o) => async () => {
        o.onResolved?.(`acp:${o.backend}`, o.model ?? o.backend);
        return 'VERDICT: PASS\n';
      },
      registerSink: async () => {},
      log: () => {},
      info: () => {},
      error: () => {},
      print: () => {},
      now: () => Date.parse('2026-12-01T11:10:00.000Z'),
      envModel: () => 'test-model',
      lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
    };

    try {
      const missing = await runSelfReviewCliCommand(['41804'], { model: 'test-model', json: true, noContextPack: true, reviewerMix: null }, deps);
      expect(missing.results[0]).toMatchObject({ reviewed: false, retryable: true });
      expect(reviewedInputs).toHaveLength(0);
      metadataAvailable = true;
      ghCalls.length = 0;
      const out = await runSelfReviewCliCommand(['41804'], { model: 'test-model', json: true, noContextPack: true, reviewerMix: null }, deps);
      expect(out.failed).toBe(0);
      expect(out.results.length).toBe(1);
      expect(out.results[0]).toMatchObject({
        reviewed: true,
        headCommit: headSha,
        diffSource: 'sha-pinned',
      });
      expect(reviewedInputs.length).toBe(1);
      expect(reviewedInputs[0]!.prDiff).toContain('feature.ts');
      expect(reviewedInputs[0]!.prDiff).toContain('export const prId = 41804;');
      // Only the head needs metadata. The diff stays local.
      expect(ghCalls.some(a => a[0] === 'pr' && a[1] === 'diff')).toBe(false);
      expect(ghCalls.some(a => a.at(-1)?.includes('headRefOid'))).toBe(true);
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
    }
  });
});

describe('DIRECT-LAND-GRAPH-UNIFY in-lock recheck (review #45166 r3)', () => {
  const head = 'b'.repeat(40); const guardMain = 'c'.repeat(40); const now = 'd'.repeat(40);
  /** The PR renamed src/a.ts → src/b.ts · main (guard → now) changed src/a.ts. */
  const git = (_repo: string, args: readonly string[]) => {
    const ok = (stdout: string) => ({ ok: true, status: 0, stdout, stderr: '' });
    if (args[0] === 'ls-remote') return ok(`${head}\trefs/pull/7/head\n`);
    if (args[0] === 'rev-parse') return ok(`${now}\n`);
    if (args[0] === 'merge-base') return ok(`${guardMain}\n`);
    if (args[0] === 'diff' && args.includes(`${guardMain}..${now}`)) return ok('src/a.ts\n');
    if (args[0] === 'diff') return ok(args.includes('--no-renames') ? 'src/a.ts\nsrc/b.ts\n' : 'src/b.ts\n');
    return ok('');
  };
  test('main touching the old path of a file the PR renamed is a move on its files → reguard (no merge write)', () => {
    const writes: string[] = [];
    const r = executeDirectLandGitFirst({ repo: '/x', pr: 7, expectedHead: head, snapshotRow: null, git, guardMain, visit: 1, reguardMax: 2,
      gh: (_r, a) => { writes.push(a.join(' ')); return { ok: true, status: 0, stdout: '', stderr: '' }; } });
    expect(r).toMatchObject({ ok: false, outcome: 'reguard', movedFiles: ['src/a.ts'] });
    expect(writes).toEqual([]);
  });
  test('land.reguard_max is bounded by the graph: a policy above the merge node\'s max_visits − 1 never reaches the runner budget', () => {
    const root = mkTemp('dl-reguard-');
    const repo = resolve(import.meta.dir, '../..');
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true }); mkdirSync(join(root, 'graphs', 'ops'), { recursive: true });
    const policy = readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8');
    writeFileSync(join(root, 'graphs/policies/land-train.yaml'), policy.replace(/^  reguard_max: \d+$/mu, '  reguard_max: 9'));
    writeFileSync(join(root, 'graphs/ops/direct-land.yaml'), oldFormText(readFileSync(join(repo, 'graphs/ops/direct-land.yaml'), 'utf8'), join(repo, 'graphs/ops/direct-land.yaml')));
    expect(landReguardMax(repo)).toBe(2);
    expect(landReguardMax(root)).toBe(5);
  });
});
