import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isPrStillOpenWithLsRemoteFallback,
  parseLsRemoteRefs,
  resolvePrViaLsRemote,
  resolveSmartMergePrTarget,
} from './pr-ref-resolve.js';
import { readRepairRows, type RepairPolicy } from './repair-lane.js';
import { repairRun } from '../../land-graph/repair-run.js';

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) {
    const d = temps.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setupRemoteAndMirror(): { remote: string; work: string; mirror: string; mainSha: string } {
  const root = mkTemp('sm-ref-resolve-');
  const remote = join(root, 'remote.git');
  const work = join(root, 'work');
  const mirror = join(root, 'mirror.git');
  mkdirSync(remote, { recursive: true });
  git(remote, ['init', '--bare', '-b', 'main']);

  git(root, ['clone', remote, work]);
  git(work, ['config', 'user.email', 'test@example.com']);
  git(work, ['config', 'user.name', 'Test User']);
  writeFileSync(join(work, 'README.md'), 'init\n');
  git(work, ['add', 'README.md']);
  git(work, ['commit', '-m', 'init']);
  git(work, ['push', '-u', 'origin', 'main']);
  const mainSha = git(work, ['rev-parse', 'HEAD']);

  git(root, ['clone', '--bare', remote, mirror]);
  git(mirror, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
  git(mirror, ['fetch', '-q', 'origin']);
  return { remote, work, mirror, mainSha };
}

function addOpenPr(work: string, pr: number, branch: string, fileName: string): string {
  git(work, ['checkout', '-q', '-B', branch, 'origin/main']);
  writeFileSync(join(work, fileName), `change for pr ${pr}\n`);
  git(work, ['add', fileName]);
  git(work, ['commit', '-q', '-m', `feat: change for ${pr}`]);
  const head = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`, `HEAD:refs/pull/${pr}/head`]);
  return head;
}

const basePolicy: RepairPolicy = {
  refusalsMin: 1, // 출처: #41481 — minimal test fixture policy.
  refusalsMinByClass: {},
  windowH: 24, // 출처: #41481 — minimal test fixture policy.
  staleBehind: 2, // 출처: #41481 — minimal test fixture policy.
  perTickMax: 16, // 출처: #41481 — minimal test fixture policy.
  parallel: 1, // 출처: #41481 — minimal test fixture policy.
  maxFailures: 3, // 출처: #41481 — minimal test fixture policy.
  reworkOwnerFallback: 'DSP',
  landWaitAlarmPerCap: 2, // 출처: #41481 — minimal test fixture policy.
  focusedRoute: 'test',
  takeMain: [],
  mainDeletionWins: [],
  mainWinsKeys: {},
  generators: [],
  fix: [],
};

describe('SMART-MERGE-SNAPSHOT-MISS pr-ref-resolve', () => {
  test('resolves 16/16 open PRs without --branch when 14 are missing from snapshot', () => {
    const { work, mirror } = setupRemoteAndMirror();
    const stateRoot = mkTemp('sm-state-');
    const prs: Array<{ pr: number; branch: string; head: string }> = [];
    const totalPrs = 16; // 출처: #41481 — matches 16-PR triage cohort (14 missing + 2 present).
    for (let i = 1; i <= totalPrs; i++) {
      const pr = 41000 + i;
      const branch = `feat/cohort-pr-${i}`;
      const head = addOpenPr(work, pr, branch, `f-${i}.txt`);
      prs.push({ pr, branch, head });
    }
    git(mirror, ['fetch', '-q', 'origin', 'main']);

    // Only PR #41001 and #41002 are in the snapshot; the remaining 14 simulate snapshot miss.
    const inSnapshot = new Map(prs.slice(0, 2).map(p => [p.pr, p]));
    let resolvedViaSnapshot = 0;
    let resolvedViaLsRemote = 0;
    let failed = 0;

    for (const p of prs) {
      const res = resolveSmartMergePrTarget({
        repo: mirror,
        pr: p.pr,
        stateRoot,
        caller: 'eln-land-smart-merge',
        snapshotLookup: () => {
          const hit = inSnapshot.get(p.pr);
          return hit ? { head: hit.head, headRef: hit.branch, state: 'OPEN' } : null;
        },
      });
      if (!res.ok) {
        failed++;
        continue;
      }
      expect(res.head).toBe(p.head);
      expect(res.branch).toBe(p.branch);
      expect(res.state).toBe('OPEN');
      if (res.source === 'snapshot') resolvedViaSnapshot++;
      if (res.source === 'git-ls-remote') {
        resolvedViaLsRemote++;
        expect(res.fallbackWhy).toBe('snapshot-miss');
      }
    }

    expect(failed).toBe(0);
    expect(resolvedViaSnapshot).toBe(2);
    expect(resolvedViaLsRemote).toBe(14);
    expect(readRepairRows(stateRoot)).toEqual([]);
  }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — 16-PR real git fixture + ls-remote calls under loaded build host

  test('uses 3-ref fast path when staleHint supplies matching branch and falls back if hint is stale', () => {
    const shaA = 'a'.repeat(40);
    const shaB = 'b'.repeat(40);
    const shaMain = '0'.repeat(40);
    const calls: string[][] = [];
    const runner = (_repo: string, args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === 'ls-remote' && args.includes('refs/heads/feat/renamed-new')) {
        return { ok: true, status: 0, stdout: `${shaA}\trefs/pull/501/head\n${shaA}\trefs/heads/feat/renamed-new\n${shaMain}\trefs/heads/main\n`, stderr: '' };
      }
      if (args[0] === 'ls-remote' && args.includes('refs/heads/feat/old-name')) {
        return { ok: true, status: 0, stdout: `${shaB}\trefs/pull/502/head\n${shaMain}\trefs/heads/main\n`, stderr: '' };
      }
      if (args[0] === 'ls-remote' && args.includes('refs/heads/*')) {
        return { ok: true, status: 0, stdout: `${shaB}\trefs/pull/502/head\n${shaB}\trefs/heads/feat/actual-name\n${shaMain}\trefs/heads/main\n`, stderr: '' };
      }
      return { ok: false, status: 1, stdout: '', stderr: '' };
    };

    const fastHit = resolvePrViaLsRemote('/repo', 501, { hintBranch: 'feat/renamed-new', git: runner });
    expect(fastHit).toEqual({ ok: true, pr: 501, head: shaA, branch: 'feat/renamed-new', state: 'OPEN', source: 'git-ls-remote' });
    expect(calls.some(c => c.includes('refs/heads/*'))).toBe(false);

    calls.length = 0;
    const staleHintFallback = resolvePrViaLsRemote('/repo', 502, { hintBranch: 'feat/old-name', git: runner });
    expect(staleHintFallback).toEqual({ ok: true, pr: 502, head: shaB, branch: 'feat/actual-name', state: 'OPEN', source: 'git-ls-remote' });
    expect(calls.some(c => c.includes('refs/heads/*'))).toBe(true);
  });

  test('fails closed on absent ref, fork/deleted branch, ambiguity, already-merged, and records every failure to repair ledger', () => {
    const stateRoot = mkTemp('sm-fail-ledger-');
    const fixedNow = () => new Date('2026-12-01T10:00:00.000Z');
    const sha1 = '1'.repeat(40);
    const sha2 = '2'.repeat(40);
    const sha3 = '3'.repeat(40);
    const shaMain = '9'.repeat(40);

    // 1. PR ref absent
    const rAbsent = resolveSmartMergePrTarget({
      repo: '/repo', pr: 601, stateRoot, now: fixedNow, caller: 'eln-land-smart-merge',
      snapshotLookup: () => null,
      lsRemote: (pr) => resolvePrViaLsRemote('/repo', pr, {
        git: () => ({ ok: true, status: 0, stdout: `${shaMain}\trefs/heads/main\n`, stderr: '' }),
      }),
    });
    expect(rAbsent.ok).toBe(false);
    if (!rAbsent.ok) expect(rAbsent.reason).toBe('pr-ref-absent');

    // 2. Fork / deleted branch (0 matching refs/heads/*)
    const rNoBranch = resolveSmartMergePrTarget({
      repo: '/repo', pr: 602, stateRoot, now: fixedNow, caller: 'eln-land-smart-merge',
      snapshotLookup: () => null,
      lsRemote: (pr) => resolvePrViaLsRemote('/repo', pr, {
        git: (_r, args) => args[0] === 'ls-remote'
          ? { ok: true, status: 0, stdout: `${sha1}\trefs/pull/602/head\n${shaMain}\trefs/heads/main\n`, stderr: '' }
          : { ok: false, status: 1, stdout: '', stderr: '' },
      }),
    });
    expect(rNoBranch.ok).toBe(false);
    if (!rNoBranch.ok) expect(rNoBranch.reason).toBe('no-matching-branch');

    // 3. Ambiguous branches without hint (and disambiguated with hint)
    const ambigGit = (_r: string, args: readonly string[]) => args[0] === 'ls-remote'
      ? { ok: true, status: 0, stdout: `${sha2}\trefs/pull/603/head\n${sha2}\trefs/heads/feat/a\n${sha2}\trefs/heads/feat/b\n${shaMain}\trefs/heads/main\n`, stderr: '' }
      : { ok: false, status: 1, stdout: '', stderr: '' };
    const rAmbig = resolveSmartMergePrTarget({
      repo: '/repo', pr: 603, stateRoot, now: fixedNow, caller: 'eln-land-smart-merge',
      snapshotLookup: () => null,
      lsRemote: (pr, hint) => resolvePrViaLsRemote('/repo', pr, { hintBranch: hint, git: ambigGit }),
    });
    expect(rAmbig.ok).toBe(false);
    if (!rAmbig.ok) expect(rAmbig.reason).toBe('ambiguous-branch');

    const rDisambig = resolvePrViaLsRemote('/repo', 603, { hintBranch: 'feat/b', git: ambigGit });
    expect(rDisambig).toEqual({ ok: true, pr: 603, head: sha2, branch: 'feat/b', state: 'OPEN', source: 'git-ls-remote' });

    // 4. Squash-merged PR on origin/main
    const rMerged = resolveSmartMergePrTarget({
      repo: '/repo', pr: 604, stateRoot, now: fixedNow, caller: 'eln-land-smart-merge',
      snapshotLookup: () => null,
      lsRemote: (pr) => resolvePrViaLsRemote('/repo', pr, {
        git: (_r, args) => {
          if (args[0] === 'ls-remote') return { ok: true, status: 0, stdout: `${sha3}\trefs/pull/604/head\n${sha3}\trefs/heads/feat/old\n`, stderr: '' };
          if (args[0] === 'log') return { ok: true, status: 0, stdout: `${shaMain}\tfeat: landed something (#604)\n`, stderr: '' };
          return { ok: false, status: 1, stdout: '', stderr: '' };
        },
      }),
    });
    expect(rMerged.ok).toBe(false);
    if (!rMerged.ok) {
      expect(rMerged.reason).toBe('already-merged');
      expect(rMerged.state).toBe('MERGED');
    }

    // 5. git ls-remote network/auth error
    const rErr = resolveSmartMergePrTarget({
      repo: '/repo', pr: 605, stateRoot, now: fixedNow, caller: 'eln-land-smart-merge',
      snapshotLookup: () => null,
      lsRemote: (pr) => resolvePrViaLsRemote('/repo', pr, {
        git: () => ({ ok: false, status: 128, stdout: '', stderr: 'fatal: could not read from remote' }),
      }),
    });
    expect(rErr.ok).toBe(false);
    if (!rErr.ok) expect(rErr.reason).toBe('ls-remote-failed');

    // Verify ALL 5 failures were durably recorded in repair-lane.jsonl with distinct reasons.
    const rows = readRepairRows(stateRoot);
    expect(rows.length).toBe(5);
    expect(rows.map(r => r.pr)).toEqual([601, 602, 603, 604, 605]);
    expect(rows.every(r => r.result === 'failed')).toBe(true);
    expect(rows[0]!.why).toContain('pr-ref-absent');
    expect(rows[1]!.why).toContain('no-matching-branch');
    expect(rows[2]!.why).toContain('ambiguous-branch');
    expect(rows[3]!.why).toContain('already-merged');
    expect(rows[4]!.why).toContain('ls-remote-failed');
  });

  test('isPrStillOpenWithLsRemoteFallback prevents repair lane from dropping open PRs on snapshot miss', () => {
    const { work, mirror } = setupRemoteAndMirror();
    const stateRoot = mkTemp('sm-stillopen-');
    const head = addOpenPr(work, 41200, 'feat/still-open-live', 'open.txt');
    git(mirror, ['fetch', '-q', 'origin', 'main']);

    // Snapshot returns null (stale local-git-latest) → ls-remote confirms OPEN → true (0 ledger errors).
    const openOk = isPrStillOpenWithLsRemoteFallback({
      repo: mirror, pr: 41200, branch: 'feat/still-open-live', head, stateRoot,
      snapshotState: () => null,
    });
    expect(openOk).toBe(true);
    expect(readRepairRows(stateRoot)).toEqual([]);

    // Snapshot explicitly says MERGED → false immediately (no ls-remote).
    let lsRemoteCalled = false;
    const mergedFalse = isPrStillOpenWithLsRemoteFallback({
      repo: mirror, pr: 41200, branch: 'feat/still-open-live', head, stateRoot,
      snapshotState: () => 'MERGED',
      lsRemote: () => { lsRemoteCalled = true; return { ok: true, pr: 41200, head, branch: 'feat/still-open-live', state: 'OPEN', source: 'git-ls-remote' }; },
    });
    expect(mergedFalse).toBe(false);
    expect(lsRemoteCalled).toBe(false);

    // Snapshot returns null AND ls-remote fails → false + failure recorded in repair ledger.
    const failFalse = isPrStillOpenWithLsRemoteFallback({
      repo: mirror, pr: 41201, branch: 'feat/missing', head: '4'.repeat(40), stateRoot,
      snapshotState: () => null,
      lsRemote: () => ({ ok: false, pr: 41201, reason: 'ls-remote-failed', state: 'UNKNOWN', why: 'timeout' }),
    });
    expect(failFalse).toBe(false);
    const rows = readRepairRows(stateRoot);
    expect(rows.length).toBe(1);
    expect(rows[0]!.pr).toBe(41201);
    expect(rows[0]!.why).toContain('ls-remote-failed');
  });

  test('repairRun recovers open PRs missing headRef via resolveMissingBranch and logs unrecoverable misses', async () => {
    const stateRoot = mkTemp('sm-repair-run-');
    const headOk = 'a'.repeat(40);
    const headFail = 'b'.repeat(40);
    const repaired: number[] = [];

    const res = await repairRun({
      stateRoot,
      now: new Date('2026-12-01T10:30:00.000Z'),
      policy: basePolicy,
      incident: null,
      prs: [
        { number: 41301, head: headOk, base: 'main', draft: false, state: 'OPEN', title: 'recovered', author: 'DSP', files: [] },
        { number: 41302, head: headFail, base: 'main', draft: false, state: 'OPEN', title: 'unrecoverable', author: 'DSP', files: [] },
      ],
      behind: () => 5, // 출처: #41481 — exceeds staleBehind so both PRs qualify for repair.
      resolveMissingBranch: (pr) => pr.number === 41301
        ? { ok: true, pr: 41301, head: headOk, branch: 'feat/recovered-branch', state: 'OPEN', source: 'git-ls-remote' }
        : { ok: false, pr: 41302, head: headFail, reason: 'no-matching-branch', state: 'UNKNOWN', why: 'deleted remote branch' },
      repair: (t) => {
        repaired.push(t.pr);
        expect(t.branch).toBe('feat/recovered-branch');
        return { pr: t.pr, head: t.head, result: 'repaired', newHead: 'c'.repeat(40), why: 'merged main' };
      },
      post: () => {},
    });

    expect(repaired).toEqual([41301]);
    expect(res.targets.map(t => t.pr)).toEqual([41301]);
    const rows = readRepairRows(stateRoot);
    const failRow = rows.find(r => r.pr === 41302);
    const okRow = rows.find(r => r.pr === 41301);
    expect(failRow).toBeDefined();
    expect(failRow!.result).toBe('failed');
    expect(failRow!.why).toContain('no-matching-branch');
    expect(okRow).toBeDefined();
    expect(okRow!.result).toBe('repaired');
  });

  test('parseLsRemoteRefs excludes base branch and sorts matching heads deterministically', () => {
    const sha = 'd'.repeat(40);
    const parsed = parseLsRemoteRefs(
      [
        `${sha}\trefs/heads/main`,
        `${sha}\trefs/heads/feat/z`,
        `${sha}\trefs/heads/feat/a`,
        `${sha}\trefs/pull/777/head`,
      ].join('\n'),
      777,
    );
    expect(parsed.prHead).toBe(sha);
    expect(parsed.baseSha).toBe(sha);
    expect(parsed.headsBySha.get(sha)).toEqual(['feat/a', 'feat/z']);
  });
});

