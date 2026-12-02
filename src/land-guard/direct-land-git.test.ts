import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyGhQuotaFailure,
  directLandQuotaIncidentPath,
  executeDirectLandGitFirst,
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

function setupPrRepo(pr: number): { remote: string; repo: string; mainSha: string; headSha: string } {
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
  const mainSha = git(work, ['rev-parse', 'HEAD']);

  git(work, ['checkout', '-q', '-b', `feat/pr-${pr}`, 'origin/main']);
  writeFileSync(join(work, 'feature.ts'), `export const prId = ${pr};\n`);
  git(work, ['add', 'feature.ts']);
  git(work, ['commit', '-q', '-m', `feat: add pr ${pr}`]);
  const headSha = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', '-q', 'origin', `HEAD:refs/heads/feat/pr-${pr}`, `HEAD:refs/pull/${pr}/head`]);

  git(root, ['clone', remote, repo]);
  git(repo, ['fetch', '-q', 'origin', 'main']);
  return { remote, repo, mainSha, headSha };
}

const okGh = (out = ''): RawGhRun => ({ status: 0, stdout: Buffer.from(out), stderr: Buffer.alloc(0) });

describe('GH-BUDGET-DIRECT-LAND-GIT', () => {
  test('done criterion: direct land succeeds under GraphQL read exhaustion with <= 2 gh calls (1 merge, 0 reads)', () => {
    const { repo, mainSha, headSha } = setupPrRepo(41801);
    const stateRoot = mkTemp('dl-state-');
    const seenGh: string[][] = [];

    const res = executeDirectLandGitFirst({
      repo,
      pr: 41801,
      expectedHead: headSha,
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
    expect(seenGh).toEqual([['pr', 'merge', '41801', '--squash', '--match-head-commit', headSha]]);

    // Draft PR path: ready + merge = 2 gh calls (still <= 2).
    const draftSeen: string[][] = [];
    const draftRes = executeDirectLandGitFirst({
      repo,
      pr: 41801,
      expectedHead: headSha,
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

  test('self review reads PR head, merge-base, and diff from git with 0 gh pr diff calls when GraphQL is exhausted', async () => {
    const { repo, headSha } = setupPrRepo(41804);
    const stateRoot = mkTemp('dl-self-review-state-');
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    const ghCalls: string[][] = [];
    const reviewedInputs: Array<{ prDiff: string; phaseIntent: string }> = [];

    const deps: SelfReviewCliDeps = {
      reviewRepositoryPath: repo,
      gh: (args) => {
        ghCalls.push([...args]);
        return { status: 1, stdout: '', stderr: 'GraphQL: API rate limit already exceeded (HTTP 403)' };
      },
      git: (args, timeoutMs) => {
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
      // Zero `gh pr diff` calls and zero `gh pr view --json headRefOid` calls!
      expect(ghCalls.some(a => a[0] === 'pr' && a[1] === 'diff')).toBe(false);
      expect(ghCalls.some(a => a.includes('headRefOid'))).toBe(false);
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
    }
  });
});
