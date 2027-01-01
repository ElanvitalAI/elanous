import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keySearchPaths, snapshotCheckpoint, type CheckpointGit } from './spot-checkpoint.js';

const key = (last: string) => `AKIA${'A'.repeat(15)}${last}`, REF = 'refs/elanous-checkpoint/G', long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'key-search-')), dir = join(root, 'r'), asked: string[][] = [];
  const git: CheckpointGit = (args, env = {}) => { asked.push([...args]); return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }); };
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const put = (file: string, text: string) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), text); };
  const commit = (note: string) => { git(['add', '-A', '-f']); git(['commit', '-qm', note]); return git(['rev-parse', 'HEAD']).trim(); };
  put('.gitignore', 'ignored/\n'); put('old.txt', long); put('ignored/kept.txt', 'plain'); put('fixture.txt', key('F')); put('untouched.txt', key('U'));
  const base = commit('base'); git(['update-ref', 'refs/remotes/origin/main', base]); git(['checkout', '-qb', 'body']);
  let n = 0;
  const save = (g: CheckpointGit = git, baseSha = base) => snapshotCheckpoint({ goalId: 'G', baseSha, reason: 'x', refPrefix: 'refs/elanous-checkpoint/', git: g, tmpIndex: join(root, `index${n++}`), force: true, neverCopy: ['**/*.pem'], downloads: () => [] });
  return { root, dir, git, asked, put, commit, base, save, done: () => rmSync(root, { recursive: true, force: true }) };
}
/** The search as it was until 12-31: every file of the tree. */
const whole = (git: CheckpointGit): CheckpointGit => (args, env) => git(args[0] === 'grep' && args.includes('-lzE') && args.includes('--cached') ? args.slice(0, args.indexOf('--')) : args, env);

test('the search of the changed files finds what the search of the whole tree found: renamed, untracked, changed, and ignored but tracked', () => {
  const r = repo();
  try {
    renameSync(join(r.dir, 'old.txt'), join(r.dir, 'new name.txt')); r.put('new name.txt', `${long}\n${key('R')}`);
    r.put('untracked/é[1]*.txt', key('N')); r.put('ignored/kept.txt', key('I')); r.put('fixture.txt', `${key('F')}\nmore`); r.put('fine.txt', 'work');
    for (const git of [r.git, whole(r.git)]) {
      const s = r.save(git);
      expect(s.line).toContain('CHECKPOINT G');
      expect(r.git(['ls-tree', '-rz', '--name-only', s.head!]).split('\0').filter(Boolean).sort()).toEqual(['.gitignore', 'fine.txt', 'fixture.txt', 'ignored/kept.txt', 'untouched.txt']);
      expect(r.git(['show', `${s.head}:ignored/kept.txt`])).toBe('plain');
      expect(r.git(['log', '-p', '--format=', s.head!, `^${r.base}`])).not.toMatch(/AKIAA{15}[RNI]/);
    }
    const [mine, all] = r.asked.filter(a => a[0] === 'grep' && a.includes('--cached') && a.includes('-lzE'));
    expect(mine!.filter(a => a.startsWith(':(literal)')).sort()).toEqual([':(literal)fine.txt', ':(literal)fixture.txt', ':(literal)ignored/kept.txt', ':(literal)new name.txt', ':(literal)untracked/é[1]*.txt']);
    expect(all).not.toContain('--');
  } finally { r.done(); }
});

test('a key that was committed and deleted again keeps the commits here: the copy hangs on main', () => {
  const r = repo();
  try {
    r.put('gone.txt', key('G')); r.commit('with a key'); rmSync(join(r.dir, 'gone.txt')); r.put('work.txt', 'work'); r.commit('without it');
    for (const git of [r.git, whole(r.git)]) {
      const s = r.save(git);
      expect(r.git(['rev-parse', `${s.head}^`]).trim()).toBe(r.base);
      expect(r.git(['show', `${s.head}:work.txt`])).toBe('work');
    }
  } finally { r.done(); }
});

test('a body that goes on from another commit and took main in: main\'s own commits are not searched, its own still are', () => {
  const r = repo();
  try {
    r.put('first.txt', 'first'); const handed = r.commit('of the body before');
    r.git(['checkout', '-q', 'main']); r.put('fixture2.txt', key('M')); r.commit('a made-up key in a test on main'); r.git(['update-ref', 'refs/remotes/origin/main', 'main']);
    r.git(['checkout', '-q', 'body']); r.git(['merge', '-q', '--no-edit', 'main']); r.put('second.txt', 'second'); const head = r.commit('work');
    expect(r.git(['rev-parse', `${r.save(r.git, handed).head}^`]).trim()).toBe(head);   // the commits go too
    r.put('gone.txt', key('G')); r.commit('with a key'); rmSync(join(r.dir, 'gone.txt')); r.commit('without it');
    expect(r.git(['rev-parse', `${r.save(r.git, handed).head}^`]).trim()).toBe(handed);
  } finally { r.done(); }
});

test('without a list of the changed files no copy is made, and a name git could not spell has the whole tree searched', () => {
  const r = repo();
  try {
    r.put('work.txt', key('W'));
    const s = r.save((args, env) => { if (args[0] === 'diff' && args.includes('--diff-filter=d')) throw new Error('no list'); return r.git(args, env); });
    expect(s).toMatchObject({ ref: null, head: null }); expect(s.line).toContain('checkpoint failed: no list');
    expect(() => r.git(['rev-parse', '--verify', '-q', REF])).toThrow();
    expect(keySearchPaths(['a', 'b\uFFFD'])).toEqual([[]]);
    expect(keySearchPaths([''])).toEqual([]);
    expect(keySearchPaths(Array.from({ length: 1001 }, (_, i) => `f${i}`)).map(g => g.length)).toEqual([500, 500, 1]);
  } finally { r.done(); }
});
