import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convergeGitHost, type OpenPull } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51288-2',
  title: 'Rewritten tracking refs that discard old commits share max_per_run budget and recovery log',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'corefix-51288-2');
    const shipped = loadGitHygienePolicy();
    const policy = {
      ...shipped,
      deletion: { ...shipped.deletion, max_per_run: 2 },
      // A name nobody has: a server whose own git settings send ours elsewhere asked the real forge and waited 60 s (12-24).
      repos: { repo_root: { ...shipped.repos.repo_root!, forge_repo: 'sample/project', open_prs: true } },
    };
    const origin = join(home, 'origin.git');
    const managed = join(home, policy.repos.repo_root.paths[0]!);
    const slug = policy.repos.repo_root.forge_repo!;
    const url = `https://${policy.fetch.forge_host}/${slug}.git`;

    mkdirSync(join(managed, '..'), { recursive: true });
    git(home, 'init', '--bare', '--initial-branch', 'main', origin);
    git(home, 'clone', '-q', origin, managed);
    git(managed, 'checkout', '-q', '-B', 'main');
    git(managed, 'commit', '--allow-empty', '-m', 'Base');
    const base = git(managed, 'rev-parse', 'HEAD');
    git(managed, 'push', '-q', 'origin', 'main');

    const branches = ['live-1', 'live-2', 'live-3'];
    const firstOids: Record<string, string> = {};
    const secondOids: Record<string, string> = {};
    const pulls: OpenPull[] = [];

    for (let i = 0; i < branches.length; i++) {
      const b = branches[i]!;
      const prNum = i + 1;
      git(managed, 'checkout', '-q', '--detach', base);
      git(managed, 'commit', '--allow-empty', '-m', `First ${b}`);
      const first = git(managed, 'rev-parse', 'HEAD');
      firstOids[b] = first;
      git(managed, 'push', '-q', origin, `HEAD:refs/heads/${b}`);
      git(managed, 'push', '-q', origin, `${first}:refs/pull/${prNum}/head`);
      git(managed, 'update-ref', `refs/remotes/origin/${b}`, first);

      git(managed, 'checkout', '-q', '--detach', base);
      git(managed, 'commit', '--allow-empty', '-m', `Rewritten ${b}`);
      const second = git(managed, 'rev-parse', 'HEAD');
      secondOids[b] = second;
      git(managed, 'push', '-q', '--force', origin, `HEAD:refs/heads/${b}`);
      pulls.push({ number: prNum, head: { ref: b, repo: { full_name: slug } } });
    }
    git(managed, 'checkout', '-q', 'main');
    git(managed, 'update-ref', 'refs/remotes/origin/stale', base);
    git(managed, 'pack-refs', '--all');
    git(managed, 'remote', 'set-url', 'origin', url);
    git(managed, 'config', `url.${origin}.insteadOf`, url);

    const openPulls = { [slug]: pulls };
    const day = 86_400_000;
    const now = Date.now();
    const tip = (ref: string) => git(managed, 'rev-parse', ref);
    const readDeleted = () => readFileSync(join(managed, '.git', 'elanous-git-hygiene-deleted.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { name: string; oid: string });

    // Pass 1: starts the 7-day retention clock; nothing rewritten or deleted yet.
    const [p1] = convergeGitHost(policy, now, home, openPulls);
    assert.equal(p1?.status, 'ok');
    assert.deepEqual(p1?.deleted, []);
    for (const b of branches) assert.equal(tip(`refs/remotes/origin/${b}`), firstOids[b]);

    // Pass 2 (past 7 days): max_per_run=2 allows at most 2 rewritten updates and 0 deletions.
    const [p2] = convergeGitHost(policy, now + 8 * day, home, openPulls);
    assert.equal(p2?.status, 'ok');
    assert.deepEqual(p2?.deleted, []);
    const updatedInP2 = branches.filter(b => tip(`refs/remotes/origin/${b}`) === secondOids[b]);
    const deferredInP2 = branches.filter(b => tip(`refs/remotes/origin/${b}`) === firstOids[b]);
    assert.equal(updatedInP2.length, 2, `Expected 2 rewritten updates within max_per_run=2, got ${updatedInP2.length}`);
    assert.equal(deferredInP2.length, 1, `Expected 1 deferred rewritten ref, got ${deferredInP2.length}`);
    const logAfterP2 = readDeleted();
    assert.equal(logAfterP2.length, 2, `Expected 2 recovery records after pass 2, got ${logAfterP2.length}`);
    for (const b of updatedInP2) {
      assert.ok(logAfterP2.some(r => r.name === `refs/remotes/origin/${b}` && r.oid === firstOids[b]));
    }

    // Pass 3, the next day (the limit is for a day): remaining 1 rewritten ref + 1 stale deletion (total 2 <= max_per_run=2) complete.
    const [p3] = convergeGitHost(policy, now + 9 * day, home, openPulls);
    assert.equal(p3?.status, 'ok');
    assert.deepEqual(p3?.deleted, ['refs/remotes/origin/stale']);
    for (const b of branches) assert.equal(tip(`refs/remotes/origin/${b}`), secondOids[b]);
    const logAfterP3 = readDeleted();
    assert.equal(logAfterP3.length, 4);
    for (const b of branches) {
      assert.ok(logAfterP3.some(r => r.name === `refs/remotes/origin/${b}` && r.oid === firstOids[b]));
    }
    assert.ok(logAfterP3.some(r => r.name === 'refs/remotes/origin/stale' && r.oid === base));

    ctx.recorder.event('corefix-51288-2', { updatedInP2, deferredInP2, logAfterP2: logAfterP2.length, logAfterP3: logAfterP3.length });
    return { ok: true };
  },
}];
