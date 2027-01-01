// The shipped lines that make a mission's work folder (fleet-conductor fleetTreeLines), run by a real shell on a real git repository.
// Only the repository is made up. On a Mac the folder must come out as a clone that shares its files; everywhere else, and whenever
// the fleet checkout is not exactly the asked commit, the plain way must be taken. In both cases the folder is a registered worktree
// at the asked commit with nothing changed and nothing extra, and a write in it never reaches the fleet checkout.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetTreeLines } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-MISSION-FOLDER-SHARES-ITS-FILES',
  title: 'A mission folder is a registered worktree at the asked commit; on a Mac its files share their blocks with the fleet checkout',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fleet'), origin = join(root, 'origin.git'), repo = join(root, 'fleet-repo');
    mkdirSync(root, { recursive: true });
    const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'clone', '-q', origin, repo);
    mkdirSync(join(repo, 'src/deep'), { recursive: true });
    writeFileSync(join(repo, 'a.txt'), 'one\n'); writeFileSync(join(repo, 'src/deep/b.txt'), 'two\n'); writeFileSync(join(repo, '.hidden'), 'three\n');
    writeFileSync(join(repo, '시뮬 실행.txt'), 'four\n'); // a top name that git quotes, with a blank in it
    writeFileSync(join(repo, '.gitignore'), 'junk/\n*.log\n'); symlinkSync('a.txt', join(repo, 'link'));
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base'); git(repo, 'push', '-q', 'origin', 'HEAD:main'); git(repo, 'fetch', '-q', 'origin');
    git(repo, 'checkout', '-q', '--detach', 'origin/main');
    const sha = git(repo, 'rev-parse', 'HEAD');
    // what a fleet checkout gathers over time and git does not track: none of it may arrive in a mission folder
    mkdirSync(join(repo, 'junk')); writeFileSync(join(repo, 'junk/big.bin'), 'x'); writeFileSync(join(repo, 'src/deep/run.log'), 'x');
    writeFileSync(join(repo, 'src/deep/left-behind.txt'), 'x'); writeFileSync(join(repo, 'scratch.txt'), 'x');

    const make = (name: string, ref = 'origin/main'): { how: string; tree: string; rc: number | null; said: string } => {
      const w = join(root, name); mkdirSync(w, { recursive: true });
      const script = ['fleet_unlock() { :; }', `w=${JSON.stringify(w)}`, `cd ${JSON.stringify(repo)} || exit 90`, ...fleetTreeLines(ref)].join('\n');
      const run = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
      const how = existsSync(join(w, 'checkout.how')) ? readFileSync(join(w, 'checkout.how'), 'utf8').trim() : '';
      return { how, tree: join(w, 'tree'), rc: run.status, said: `${run.stdout}${run.stderr}` };
    };
    const sound = (tree: string): string | null => {
      if (git(tree, 'rev-parse', 'HEAD') !== sha) return 'the folder is not at the asked commit';
      if (git(tree, 'status', '--porcelain', '--ignored') !== '') return `git sees a difference: ${git(tree, 'status', '--porcelain', '--ignored')}`;
      if (!git(repo, 'worktree', 'list', '--porcelain').includes(`worktree ${git(tree, 'rev-parse', '--show-toplevel')}`)) return 'the folder is not a registered worktree';
      if (readFileSync(join(tree, 'a.txt'), 'utf8') !== 'one\n' || readFileSync(join(tree, 'src/deep/b.txt'), 'utf8') !== 'two\n' || readFileSync(join(tree, 'link'), 'utf8') !== 'one\n' || readFileSync(join(tree, '시뮬 실행.txt'), 'utf8') !== 'four\n') return 'a file differs from the commit';
      for (const extra of ['junk', 'scratch.txt', 'src/deep/run.log', 'src/deep/left-behind.txt']) if (existsSync(join(tree, extra))) return `${extra} came along from the fleet checkout`;
      if (git(tree, 'rev-parse', '--absolute-git-dir') === git(repo, 'rev-parse', '--absolute-git-dir')) return 'the folder has no git folder of its own';
      return null;
    };
    const mac = process.platform === 'darwin';

    // 1 — the ordinary start: the fleet checkout stands on origin/main and no tracked file is changed
    const first = make('m1');
    ctx.recorder.event('mission-folder.first', { how: first.how, rc: first.rc });
    if (first.rc !== 0) return simWorldFailure('the lines must end well', first.said);
    if (first.how !== (mac ? 'clone' : 'plain: this system does not share blocks between copies')) return simWorldFailure(mac ? 'on a Mac the folder is a clone' : 'elsewhere the plain way is taken and said', first.how);
    const bad = sound(first.tree); if (bad) return simWorldFailure(bad, first.how);
    // a write in the mission folder stays there, and its own index sees it
    writeFileSync(join(first.tree, 'a.txt'), 'changed by the mission\n'); writeFileSync(join(first.tree, 'src/deep/b.txt'), 'also changed\n');
    if (readFileSync(join(repo, 'a.txt'), 'utf8') !== 'one\n' || readFileSync(join(repo, 'src/deep/b.txt'), 'utf8') !== 'two\n') return simWorldFailure('a write in the mission folder reached the fleet checkout');
    if (git(first.tree, 'status', '--porcelain') !== 'M a.txt\n M src/deep/b.txt') return simWorldFailure('the mission folder sees its own two changes, and only them', git(first.tree, 'status', '--porcelain'));
    if (git(repo, 'status', '--porcelain', '--untracked-files=no') !== '') return simWorldFailure('the fleet checkout stays unchanged', git(repo, 'status', '--porcelain'));

    // 2 — a second mission at the same commit gets its own folder, unchanged by the first
    const second = make('m2');
    const bad2 = second.rc === 0 ? sound(second.tree) : second.said; if (bad2) return simWorldFailure(`second folder: ${bad2}`, second.how);

    // 3 — the fleet checkout has a changed tracked file: never cloned from
    writeFileSync(join(repo, 'a.txt'), 'somebody edited the fleet checkout\n');
    const third = make('m3');
    if (third.rc !== 0 || third.how !== (mac ? 'plain: the fleet checkout has a changed file' : 'plain: this system does not share blocks between copies')) return simWorldFailure('a changed fleet checkout is not cloned from', `${third.how} ${third.said}`);
    const bad3 = sound(third.tree); if (bad3) return simWorldFailure(`third folder: ${bad3}`, third.how);
    git(repo, 'checkout', '-q', '--', 'a.txt');

    // 4 — another commit than the one the fleet checkout stands on: the plain way, as before
    writeFileSync(join(repo, 'later.txt'), 'later\n'); git(repo, 'add', 'later.txt'); git(repo, 'commit', '-qm', 'later');
    const other = git(repo, 'rev-parse', 'HEAD'); git(repo, 'branch', '-q', 'capsule-base/x', other); git(repo, 'checkout', '-q', '--detach', sha);
    const fourth = make('m4', 'capsule-base/x');
    if (fourth.rc !== 0 || !fourth.how.startsWith('plain: the asked commit is not') || git(fourth.tree, 'rev-parse', 'HEAD') !== other) return simWorldFailure('another commit is checked out the plain way', `${fourth.how} ${fourth.said}`);
    ctx.recorder.event('done-when', { cell: 'A-MISSION-FOLDER-SHARES-ITS-FILES', platform: process.platform, first: first.how, third: third.how, fourth: fourth.how, pass: true });
    return { ok: true };
  },
}];