test('PULL-REF-STALE resolves the advanced branch and reports the mismatch', () => {
  const { work, mirror } = setupRemoteAndMirror();
  const old = addOpenPr(work, 46426, 'feature/stale', 'stale.txt');
  writeFileSync(join(work, 'stale.txt'), 'advanced\n');
  git(work, ['commit', '-am', 'advance']);
  const head = git(work, ['rev-parse', 'HEAD']);
  git(work, ['push', 'origin', 'HEAD:refs/heads/feature/stale']);
  git(mirror, ['fetch', 'origin', 'refs/heads/feature/stale']);
  const result = resolvePrViaLsRemote(mirror, 46426, { hintBranch: 'feature/stale' });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.head).toBe(head);
    expect(result.fallbackWhy).toBe(`pull-ref-stale ${old.slice(0, 12)} ≠ ${head.slice(0, 12)}`);
  }
});

test('PULL-REF-STALE refuses a rewound branch', () => {
  const { work, mirror, remote, mainSha } = setupRemoteAndMirror();
  addOpenPr(work, 46427, 'feature/rewound', 'rewound.txt');
  git(remote, ['update-ref', 'refs/heads/feature/rewound', mainSha]);
  git(mirror, ['fetch', 'origin', 'refs/pull/46427/head']);
  const result = resolvePrViaLsRemote(mirror, 46427, { hintBranch: 'feature/rewound' });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.why).toContain('pull-ref-diverged');
});
