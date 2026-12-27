// GH-LOCAL-FIRST-READS: unseen heads use the synced local repository before GraphQL.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, governGhRun, governorHome, ledgerPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath, readOpenPrSnapshot, sleepSync } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-LOCAL-FIRST-READS', title: 'Read unseen PR files from local git first',
  async run(ctx) {
    try {
      const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'state');
      mkdirSync(repo, { recursive: true }); mkdirSync(governorHome(root), { recursive: true });
      const git = (...args: string[]) => {
        const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
      };
      git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
      const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      writeFileSync(join(repo, 'one'), 'one'); writeFileSync(join(repo, 'two'), 'two'); git('add', '.'); git('commit', '-qm', 'PR');
      const head = git('rev-parse', 'HEAD'), now = Date.now(), target = { slug: 'acme/widget' };
      writeFileSync(localGitLatestPath(root, target), JSON.stringify({ v: 1, slug: target.slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr', prHeads: {}, lastOkAt: now, lastTryAt: now, lastError: null, refreshes: 1, failures: 0 }));
      const calls: string[] = [];
      const run = (args: string[]) => {
        calls.push(args.join(' '));
        if (args[0] !== 'pr') return { ok: false, exitCode: 1, stdout: '', stderr: 'unexpected API' };
        return { ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 49272, headRefOid: head, baseRefName: 'main' }]), stderr: '' };
      };
      const deps = { stateRoot: root, now: () => now, policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')), run, sleep: sleepSync };
      const first = readOpenPrSnapshot(target, deps), second = readOpenPrSnapshot(target, deps);
      assert.deepEqual(first.prs[0]?.files, [{ path: 'one' }, { path: 'two' }]);
      assert.deepEqual(second.prs[0]?.files, [{ path: 'one' }, { path: 'two' }]);
      assert.equal(calls.length, 1); assert.ok(calls[0]?.startsWith('pr list'));
      // gh's output can be transformed or truncated, so its page count is not inferable from stdout.
      // The ledger must expose this uncertainty rather than silently claim a single request.
      const governed = { stateRoot: root, now: () => now, seat: 'OP', caller: 'sim-files', policy: deps.policy };
      governGhRun(governed, ['api', '--paginate', 'repos/acme/widget/pulls/49272/files'], () => ({ status: 0, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0) }));
      const rows = readFileSync(ledgerPath(root, now), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual([rows[0]?.rt, rows[0]?.b, rows[0]?.caller, rows[0]?.nu], ['pulls/:n/files', 'core2', 'sim-files', 1]);
      ctx.recorder.event('local-files', { listCalls: calls.length, apiCalls: 0, unknownPaginatedRequests: rows[0]?.nu });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'local files', diff: String(error).replaceAll('\n', ' ') }; }
  },
}];
