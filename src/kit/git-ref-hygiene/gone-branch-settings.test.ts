import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropGoneBranchSettings } from './host.js';

type Repo = { dir: string; common: string; git: (args: string[]) => string; branches: () => string[] };
function inRepo(use: (repo: Repo) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'gone-branches-'));
  try {
    const git = (args: string[]) => execFileSync('git', args, { cwd: join(dir, 'main'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('git', ['init', '-q', '--initial-branch', 'main', join(dir, 'main')]);
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-q', '--allow-empty', '-m', 'Base']);
    const follow = (name: string) => { git(['config', `branch.${name}.remote`, 'origin']); git(['config', `branch.${name}.merge`, `refs/heads/${name}`]); };
    // gone: deleted the way the name pass does it. The others each have one reason to stay.
    for (const name of ['alive', 'gone/one', 'gone/two.x', 'noted', 'rescued/work', 'op/case']) git(['branch', name]);
    for (const name of ['main', 'alive', 'gone/one', 'gone/two.x', 'noted', 'rescued/work', 'OP/Case', 'unborn']) follow(name); // OP/Case and op/case: one name on a Mac
    git(['config', 'branch.noted.description', 'what the seat is doing here']);
    git(['update-ref', 'refs/op-keep/spot/box/rescued_work', 'HEAD']);
    git(['worktree', 'add', '-q', '--detach', join(dir, 'unborn')]);
    git(['-C', join(dir, 'unborn'), 'symbolic-ref', 'HEAD', 'refs/heads/unborn']); // checked out, no commit yet
    for (const name of ['gone/one', 'gone/two.x', 'noted', 'rescued/work']) git(['update-ref', '--no-deref', '-d', `refs/heads/${name}`]);
    use({ dir, common: join(dir, 'main', '.git'), git, branches: () => [...readFileSync(join(dir, 'main', '.git', 'config'), 'utf8').matchAll(/^\[branch "(.*)"\]$/gmu)].map(m => m[1]!) });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const STAMP = '20261229T000000Z', STAY = ['main', 'alive', 'noted', 'rescued/work', 'OP/Case', 'unborn'];

test('only the tracking settings of branches that are gone go; every other setting, the file mode and a copy stay', () => inRepo(({ common, git, branches }) => {
  const file = join(common, 'config');
  chmodSync(file, 0o600);
  writeFileSync(join(common, 'config.before-hygiene-older'), 'x');
  const before = readFileSync(file, 'utf8'), settings = git(['config', '--local', '--list']).split('\n');
  expect(dropGoneBranchSettings(common, git, STAMP)).toBe(2); // 출처: the two gone branches of this fixture
  expect(branches().sort()).toEqual([...STAY].sort());
  expect(git(['config', '--local', '--list']).split('\n')).toEqual(settings.filter(line => !line.startsWith('branch.gone/')));
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(common, `config.before-hygiene-${STAMP}`), 'utf8')).toBe(before);
  expect(readdirSync(common).filter(name => name.startsWith('config')).sort()).toEqual(['config', `config.before-hygiene-${STAMP}`]);
  expect(dropGoneBranchSettings(common, git, STAMP)).toBe(0);
}));

test('a held lock, a changed file and a branch made meanwhile each leave the config as it is', () => inRepo(({ common, git, branches }) => {
  const file = join(common, 'config'), all = branches();
  writeFileSync(`${file}.lock`, 'another writer');
  expect(dropGoneBranchSettings(common, git, STAMP)).toContain('somebody else');
  expect(readFileSync(`${file}.lock`, 'utf8')).toBe('another writer');
  rmSync(`${file}.lock`);
  // The second look at the branches happens under the lock: what somebody does just before it must be seen.
  const meanwhile = (act: () => void) => { let looks = 0; return (args: string[]) => { if (args.at(-1) === 'refs/heads/' && ++looks === 2) act(); return git(args); }; };
  expect(dropGoneBranchSettings(common, meanwhile(() => git(['update-ref', 'refs/heads/gone/one', 'HEAD'])), STAMP)).toContain('changed meanwhile');
  git(['update-ref', '--no-deref', '-d', 'refs/heads/gone/one']);
  const text = readFileSync(file, 'utf8');
  expect(dropGoneBranchSettings(common, meanwhile(() => writeFileSync(file, `${text}[user]\n\tname = new\n`)), STAMP)).toContain('changed meanwhile');
  expect(readFileSync(file, 'utf8')).toEndWith('name = new\n');
  expect(branches()).toEqual(all);
  expect(readdirSync(common).filter(name => /^config\.(?:lock|hygiene)/u.test(name))).toEqual([]);
}));
