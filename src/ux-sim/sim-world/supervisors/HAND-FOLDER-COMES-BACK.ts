// HAND-FOLDER-COMES-BACK · test universe, a synthetic home: one pass of the hand-folder clean-up as it is, on real folders and real git repositories.
// S: 12-24 two Macs had 36 hand folders with unsaved work on the list a pass deletes from. The work is saved first (12-05, CEO), and nobody had put one back.
// Q: from what was saved, does the folder come back the same? And does it stay when it would not?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DAY = 86_400_000, MB = 1024 * 1024; // not-policy: units
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim', '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Every file of a folder: its bytes, whether it can be run, and where a link points. */
function filesOf(root: string): Record<string, string> {
  return Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).filter(n => !/^\.git($|\/)/u.test(n)).sort().flatMap(n => {
    const p = join(root, n), st = lstatSync(p);
    return st.isDirectory() ? [] : [[n, st.isSymbolicLink() ? `-> ${readlinkSync(p)}` : `${st.mode & 0o100 ? 'x' : '-'} ${readFileSync(p).toString('base64')}`]];
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-FOLDER-COMES-BACK', title: 'A hand folder with unsaved work goes only when what was saved gives the same work back, and no finished folder goes with a file git ignores',
  async run(ctx) {
    try {
      const home = join(ctx.universeRoot, 'comes-back'), root = join(home, 'hands'), repo = join(home, 'repo'), state = join(home, '.elanous'), missions = join(state, 'agent-missions');
      mkdirSync(repo, { recursive: true }); mkdirSync(missions, { recursive: true });
      git(home, 'init', '-q', '--bare', 'origin.git'); git(repo, 'init', '-q', '-b', 'main'); git(repo, 'remote', 'add', 'origin', join(home, 'origin.git'));
      writeFileSync(join(repo, 'notes.txt'), Buffer.from('caf\xe9 one\ntwo\n', 'latin1')); writeFileSync(join(repo, 'picture.bin'), Buffer.from([0, 1, 2, 255, 0]));
      writeFileSync(join(repo, 'run.sh'), 'echo 1\n'); writeFileSync(join(repo, 'gone.txt'), 'old\n'); writeFileSync(join(repo, 'staged.txt'), 'v0\n'); writeFileSync(join(repo, '.gitattributes'), '*.win text eol=lf\n*.dos text eol=crlf\n'); writeFileSync(join(repo, 'same.win'), 'one\ntwo\n'); writeFileSync(join(repo, 'kept.dos'), 'one\r\n');
      writeFileSync(join(repo, '.gitignore'), '.env\n*.log\nnode_modules\n');
      git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'push', '-q', 'origin', 'main');
      const folder = (name: string, ...how: string[]) => { const dir = join(root, 'HAND-1/worktrees', name); git(repo, 'worktree', 'add', '-q', ...(how.length ? how : ['-b', name]), dir); return dir; };
      const edit = (dir: string) => { writeFileSync(join(dir, 'staged.txt'), 'edited\n'); return dir; };

      // One folder with every kind of work: a commit on its own branch at origin, changed files (one is not UTF-8), a mode, a deletion, new files, a link, and a staged text that was changed again.
      const work = folder('work');
      writeFileSync(join(work, 'committed.txt'), 'pushed\n'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'on its branch'); git(work, 'push', '-q', 'origin', 'work');
      const commit = git(work, 'rev-parse', 'HEAD');
      writeFileSync(join(work, 'staged.txt'), 'staged\n'); git(work, 'add', 'staged.txt'); writeFileSync(join(work, 'staged.txt'), 'and again');
      writeFileSync(join(work, 'notes.txt'), Buffer.from('caf\xe9 one\nna\xefve\r\n', 'latin1')); writeFileSync(join(work, 'picture.bin'), Buffer.from([0, 9, 9, 254]));
      chmodSync(join(work, 'run.sh'), 0o755); rmSync(join(work, 'gone.txt')); mkdirSync(join(work, 'new/deep'), { recursive: true });
      writeFileSync(join(work, 'new/deep/새 파일 1.md'), 'no line end'); writeFileSync(join(work, 'new/empty'), ''); writeFileSync(join(work, 'new/data'), Buffer.from([0, 200, 10, 13])); symlinkSync('../run.sh', join(work, 'new/link'));

      // Folders whose work cannot be given back, or that somebody uses.
      const large = edit(folder('large')); writeFileSync(join(large, 'large.dat'), Buffer.alloc(2 * MB, 7));
      const inside = edit(folder('inside')); mkdirSync(join(inside, 'other')); git(join(inside, 'other'), 'init', '-q'); writeFileSync(join(inside, 'other/a'), 'a');
      const line = edit(folder('line-ends')); writeFileSync(join(line, 'a.win'), 'one\r\ntwo\r\n');
      const quiet = edit(folder('quiet')); writeFileSync(join(quiet, 'same.win'), 'one\r\ntwo\r\n'); // git calls this file unchanged
      const blocked = edit(folder('blocked')); // a file of its save cannot be written
      // Files git ignores: a clean folder with a login stays, also deep in a new folder; one that only holds what an install writes again goes.
      const login = folder('login'); writeFileSync(join(login, '.env'), 'KEY=1\n');
      const deep = edit(folder('deep-login')); mkdirSync(join(deep, 'fresh/a'), { recursive: true }); writeFileSync(join(deep, 'fresh/a/.env'), 'KEY=2\n'); writeFileSync(join(deep, 'fresh/a/b.ts'), 'b');
      const installed = folder('installed'); mkdirSync(join(installed, 'node_modules/x'), { recursive: true }); writeFileSync(join(installed, 'node_modules/x/.env'), 'x'); writeFileSync(join(installed, 'run.log'), 'x');
      const merge = folder('merge'); writeFileSync(join(merge, 'notes.txt'), 'mine\n'); git(merge, 'commit', '-qam', 'mine'); git(merge, 'push', '-q', 'origin', 'merge');
      const theirs = folder('theirs'); writeFileSync(join(theirs, 'notes.txt'), 'theirs\n'); git(theirs, 'commit', '-qam', 'theirs'); git(theirs, 'push', '-q', 'origin', 'theirs');
      assert.throws(() => git(merge, 'merge', '-q', 'theirs'));
      const alone = edit(folder('alone', '--detach')); git(alone, 'commit', '-qam', 'no branch holds it'); writeFileSync(join(alone, 'notes.txt'), 'x');
      const goal = edit(folder('goal')); writeFileSync(join(missions, 'm1.json'), JSON.stringify({ cwd: join(goal, 'src'), status: 'running', updatedAt: '2026-12-24T00:00:00Z' }));
      const used = edit(folder('used')), again = edit(folder('again'));
      const half = edit(folder('half')); writeFileSync(join(half, 'notes.txt'), 'changed\n'); // its save loses the second file on the way
      const now = new Date(Date.now() + 10 * DAY), saved = join(root, '_salvage', now.toISOString().slice(0, 10).replace(/-/gu, ''));
      mkdirSync(saved, { recursive: true }); writeFileSync(join(saved, 'HAND-1__worktrees__again.patch'), 'an earlier save'); mkdirSync(join(saved, 'HAND-1__worktrees__blocked.status'));
      const stay = { large, inside, 'line-ends': line, merge, alone, goal, used, again, half, quiet, blocked, login, 'deep-login': deep }, before = Object.fromEntries(Object.entries({ work, ...stay }).map(([n, d]) => [n, filesOf(d)]));

      const policy = { ...loadHandWtAgePolicy(), salvageMaxMb: 1 };
      const lossy: typeof liveHandWtAgeDeps.git = (args, cwd, ...rest) => {
        const out = liveHandWtAgeDeps.git(args, cwd, ...rest), file = args.find(a => a.startsWith('--output='))?.slice('--output='.length);
        if (file && cwd === half) writeFileSync(file, `diff --git${readFileSync(file, 'latin1').split('diff --git')[1]}`, 'latin1');
        return out;
      };
      const pass = () => runHandWtAge({ root, apply: true, policy, homeDir: home, stateRoot: state }, { ...liveHandWtAgeDeps, git: lossy, now: () => now, freeMb: () => 500_000, busyPaths: () => [`bun test --cwd ${used}`] });
      const objects = () => git(repo, 'count-objects'), stored = objects(), r = pass();
      ctx.recorder.event('comes-back.pass', { removed: r.removed.length, kept: r.kept });
      assert.deepEqual([r.removed, r.salvaged], [[installed, theirs, work], [work]]);
      assert.deepEqual(r.kept, { 'salvage-too-large': 1, 'salvage-nested-repository': 1, 'salvage-differs': 2, 'salvage-patch-unproven': 1, 'salvage-failed': 1, 'ignored-files': 2, 'salvage-unfinished-merge': 1, 'commits-only-here': 1, 'mission-running': 1, busy: 1, 'salvage-exists': 1 });
      for (const [name, dir] of Object.entries(stay)) assert.deepEqual(filesOf(dir), before[name], `${name} changed`);
      assert.deepEqual(readdirSync(saved).sort(), ['again.patch', 'blocked.status', 'work.head', 'work.patch', 'work.staged.patch', 'work.status'].map(n => `HAND-1__worktrees__${n}`));
      assert.equal(readFileSync(join(saved, 'HAND-1__worktrees__again.patch'), 'utf8'), 'an earlier save');
      assert.equal(objects(), stored); // the check wrote nothing into the shared repository

      // Back from what was saved: the commit under its branch, every file, and the staged text.
      assert.equal(existsSync(work), false);
      const [branch, head] = readFileSync(join(saved, 'HAND-1__worktrees__work.head'), 'utf8').split('\n')[0]!.split(' ') as [string, string], back = join(home, 'back');
      assert.deepEqual([head, git(repo, 'rev-parse', branch)], [commit, commit]);
      git(repo, 'worktree', 'add', '-q', back, branch); git(back, 'apply', '--binary', join(saved, 'HAND-1__worktrees__work.patch'));
      assert.deepEqual(filesOf(back), before.work);
      git(back, 'apply', '--cached', join(saved, 'HAND-1__worktrees__work.staged.patch')); assert.equal(git(back, 'show', ':staged.txt'), 'staged');

      // Nothing can be saved: the folder stays.
      for (const dir of Object.values(stay)) git(repo, 'worktree', 'remove', '--force', '--force', dir);
      const last = edit(folder('last')), shape = filesOf(last); rmSync(saved, { recursive: true }); writeFileSync(saved, 'a file where the folder should be');
      const none = pass();
      assert.deepEqual([none.removed, none.kept, filesOf(last)], [[], { 'salvage-failed': 1 }, shape]);

      // Folders of finished fleet work, in each of the three shapes: one with a login stays, one that only holds what an install writes again goes.
      const fleet = join(home, 'fleet-work'), checkouts: Record<string, string> = {};
      rmSync(saved); mkdirSync(fleet);
      for (const kind of ['installed', 'login']) {
        const capsule = join(fleet, `fc-1-${kind}`), batch = join(fleet, `fc-2-${kind}`), mission = join(fleet, 'wave', kind);
        for (const [dir, tree] of [[capsule, join(capsule, 'tree')], [batch, join(batch, 'cell')], [mission, mission]] as const) {
          git(repo, 'worktree', 'add', '-q', '--detach', tree, 'origin/main'); checkouts[dir] = tree;
          mkdirSync(join(tree, 'node_modules/x'), { recursive: true }); writeFileSync(join(tree, 'node_modules/x/.env'), 'x');
          if (kind === 'login') writeFileSync(join(tree, '.env'), 'KEY=3\n');
        }
        writeFileSync(join(capsule, 'launch.pid'), '999999\n'); writeFileSync(join(batch, 'goals.json'), '[]'); writeFileSync(join(batch, 'batch.rc'), '0\n');
        writeFileSync(join(missions, `${kind}.json`), JSON.stringify({ cwd: mission, status: 'completed', updatedAt: now.toISOString() }));
      }
      const done = runHandWtAge({ root, apply: true, policy, homeDir: home, stateRoot: state }, { ...liveHandWtAgeDeps, now: () => now, freeMb: () => 1, busyPaths: () => [], heldAtHq: () => true });
      assert.deepEqual(done.removed.filter(d => d.startsWith(fleet)).sort(), Object.keys(checkouts).filter(d => d.endsWith('installed')).sort());
      assert.equal(done.kept['ignored-files'], 3);
      for (const [dir, tree] of Object.entries(checkouts)) assert.equal(existsSync(join(tree, '.env')), dir.endsWith('login'), dir);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
