// LAND-LOCAL-GIT-REFRESH-TIMEOUT (12-13 00:5x–06:5x KST · land 0 for 1 h+): the batch fetch of ~596 open PR heads into the HQ repo
// ran past fetch_timeout_sec on the loaded HQ, the retry batches past retry_timeout_sec, the last good heads were KEPT (retainedHeads)
// — and still, stale_max_sec after the last success, every land-train read failed closed («pr unreadable» · «PR head ref unreadable»
// · GREEN trains sent back at verify «Pull request commit could not be verified»). A slow fetch is not a failed one.
// Scene: «refresh 60 s+ delay → prNow still reads» — the shared state keeps answering through retained timeouts for
// retained_grace_sec more, then (only then) fails closed; a real fetch failure gets no grace; absent key = the old behaviour.
// Walls: this scene pins its own policy (stale_max_sec 600 ⊕ retained_grace_sec 600 → 1200 s). The SHIPPED walls are
// 1200 s after a success and 1500 s (1200 ⊕ 300) while refreshes only time out — pinned on the shipped YAML by
// latest-refresh-timeout.sim.test.ts (wallMs 1 500 000) and by the last test below.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveLandPrNow } from '../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy, type GhGovernorPolicy } from './index.js';
import {
  assessLocalGitLatest, readLocalGitLatestState, readLocalPrHead, refreshLocalGitLatest, staleLimitSec, type LocalGitRunner,
} from './open-pr-snapshot.js';

const REPO = join(import.meta.dir, '../../..');
const T = { slug: 'acme/grace' };
const MAIN = 'b'.repeat(40);
const HEAD = (n: number) => String(n % 10).repeat(40);
const T0 = Date.parse('2026-12-13T00:00:00.000Z');
const PRS = [101, 102, 103];

function policy(grace?: number): GhGovernorPolicy {
  const p = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8'));
  const { retainedGraceSec: _drop, ...rest } = p.localGitLatest;
  return {
    ...p,
    localGitLatest: { ...rest, refreshIntervalSec: 120, staleMaxSec: 600, fetchTimeoutSec: 60, retryBatchSize: 2, retryTimeoutSec: 120, ...(grace === undefined ? {} : { retainedGraceSec: grace }) },
  };
}

/** A fake HQ git: fetch answers ok or ETIMEDOUT (the 12-13 refresher's own error text) · rev-parse answers the synced refs. */
function fakeGit(mode: { fetch: 'ok' | 'timeout' | 'refused' }): LocalGitRunner {
  return (_cwd, args) => {
    if (args[0] === 'fetch') {
      if (mode.fetch === 'ok') return { status: 0, stdout: '', stderr: '' };
      if (mode.fetch === 'timeout') return { status: null, stdout: '', stderr: 'SystemError: spawnSync git ETIMEDOUT' };
      return { status: 128, stdout: '', stderr: 'fatal: unable to access origin: Could not resolve host' };
    }
    if (args[0] === 'rev-parse') {
      const ref = String(args[args.length - 1]);
      if (ref.endsWith('/main')) return { status: 0, stdout: `${MAIN}\n`, stderr: '' };
      const n = Number(ref.split('/').pop());
      return { status: 0, stdout: `${HEAD(n)}\n`, stderr: '' };
    }
    // GIT-PR-REFS-FOREACH (#43812): the refresh reads every PR head in one for-each-ref (this fake predated it → 3 tests red on main)
    if (args[0] === 'for-each-ref') {
      const prefix = String(args[args.length - 1]);
      return { status: 0, stdout: PRS.map(n => `${HEAD(n)} ${prefix}${n}`).join('\n'), stderr: '' };
    }
    return { status: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
  };
}

function universe(grace?: number) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'lgl-grace-'));
  const pol = policy(grace);
  let now = T0;
  const mode: { fetch: 'ok' | 'timeout' | 'refused' } = { fetch: 'ok' };
  const refresh = () => refreshLocalGitLatest(T, { stateRoot, repo: '/hq/repo.git', now: () => now, policy: pol, prNumbers: PRS, git: fakeGit(mode), allOpen: true, pid: process.pid, alive: () => false });
  const read = () => assessLocalGitLatest(stateRoot, T, pol, now);
  return { stateRoot, pol, mode, refresh, read, at: (ms: number) => { now = ms; } };
}

