import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveLandPrNow } from '../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from './index.js';
import {
  localGitLatestPath,
  readPrFromLocalLatest,
  type LocalGitLatestState,
  type LocalGitRunner,
  type OpenPrRecord,
  type SnapshotTarget,
} from './open-pr-snapshot.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const MAIN_SHA = '1'.repeat(40);
const PR_SHA = 'a'.repeat(40);
const FETCHED_SHA = 'b'.repeat(40);
const TARGET: SnapshotTarget = { slug: 'org/repo' };

function makeStateRoot(state: LocalGitLatestState): string {
  const dir = mkdtempSync(join(tmpdir(), 'gh-gov-missing-ref-'));
  temps.push(dir);
  const p = localGitLatestPath(dir, TARGET);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(state)}\n`, 'utf8');
  return dir;
}

function freshLocalState(over: Partial<LocalGitLatestState> = {}): LocalGitLatestState {
  return {
    v: 1,
    slug: TARGET.slug,
    repo: '/tmp/fake-repo.git',
    mainRef: 'refs/remotes/origin/main',
    mainSha: MAIN_SHA,
    prRefPrefix: 'refs/remotes/origin/pr',
    prHeads: { '40107': '9'.repeat(40) },
    lastOkAt: T0 - 5_000,
    lastTryAt: T0 - 5_000,
    lastError: null,
    lastFailure: null,
    lastRecovery: null,
    refreshes: 1,
    failures: 0,
    ...over,
  };
}

function snapPr(pr: number, over: Partial<OpenPrRecord> = {}): OpenPrRecord {
  return {
    number: pr,
    headRefOid: PR_SHA,
    headRefName: `hand-agy-1/cell-${pr}`,
    baseRefName: 'main',
    title: `feat: test pr #${pr}`,
    isDraft: false,
    state: 'OPEN',
    files: [{ path: 'src/a.ts' }],
    ...over,
  };
}

const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));

