// Partial evidence: the preview list is persisted, and existing ref protections and recovery survive.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { gitHygieneProgram, loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const DAY = 86_400_000; // not-policy: unit conversion

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-4DD2FF4C92-REST-OPEN', title: 'Preview records eligible names while protected names stay',
  async run(ctx) {
    try {
      const shipped = loadGitHygienePolicy();
      const policy = { ...shipped, repos: { repo_root: { ...shipped.repos.repo_root!, open_prs: false, allow_no_remote: true } } };
      const home = join(ctx.universeRoot, 'preview'), repo = join(home, policy.repos.repo_root.paths[0]!);
      mkdirSync(join(repo, '..'), { recursive: true });
      git(home, 'init', '-q', '--bare', '--initial-branch', 'main', repo);
      const tree = execFileSync('git', ['mktree'], { cwd: repo, input: '', encoding: 'utf8' }).trim();
      const oid = git(repo, 'commit-tree', tree, '-m', 'base');
      git(repo, 'update-ref', 'refs/heads/main', oid);
      git(repo, 'update-ref', 'refs/elanous/gate/old', oid);
      const onlyHere = git(repo, 'commit-tree', tree, '-m', 'only here');
      git(repo, 'update-ref', 'refs/elanous/gate/only', onlyHere);
      git(repo, 'update-ref', 'refs/salvage/keep', oid);
      git(repo, 'pack-refs', '--all');
      const now = Date.now();
      assert.equal(convergeGitHost(policy, now, home)[0]?.status, 'ok');
      const later = now + (policy.gate_refs.ttl_days + 1) * DAY;
      const preview = convergeGitHost(policy, later, home, {}, true)[0]!;
      assert.equal(preview.status, 'ok');
      assert.deepEqual(preview.deleted, ['refs/elanous/gate/old']);
      assert.deepEqual(JSON.parse(readFileSync(join(repo, 'elanous-git-hygiene-preview.json'), 'utf8')), [{ name: 'refs/elanous/gate/old', oid }]);
      assert.equal(git(repo, 'rev-parse', 'refs/elanous/gate/old'), oid);
      assert.equal(preview.unconfirmed, 1);
      assert.equal(git(repo, 'rev-parse', 'refs/elanous/gate/only'), onlyHere);
      const output = execFileSync(process.execPath, ['run', '-'], { input: gitHygieneProgram(policy, later, {}), env: { ...process.env, HOME: home }, encoding: 'utf8' }).trim().split('\n').map(line => JSON.parse(line));
      assert.equal(output[0].status, 'ok');
      assert.deepEqual(output[0].deleted, ['refs/elanous/gate/old']);
      assert.deepEqual(output[1], []);
      assert.equal(git(repo, 'rev-parse', 'refs/elanous/gate/only'), onlyHere);
      const recovery = readFileSync(join(repo, 'elanous-git-hygiene-deleted.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual([git(repo, 'rev-parse', 'refs/salvage/keep'), recovery.map(({ name, oid: saved }: { name: string; oid: string }) => ({ name, oid: saved }))], [oid, [{ name: 'refs/elanous/gate/old', oid }]]);
      ctx.recorder.event('preview-and-recovery', { preview: preview.deleted });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
