import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDoorExec } from '../res-organs/world-rows-live.js';
import { foldersInUse, personalPath, seenPath } from './seen-path.js';

let root = '';
beforeAll(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'seen-path-'))); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

test('personal folders are known by any spelling, and work folders are not', () => {
  for (const p of ['/Users/a/Pictures/Photos Library.photoslibrary/x', '/Users/a/Downloads', '/System/Volumes/Data/Users/a/documents/x', '/Users/b/Library/Mail', '/Volumes/disk/x', '/home/a/Desktop/x'])
    expect([p, personalPath(p, '/Users/a')]).toEqual([p, true]);
  for (const p of ['/Users/a', '/Users/a/work/Pictures/x', '/private/tmp/Downloads', '/Users/a/PicturesOfWork/x', '/opt/Library/x'])
    expect([p, personalPath(p, '/Users/a')]).toEqual([p, false]);
});

test('a link outside is followed to the folder it means, and the walk stops at a personal folder', () => {
  const home = join(root, 'home'), tree = join(home, 'work', 'tree');
  mkdirSync(join(tree, 'src'), { recursive: true }); mkdirSync(join(home, 'Pictures'));
  symlinkSync('work/tree', join(home, 'current'));
  symlinkSync(tree, join(home, 'Pictures', 'link'));
  symlinkSync(join(home, 'Pictures'), join(home, 'photos'));
  expect(seenPath(join(home, 'current', 'src'), home)).toBe(join(tree, 'src'));
  expect(seenPath(join(home, 'current', 'gone', 'x'), home)).toBe(join(tree, 'gone', 'x'));
  expect(seenPath(join(home, 'Pictures', 'link', 'src'), home)).toBe(join(home, 'Pictures', 'link', 'src')); // looked inside = it would be `tree`
  expect(seenPath(join(home, 'photos', 'link'), home)).toBe(join(home, 'Pictures', 'link')); // a link into the photos is no way in either
  symlinkSync('loop', join(home, 'loop'));
  expect(seenPath(join(home, 'loop', 'x'), home)).toContain('loop');
});

test('a folder is in use by the letters of the path, whatever spelling macOS gives', () => {
  expect([...foldersInUse(['/private/tmp/t', '/w/a', '/w/a/.claude/wt/b', '/w/ab'], ['/tmp/t/x', '/w/a/.claude/wt/b/src/f'])].sort()).toEqual(['/tmp/t', '/w/a', '/w/a/.claude/wt/b']);
});

test('a tree in a personal folder is never judged, a tree run through a link stays, an idle one goes', () => {
  const home = join(root, 'home2'), repo = join(home, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  git('init', '-q'); writeFileSync(join(repo, 'f'), 'x'); git('add', 'f'); git('commit', '-qm', 'i'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  for (const t of ['Documents/mine', 'box/tree', 'wt/linked', 'wt/idle']) git('worktree', 'add', '-q', '--detach', join(home, t));
  renameSync(join(home, 'box'), join(home, 'Documents/box')); symlinkSync('Documents/box', join(home, 'box')); // registered by a name that leads into a personal folder
  symlinkSync('wt/linked', join(home, 'now'));
  const bin = join(home, 'bin'); mkdirSync(bin);
  const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake('ps', `echo 'bun ${join(home, 'now')}/run.ts'`);
  fake('lsof', `echo 'n${join(home, 'Pictures/Photos Library.photoslibrary/db')}'`);
  const code = `import { reclaimWorktrees } from ${JSON.stringify(join(import.meta.dir, 'worktree-reclaim.ts'))};
const run = more => reclaimWorktrees({ repoGit: ${JSON.stringify(join(repo, '.git'))}, originMain: 'refs/remotes/origin/main', stateRoot: ${JSON.stringify(join(home, 'state'))},
  policy: { minAgeH: 0, maxPerRun: 9, keepPrefixes: [], countMax: 1 }, apply: true, nowMs: Date.now() + 60000, ...more }); // 출처: #53909 not-policy: test limit, more than the folders this test makes
const source = run({ apply: false, source: { home: ${JSON.stringify(home)}, pathPatterns: ['Documents/*', 'box/*'] } });
console.log(JSON.stringify({ ...run({}), sourceKept: source.kept }));`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  const run = JSON.parse(r.stdout.trim().split('\n').pop() ?? r.stderr) as { removed: string[]; kept: Record<string, number>; sourceKept: Record<string, number> };
  expect(run.removed).toEqual([join(home, 'wt/idle')]);
  expect(run.kept).toMatchObject({ 'in a personal folder': 2, 'a process works in it': 1 });
  expect(run.sourceKept).toEqual({ 'in a personal folder': 2 });
  expect([existsSync(join(home, 'Documents/mine')), existsSync(join(home, 'Documents/box/tree')), existsSync(join(home, 'wt/linked')), existsSync(join(home, 'wt/idle'))]).toEqual([true, true, true, false]);
}, 30_000);

test('a door step that does not answer TERM ends with its children when its time is over, and says why', () => {
  const bin = join(root, 'door-bin'); mkdirSync(bin);
  const child = join(root, 'child.pid');
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\ntrap '' TERM\nsleep 30 &\necho $! > '${child}'\nwait\nsleep 30\n`); chmodSync(join(bin, 'ssh'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const t = Date.now();
    const r = liveDoorExec(['ssh', 'nowhere', 'true'], { timeoutSec: 1, detach: false });
    expect(Date.now() - t).toBeLessThan(10_000);
    expect(r.status).toBeNull();
    expect(r.out).toContain('no end within 1 s');
    const pid = spawnSync('cat', [child], { encoding: 'utf8' }).stdout.trim();
    const state = spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout.trim();
    expect(state === '' || state.startsWith('Z')).toBe(true);
  } finally { process.env.PATH = path; }
}, 20_000);