describe('SMART-MERGE-RESYNC-UNIFY missing-ref fallback (TC #261921)', () => {
  test('fresh local-git-latest + missing pr/<N> ref + fresh snapshot → on-demand fetch resolves head and changed files', () => {
    const stateRoot = makeStateRoot(freshLocalState());
    let fetched = false;
    const fetchedArgs: string[][] = [];
    const git: LocalGitRunner = (_repo, args) => {
      if (args[0] === 'fetch') {
        fetchedArgs.push([...args]);
        fetched = true;
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'rev-parse' && args[2] === 'refs/remotes/origin/pr/41305') {
        return fetched ? { status: 0, stdout: `${FETCHED_SHA}\n`, stderr: '' } : { status: 128, stdout: '', stderr: 'not found' };
      }
      if (args[0] === 'diff' && args[1] === '--name-only') {
        return { status: 0, stdout: 'src/kit/smart-merge/api.ts\nsrc/kit/gh-governor/open-pr-snapshot.ts\n', stderr: '' };
      }
      if (args[0] === 'merge-base') return { status: 1, stdout: '', stderr: '' };
      if (args[0] === 'log') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'cat-file') return { status: 1, stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const res = readPrFromLocalLatest(TARGET, 41305, {
      stateRoot,
      repo: '/tmp/fake-repo.git',
      now: () => T0,
      policy,
      git,
      snapshot: { fetchedAt: T0 - 2_000, prs: [snapPr(41305)] },
    });

    expect(fetchedArgs.length).toBe(1);
    expect(fetchedArgs[0]).toContain('+refs/pull/41305/head:refs/remotes/origin/pr/41305');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.landed).toBe(false);
      expect(res.pr?.headRefOid).toBe(FETCHED_SHA);
      expect(res.pr?.headRefName).toBe('hand-agy-1/cell-41305');
      expect(res.pr?.state).toBe('OPEN');
      expect(res.pr?.files.map((f) => f.path)).toEqual([
        'src/kit/gh-governor/open-pr-snapshot.ts',
        'src/kit/smart-merge/api.ts',
      ]);
    }
  });

  test('fresh local-git-latest + missing pr/<N> ref + fetch unavailable + fresh snapshot → resolves head/branch & stillOpen()===true via metadata fallback', () => {
    const stateRoot = makeStateRoot(freshLocalState());
    const git: LocalGitRunner = (_repo, args) => {
      if (args[0] === 'fetch') return { status: 128, stdout: '', stderr: 'offline' };
      if (args[0] === 'rev-parse') return { status: 128, stdout: '', stderr: 'missing' };
      if (args[0] === 'merge-base') return { status: 1, stdout: '', stderr: '' };
      if (args[0] === 'log') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'cat-file') return { status: 1, stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const direct = readPrFromLocalLatest(TARGET, 41305, {
      stateRoot,
      repo: '/tmp/fake-repo.git',
      now: () => T0,
      policy,
      git,
      snapshot: { fetchedAt: T0 - 2_000, prs: [snapPr(41305)] },
    });
    expect(direct.ok).toBe(true);
    if (direct.ok) {
      expect(direct.metadataFallback).toBe(true);
      expect(direct.landed).toBe(false);
      expect(direct.pr?.headRefOid).toBe(PR_SHA);
      expect(direct.pr?.headRefName).toBe('hand-agy-1/cell-41305');
      expect(direct.pr?.state).toBe('OPEN');
    }

    // Verify `resolveLandPrNow` (used by `eln land smart-merge <pr>` & `repair one` `stillOpen()`) resolves head, branch, and OPEN state
    const resolved = resolveLandPrNow(41305, {
      repo: { slug: TARGET.slug, root: '/tmp/fake-repo.git' },
      stateRoot,
      now: () => T0,
      policy,
      git,
      snapshot: { fetchedAt: T0 - 2_000, prs: [snapPr(41305)], source: 'fresh' },
    });
    expect(resolved).not.toBeNull();
    expect(resolved?.head).toBe(PR_SHA);
    expect(resolved?.headRef).toBe('hand-agy-1/cell-41305');
    expect(resolved?.state).toBe('OPEN');
  });

  test('stale or failed local-git-latest stays strictly fail-closed (never returns PR metadata)', () => {
    const staleRoot = makeStateRoot(freshLocalState({ lastOkAt: T0 - (policy.localGitLatest.staleMaxSec + 60) * 1000 }));
    const failedRoot = makeStateRoot(freshLocalState({ lastError: 'network down' }));
    const git: LocalGitRunner = () => ({ status: 0, stdout: '', stderr: '' });

    for (const root of [staleRoot, failedRoot]) {
      const r = readPrFromLocalLatest(TARGET, 41305, {
        stateRoot: root,
        repo: '/tmp/fake-repo.git',
        now: () => T0,
        policy,
        git,
        snapshot: { fetchedAt: T0 - 1_000, prs: [snapPr(41305)] },
      });
      expect(r.ok).toBe(false);

      const resolved = resolveLandPrNow(41305, {
        repo: { slug: TARGET.slug, root: '/tmp/fake-repo.git' },
        stateRoot: root,
        now: () => T0,
        policy,
        git,
        snapshot: { fetchedAt: T0 - 1_000, prs: [snapPr(41305)], source: 'fresh' },
      });
      expect(resolved).toBeNull();
    }
  });

  test('landed===true on synced origin/main stays MERGED even when local pr/<N> ref is absent', () => {
    const stateRoot = makeStateRoot(freshLocalState());
    const mergeCommit = 'c'.repeat(40);
    const git: LocalGitRunner = (_repo, args) => {
      if (args[0] === 'rev-parse') return { status: 128, stdout: '', stderr: 'missing' };
      if (args[0] === 'merge-base') return { status: 1, stdout: '', stderr: '' };
      if (args[0] === 'log') return { status: 0, stdout: `${mergeCommit}\tfeat: landed (#41305)\n`, stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const res = readPrFromLocalLatest(TARGET, 41305, {
      stateRoot,
      repo: '/tmp/fake-repo.git',
      now: () => T0,
      policy,
      git,
      snapshot: { fetchedAt: T0 - 1_000, prs: [snapPr(41305)] },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.landed).toBe(true);
      expect(res.pr?.state).toBe('MERGED');
    }
  });
});
