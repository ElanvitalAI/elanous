// TEST-GONE-ASKED-ONCE over a real repository: how often main is walked, and that no answer is older than main.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { testSubjects } from './test-subject.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = mkdtempSync(join(tmpdir(), 'test-subject-')), repo = join(root, 'repo'); dirs.push(root); mkdirSync(repo); mkdirSync(join(root, 'land-graph'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (name: string) => { git('add', '-A'); git('commit', '-qm', name, '--allow-empty'); const sha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', sha); return sha; };
  const put = (file: string, text = file.repeat(20)) => writeFileSync(join(repo, file), text);
  const real = gitAt(repo), calls: string[] = [];
  const spy: GitRun = ((args: string[], ...rest: unknown[]) => { calls.push(args.filter(a => a !== '-c' && a !== 'core.quotePath=false').slice(0, 2).join(' ')); return (real as (...a: unknown[]) => ReturnType<GitRun>)(args, ...rest); }) as GitRun;
  /** One tick of a process of its own. */
  const tick = (ids: string[], run: GitRun = spy) => { calls.length = 0; const said = ids.map(testSubjects(root, run, ids)); return { said, walks: calls.filter(c => c.startsWith('log ')), calls: calls.length }; };
  return { root, repo, git, commit, put, tick, real };
}

test('a file that main never held is walked once, and then only the new commits', () => {
  const w = world(); w.put('a.test.ts'); const one = w.commit('one'), ids = ['never.test.ts > x', 'a.test.ts > y'];
  expect(w.tick(['/tmp/x.test.ts > x', '../y.test.ts > y', ':z.test.ts > z'])).toMatchObject({ said: [undefined, undefined, undefined], calls: 0 });
  expect(w.tick(ids)).toMatchObject({ said: [undefined, undefined], walks: [`log ${one}`] });
  expect(w.tick(ids)).toEqual({ said: [undefined, undefined], walks: [], calls: 2 });
  const two = w.commit('two');
  expect(w.tick(ids).walks).toEqual([`log ${one}..${two}`]);
});

test('a removal, a return, a second removal and a rename are each seen at the commit that makes them', () => {
  const w = world(), id = 'a.test.ts > y'; w.put('a.test.ts'); w.commit('one');
  expect(w.tick([id]).said).toEqual([undefined]);
  rmSync(join(w.repo, 'a.test.ts')); const gone = w.commit('gone');
  expect(w.tick([id]).said).toEqual([{ removed: gone }]);
  w.commit('later');
  expect(w.tick([id]).said).toEqual([{ removed: gone }]);
  w.put('a.test.ts'); w.commit('back');
  expect(w.tick([id]).said).toEqual([undefined]);
  renameSync(join(w.repo, 'a.test.ts'), join(w.repo, 'b.test.ts')); w.commit('renamed');
  expect(w.tick([id]).said).toEqual([{ renamedTo: 'b.test.ts > y' }]);
});

test('files that are gone are looked for in one walk together', () => {
  const w = world(), files = ['a.test.ts', 'b.test.ts', 'c.test.ts']; for (const f of files) w.put(f); w.commit('one');
  rmSync(join(w.repo, 'a.test.ts')); const a = w.commit('a'); rmSync(join(w.repo, 'b.test.ts')); renameSync(join(w.repo, 'c.test.ts'), join(w.repo, 'd.test.ts')); const b = w.commit('b and c');
  expect(w.tick(files.map(f => `${f} > x`))).toMatchObject({ said: [{ removed: a }, { removed: b }, { renamedTo: 'd.test.ts > x' }], walks: [`log ${b}`] });
});

test('what git could not say is not kept, and a main that was set back is walked whole', () => {
  const w = world(), id = 'a.test.ts > y'; w.put('a.test.ts'); const one = w.commit('one'); rmSync(join(w.repo, 'a.test.ts')); const gone = w.commit('gone');
  const broken: GitRun = ((args: string[], ...rest: unknown[]) => args.includes('log') ? { ...w.real(['--version']), status: 128, stdout: '' } : (w.real as (...a: unknown[]) => ReturnType<GitRun>)(args, ...rest)) as GitRun;
  expect(w.tick([id], broken).said).toEqual([undefined]);
  expect(w.tick([id])).toMatchObject({ said: [{ removed: gone }], walks: [`log ${gone}`] });
  w.git('reset', '-q', '--hard', one); rmSync(join(w.repo, 'a.test.ts')); const other = w.commit('gone another way');
  expect(w.tick([id])).toMatchObject({ said: [{ removed: other }], walks: [`log ${other}`] });
  writeFileSync(join(w.root, 'land-graph/known-test-subjects.json'), '{ half');
  expect(w.tick([id]).said).toEqual([{ removed: other }]);
});
