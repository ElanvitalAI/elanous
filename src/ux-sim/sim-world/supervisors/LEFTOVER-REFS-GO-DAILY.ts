// 12-23: the HQ repository had 56,826 names, and every fetch and listing read them all. The daily pass had not run since 12-20.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { hygieneDue, loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import type { SimWorldScenario } from '../types.js';

const DAY = 86_400_000;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEFTOVER-REFS-GO-DAILY',
  title: 'Old names the forge still covers go once a day; unknown commits, used branches and moved names stay',
  async run(ctx) {
    const shipped = loadGitHygienePolicy();
    const policy = { ...shipped, repos: { repo_root: { ...shipped.repos.repo_root!, open_prs: false, forge_repo: 'sample/project' } } };
    const wait = policy.deletion.min_age_days + 1;
    const build = (name: string) => {
      const home = join(ctx.universeRoot, name), origin = join(home, 'origin.git'), hq = join(home, policy.repos.repo_root.paths[0]!);
      const url = `https://${policy.fetch.forge_host}/${policy.repos.repo_root.forge_repo!}.git`;
      mkdirSync(join(hq, '..'), { recursive: true });
      git(home, 'init', '-q', '--bare', '--initial-branch', 'main', origin);
      git(home, 'clone', '-q', origin, hq);
      git(hq, 'checkout', '-q', '-B', 'main');
      git(hq, 'commit', '-q', '--allow-empty', '-m', 'Base');
      git(hq, 'push', '-q', 'origin', 'main');
      const commit = (message: string) => git(hq, 'commit-tree', '-m', message, '-p', 'main', 'main^{tree}');
      const ended = commit('ended pull request'), only = commit('only here');
      git(hq, 'push', '-q', 'origin', `${ended}:refs/pull/7/head`);
      git(hq, 'branch', 'ended', ended);
      git(hq, 'branch', 'only-here', only);
      git(hq, 'branch', 'in-use', ended);
      git(hq, 'worktree', 'add', '-q', join(home, 'desk'), 'in-use');
      git(hq, 'update-ref', 'refs/land-train/7', ended);
      git(hq, 'update-ref', 'refs/land-train/8', only);
      git(hq, 'update-ref', 'refs/someone/7', ended);
      git(hq, 'update-ref', 'refs/elanous/cut-turn/pushed', ended);
      git(hq, 'update-ref', 'refs/elanous/cut-turn/only-here', only);
      git(hq, 'update-ref', 'refs/remotes/origin/ref-backup/a/ended', ended);
      git(hq, 'tag', 'kept-by-name', ended);
      git(hq, 'pack-refs', '--all');
      git(hq, 'remote', 'set-url', 'origin', url);
      git(hq, 'config', `url.${origin}.insteadOf`, url);
      const now = Date.now();
      convergeGitHost(policy, now, home); // the clock of a packed name starts when a pass first sees it
      return { home, hq, origin, ended, now, names: () => git(hq, 'for-each-ref', '--format=%(refname)').split('\n') };
    };

    const a = build('leftover-a');
    const [early] = convergeGitHost(policy, a.now + (wait - 2) * DAY, a.home);
    assert.deepEqual(early?.deleted, []);
    const [pass] = convergeGitHost(policy, a.now + wait * DAY, a.home);
    assert.equal(pass?.status, 'ok');
    assert.deepEqual([...pass!.deleted!].sort(), ['refs/elanous/cut-turn/pushed', 'refs/heads/ended', 'refs/land-train/7', 'refs/remotes/origin/ref-backup/a/ended']);
    for (const kept of ['refs/heads/main', 'refs/heads/only-here', 'refs/heads/in-use', 'refs/land-train/8', 'refs/elanous/cut-turn/only-here', 'refs/someone/7', 'refs/tags/kept-by-name']) assert.ok(a.names().includes(kept), kept);
    // The way back: each line of the repository's own file makes its name again.
    const back = readFileSync(join(a.hq, '.git', 'elanous-git-hygiene-deleted.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { name: string; oid: string });
    for (const { name, oid } of back) git(a.hq, 'update-ref', name, oid);
    assert.equal(git(a.hq, 'rev-parse', 'refs/heads/ended'), a.ended);

    // The name moves between the reading and the deletion: the old value no longer fits, so nothing is deleted.
    const b = build('leftover-b');
    const bin = join(b.home, 'bin'), moved = join(b.home, 'moved'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const fake = (body: string) => writeFileSync(join(bin, 'git'), `#!/bin/sh\n${body}\nexec "${real}" "$@"\n`, { mode: 0o755 });
    mkdirSync(bin);
    const path = process.env.PATH;
    try {
      process.env.PATH = `${bin}${delimiter}${path}`;
      fake(`if [ "$1" = update-ref ] && [ ! -e "${moved}" ]; then : > "${moved}"; "${real}" update-ref refs/land-train/7 main; fi`);
      const [raced] = convergeGitHost(policy, b.now + wait * DAY, b.home);
      assert.ok(existsSync(moved));
      assert.equal(raced?.status, 'error');
      assert.ok(b.names().includes('refs/heads/ended') && b.names().includes('refs/land-train/7'));
      // The forge does not answer, then answers with no names: neither deletes.
      fake('if [ "$1" = ls-remote ]; then exit 128; fi');
      assert.equal(convergeGitHost(policy, b.now + wait * DAY, b.home)[0]?.status, 'error');
      fake('if [ "$1" = ls-remote ]; then exit 0; fi');
      assert.equal(convergeGitHost(policy, b.now + wait * DAY, b.home)[0]?.status, 'error');
      assert.ok(b.names().includes('refs/heads/ended'));
    } finally { process.env.PATH = path; }

    // The first day is small, and a second pass the same day adds nothing. The large limit comes after the forge still had every commit.
    const c = build('leftover-c'), small = { ...policy, deletion: { ...policy.deletion, first_run: 1 } };
    const day = (n: number, hours = 0) => convergeGitHost(small, c.now + (wait + n) * DAY + hours * 3_600_000, c.home)[0]!;
    const passes = [day(0), day(0, 1), day(1)];
    assert.deepEqual(passes.map(p => [p.limit, p.deleted!.length, p.wrong]), [[1, 1, undefined], [1, 0, undefined], [policy.deletion.max_per_run, 3, undefined]]);
    // The forge lost a commit that was deleted here: nothing more goes, and the next day is a small one again.
    git(c.origin, 'update-ref', '-d', 'refs/pull/7/head'); git(c.origin, 'update-ref', 'refs/pull/9/head', 'main');
    const lost = day(2), after = day(3);
    assert.deepEqual([lost.wrong, lost.deleted, after.limit], [[c.ended], [], 1]);

    // Once a day, after the release hours (KST = UTC+9).
    const at = (utc: string) => Date.parse(`2026-12-24T${utc}:00Z`), rule = policy.deletion;
    assert.equal(hygieneDue(0, at('00:30'), rule), true); // 09:30 KST
    assert.equal(hygieneDue(at('00:30'), at('03:00'), rule), false);
    assert.equal(hygieneDue(at('00:30'), at('00:31') + DAY, rule), true);
    assert.equal(hygieneDue(0, at('20:00'), rule), false); // 05:00 KST, the cut
    ctx.recorder.event('leftover-refs-go-daily', { deleted: pass!.deleted!.length });
    return { ok: true };
  },
}];
