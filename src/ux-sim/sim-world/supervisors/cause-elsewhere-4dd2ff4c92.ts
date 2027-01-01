// Partial evidence: current policy's preview and protected-reference behaviour, not an approval protocol.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const DAY = 86_400_000; // not-policy: milliseconds in a day

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-4DD2FF4C92',
  title: 'Preview and deletion retain protected references',
  async run(ctx) {
    try {
      const shipped = loadGitHygienePolicy();
      const policy = { ...shipped, repos: { repo_root: { ...shipped.repos.repo_root!, forge_repo: 'sample/project' } } };
      const home = join(ctx.universeRoot, 'ref-hygiene'), origin = join(home, 'origin.git');
      const repo = join(home, policy.repos.repo_root.paths[0]!);
      mkdirSync(join(repo, '..'), { recursive: true });
      git(home, 'init', '-q', '--bare', '--initial-branch', 'main', origin);
      git(home, 'clone', '-q', origin, repo);
      git(repo, 'checkout', '-q', '-B', 'main');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
      const base = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'push', '-q', 'origin', 'main');
      git(repo, 'update-ref', 'refs/remotes/origin/stale', base);
      git(repo, 'update-ref', 'refs/salvage/keep', base);
      git(repo, 'tag', 'keep', base);
      git(repo, 'pack-refs', '--all');
      const url = `https://${policy.fetch.forge_host}/sample/project.git`;
      git(repo, 'remote', 'set-url', 'origin', url);
      git(repo, 'config', `url.${origin}.insteadOf`, url);
      const pulls = { 'sample/project': [] };
      const now = Date.now();
      const initial = convergeGitHost(policy, now, home, pulls)[0];
      assert.equal(initial?.status, 'ok', initial?.incident);
      assert.deepEqual(initial?.deleted, []);
      const preview = convergeGitHost(policy, now + 8 * DAY, home, pulls, true)[0]; // source: graphs/policies/git-hygiene.yaml (past five-day retention)
      assert.equal(preview?.status, 'ok', preview?.incident);
      assert.deepEqual(preview?.deleted, ['refs/remotes/origin/stale']);
      assert.equal(git(repo, 'rev-parse', 'refs/remotes/origin/stale'), base);
      const applied = convergeGitHost(policy, now + 8 * DAY, home, pulls)[0];
      assert.equal(applied?.status, 'ok', applied?.incident);
      assert.deepEqual(applied?.deleted, ['refs/remotes/origin/stale']);
      const refs = git(repo, 'for-each-ref', '--format=%(refname)').split('\n');
      assert.ok(!refs.includes('refs/remotes/origin/stale'));
      for (const ref of ['refs/heads/main', 'refs/salvage/keep', 'refs/tags/keep']) assert.ok(refs.includes(ref), ref);
      const log = readFileSync(join(repo, '.git', 'elanous-git-hygiene-deleted.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(log.map(row => [row.name, row.oid]), [['refs/remotes/origin/stale', base]]);
      const repeat = convergeGitHost(policy, now + 8 * DAY, home, pulls)[0];
      assert.equal(repeat?.status, 'ok', repeat?.incident);
      assert.deepEqual(repeat?.deleted, []);
      assert.equal(readFileSync(join(repo, '.git', 'elanous-git-hygiene-deleted.jsonl'), 'utf8').trim().split('\n').length, 1);
      ctx.recorder.event('ref-hygiene.partial', { preview: preview?.deleted, deleted: applied?.deleted, protected: ['refs/heads/main', 'refs/salvage/keep', 'refs/tags/keep'] });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