describe('LAND-LOCAL-GIT-REFRESH-TIMEOUT · retained heads stay readable through a slow refresh', () => {
  test('scene: refresh 60 s+ every cadence → reads keep answering for stale_max_sec ⊕ retained_grace_sec, then fail closed', () => {
    const u = universe(600);
    expect(u.refresh().ok).toBe(true); // 00:00 a good refresh
    u.mode.fetch = 'timeout';
    // every 2-min cadence the batch fetch overruns (the 12-13 log: 430 of 4 892 refreshes) — heads kept each time
    for (let t = 120; t <= 1080; t += 120) {
      u.at(T0 + t * 1000);
      const r = u.refresh();
      expect(r.ok).toBe(true);
      expect(readLocalGitLatestState(u.stateRoot, T)?.lastFailure?.retainedHeads).toBe(true);
      // the old rule failed every read closed from 600 s on — the train's «pr unreadable» wall
      const f = u.read();
      expect(f.ok).toBe(true);
      if (f.ok) expect(f.state.prHeads['101']).toBe(HEAD(101));
    }
    // A retry batch can update a local ref before a later batch times out.
    // The production reader must still return the last complete refresh's head.
    // the train's own reader (resolveLandPrNow = LandDeps.prNow) answers through the grace and fails closed at the wall
    const OPEN = PRS.map(number => ({ number, headRefOid: HEAD(number), headRefName: `feat/${number}`, baseRefName: 'main', state: 'OPEN', isDraft: false, files: [{ path: 'src/a.ts' }] }));
    const reads: LocalGitRunner = (cwd, args, ms) => args[0] === 'diff' ? { status: 0, stdout: 'src/a.ts\n', stderr: '' } : args[0] === 'rev-parse' ? fakeGit({ fetch: 'ok' })(cwd, args, ms) : { status: 1, stdout: '', stderr: '' };
    const prNow = (at: number) => resolveLandPrNow(101, { repo: { slug: T.slug, root: '/hq/repo.git' }, stateRoot: u.stateRoot, now: () => at, policy: u.pol, git: reads, snapshot: { fetchedAt: at, prs: OPEN } });
    expect(prNow(T0 + 1199_000)?.head).toBe(HEAD(101));
    expect(prNow(T0 + 1200_000)).toBeNull();
    const readHead = (now: number) => readLocalPrHead(T, 101, {
      stateRoot: u.stateRoot, repo: '/hq/repo.git', now: () => now, policy: u.pol,
      git: () => ({ status: 0, stdout: 'cccccccccccccccccccccccccccccccccccccccc\n', stderr: '' }),
    });
    expect(readHead(T0 + 1199_000)).toMatchObject({ ok: true, head: '1111111111111111111111111111111111111111', ageSec: 1199 });
    expect(readHead(T0 + 1200_000)).toMatchObject({ ok: false, status: 'stale' });
    u.at(T0 + 1200_000);
    const late = u.read();
    expect(late.ok).toBe(false); // never a false latest forever: past the grace the reader fails closed as before
    if (!late.ok) expect(late.reason).toContain('>= 1200s');
    // the fetch recovers → fresh again, grace no longer in play
    u.mode.fetch = 'ok';
    expect(u.refresh().ok).toBe(true);
    const back = u.read();
    expect(back.ok).toBe(true);
    if (back.ok) expect(staleLimitSec(back.state, u.pol)).toBe(600);
  });

  test('a retained timeout past stale_max_sec still keeps the heads (no lastError) while inside the grace', () => {
    const u = universe(600);
    u.refresh();
    u.mode.fetch = 'timeout';
    u.at(T0 + 700_000);
    const r = u.refresh();
    expect(r.ok).toBe(true);
    expect(readLocalGitLatestState(u.stateRoot, T)?.lastError).toBeNull();
    expect(u.read().ok).toBe(true);
  });

  test('a real fetch failure (not a timeout) gets no grace · absent retained_grace_sec = the old 600 s wall', () => {
    const refused = universe(600);
    refused.refresh();
    refused.mode.fetch = 'refused';
    refused.at(T0 + 300_000);
    refused.refresh();
    refused.at(T0 + 650_000);
    expect(refused.read().ok).toBe(false);

    const old = universe(undefined);
    old.refresh();
    old.mode.fetch = 'timeout';
    old.at(T0 + 500_000);
    expect(old.refresh().ok).toBe(true);
    old.at(T0 + 650_000);
    expect(old.read().ok).toBe(false);
  });

  test('review r2: the batch times out, then a retry FAILS for real (DNS) → recorded as a failure · no retained heads · reads fail closed', () => {
    const u = universe(600);
    u.refresh();
    let fetches = 0;
    const git: LocalGitRunner = (cwd, args, ms) => {
      if (args[0] !== 'fetch') return fakeGit({ fetch: 'ok' })(cwd, args, ms);
      fetches++;
      return fetches === 1
        ? { status: null, stdout: '', stderr: 'SystemError: spawnSync git ETIMEDOUT' }
        : { status: 128, stdout: '', stderr: 'fatal: unable to access origin: Could not resolve host' };
    };
    u.at(T0 + 300_000);
    const r = refreshLocalGitLatest(T, { stateRoot: u.stateRoot, repo: '/hq/repo.git', now: () => T0 + 300_000, policy: u.pol, prNumbers: PRS, git, allOpen: true, pid: process.pid, alive: () => false });
    expect(r.ok).toBe(false);
    const s = readLocalGitLatestState(u.stateRoot, T);
    expect(s?.lastError).toContain('retry failed');
    expect(s?.lastFailure?.retainedHeads).toBeUndefined();
    expect(u.read().ok).toBe(false);
  });

  test('the shipped policy sets a grace and parses it (negative refused) · shipped walls 1200 s / 1500 s', () => {
    const text = readFileSync(ghGovernorPolicyPath(REPO), 'utf8');
    const shipped = parseGhGovernorPolicy(text);
    const base = { v: 1 as const, slug: T.slug, repo: '/hq/repo.git', mainRef: 'refs/remotes/origin/main', mainSha: MAIN, prRefPrefix: 'refs/remotes/origin/pr', prHeads: {}, lastOkAt: T0, lastError: null, lastRecovery: null, refreshes: 1, failures: 0 };
    expect(staleLimitSec({ ...base, lastTryAt: T0, lastFailure: null }, shipped)).toBe(1200);
    expect(staleLimitSec({ ...base, lastTryAt: T0 + 300_000, lastFailure: { at: T0 + 300_000, reason: 'ETIMEDOUT', retainedHeads: true } }, shipped)).toBe(1500);
    expect(parseGhGovernorPolicy(text).localGitLatest.retainedGraceSec).toBe(300);
    expect(() => parseGhGovernorPolicy(text.replace(/retained_grace_sec: \d+/, 'retained_grace_sec: -1'))).toThrow('retained_grace_sec');
  });
});
