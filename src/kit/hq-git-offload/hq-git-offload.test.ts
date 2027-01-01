// HQ-GIT-FETCH-OFFLOAD (0.4.9 P0 · 대표 12-09 00:3x) scenes. RED before: the HQ packed every gate push itself (pack-objects
// 60–70% each, 14.9 pushes/min · 73% of a core on average over a 10-min ps sample) and re-ran the same SHA-keyed reads
// (diff A...B · merge-base · rev-list --count) on every wake. GREEN: the host seeds its mirror from the forge, the HQ pushes
// only HQ-only commits · a pure read is computed once and served from the shared git-read cache.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seedGateRefsFromForge, runOnRemote, type ExecResult, type GateRemoteRunner } from '../../self-implement/gate-remote.js';
import { memoizeGit, mirrorSeedScript, parseHqGitOffloadPolicy, parseSeeded, pureShape, type HqGitOffloadPolicy } from './index.js';

const POLICY = parseHqGitOffloadPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/hq-git-offload.yaml'), 'utf8'),
  readFileSync(resolve(import.meta.dir, '../../../graphs/policies/git-hygiene.yaml'), 'utf8'));
const A = 'a'.repeat(40); const B = 'b'.repeat(40); const C = 'c'.repeat(40);
const tmp: string[] = [];
const mk = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmp.push(d); return d; };
afterAll(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

test('policy: forge URL comes from git-hygiene.yaml · both features on · shapes listed', () => {
  expect(POLICY.mirror_seed.enabled).toBe(true);
  expect(POLICY.mirror_seed.forge_url).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/);
  expect(POLICY.git_memo.enabled).toBe(true);
  expect(Object.keys(POLICY.git_memo.commands).sort()).toEqual(['diff', 'diff-tree', 'log', 'ls-tree', 'merge-base', 'merge-tree', 'rev-list', 'rev-parse', 'show']);
});

test('spot bundle advisory preserves a valid policy and does not guess malformed values', () => {
  expect(POLICY.spot_source?.bundle_advisory_bytes).toBe(2_400_000);
  expect(parseHqGitOffloadPolicy('spot_source: { bundle_advisory_bytes: 1 }', null).spot_source?.bundle_advisory_bytes).toBe(1);
  for (const value of ['0', '-1', '1.5', 'unknown', 'null'])
    expect(parseHqGitOffloadPolicy(`spot_source: { bundle_advisory_bytes: ${value} }`, null).spot_source).toBeUndefined();
  expect(parseHqGitOffloadPolicy('{}', null).spot_source).toBeUndefined();
});

test('pure shapes: SHA reads yes · working-tree diff, pathspecs, unknown flags, other commands no', () => {
  const c = POLICY.git_memo.commands;
  expect(pureShape(['diff', '--name-only', `${A}...${B}`], c)).not.toBeNull();
  expect(pureShape(['merge-base', 'origin/main', B], c)).not.toBeNull();
  expect(pureShape(['merge-base', '--is-ancestor', A, B], c)).not.toBeNull();
  expect(pureShape(['rev-list', '--count', `${A}..${B}`], c)).not.toBeNull();
  expect(pureShape(['rev-list', `${A}..${B}`], c)).toBeNull();          // unbounded output: --count required
  expect(pureShape(['diff', '--name-only', 'HEAD'], c)).toBeNull();      // compares the working tree
  expect(pureShape(['diff', A, B, '--', 'src'], c)).toBeNull();          // pathspec
  expect(pureShape(['diff', '--stat=200', A, B], c)).toBeNull();         // flag not listed
  expect(pureShape(['show', A], c)).toBeNull();
  expect(pureShape(['diff', `${A}:x`, B], c)).toBeNull();                // blob path
});

test('memo: the second identical read is served without running git · symbolic revs are pinned to SHAs first', () => {
  const dir = mk('hq-git-memo-');
  let runs = 0; let tip = A;
  // main and B part at A, wherever main goes · a diff against main is a diff from there (TRAIN-PICKS-IN-SECONDS)
  const run = (_cwd: string, args: readonly string[]) => { if (args[0] === 'merge-base') return { status: 0, stdout: `${A}\n`, stderr: '' }; runs++; return { status: 0, stdout: `files of ${args.at(-1)} @${tip}\n`, stderr: '' }; };
  const resolveRevs = (_cwd: string, revs: string[]) => revs.map((r) => (r === 'origin/main' ? tip : /^[0-9a-f]{40}$/.test(r) ? r : C));
  const git = memoizeGit(run, { policy: POLICY, dir, resolve: resolveRevs, shallow: () => 'full' });
  const first = git('/repo', ['diff', '--name-only', `origin/main...${B}`]);
  const second = git('/repo', ['diff', '--name-only', `origin/main...${B}`]);
  expect(runs).toBe(1);
  expect(second.stdout).toBe(first.stdout);
  tip = C; // main moved and the two still part at A: the same diff
  git('/repo', ['diff', '--name-only', `origin/main...${B}`]);
  expect(runs).toBe(1);
  git('/repo', ['diff', '--name-only', `origin/main..${B}`]); // the two tips themselves: computed for the new main
  expect(runs).toBe(2);
  git('/other-repo', ['diff', '--name-only', `${A}...${B}`]); // another repo (maybe shallow) never shares an answer
  git('/repo', ['diff', '--name-only', `${A}...${B}`]); // = the first read once origin/main was pinned to A → served
  expect(runs).toBe(3);
});

test('memo: failures are never stored · `merge-base --is-ancestor` «no» (exit 1) is · non-pure reads pass through', () => {
  const dir = mk('hq-git-memo-');
  let runs = 0; let status = 128;
  const git = memoizeGit((_c: string, a: readonly string[]) => { runs++; return { status: a.includes('--is-ancestor') ? 1 : status, stdout: '', stderr: 'x' }; }, { policy: POLICY, dir, resolve: (_c: string, revs: string[]) => (revs.includes('origin/main') ? null : revs), shallow: () => 'full' });
  git('/r', ['merge-base', A, B]); git('/r', ['merge-base', A, B]);
  expect(runs).toBe(2);
  status = 0; git('/r', ['merge-base', A, B]); git('/r', ['merge-base', A, B]);
  expect(runs).toBe(3);
  expect(git('/r', ['merge-base', '--is-ancestor', A, B]).status).toBe(1);
  expect(git('/r', ['merge-base', '--is-ancestor', A, B]).status).toBe(1);
  expect(runs).toBe(4);
  git('/r', ['merge-base', 'origin/main', B]); git('/r', ['merge-base', 'origin/main', B]); // unresolvable rev → pass
  expect(runs).toBe(6);
  const off = memoizeGit((_c: string, _a: readonly string[]) => { runs++; return { status: 0, stdout: '', stderr: '' }; },
    { policy: { ...POLICY, git_memo: { ...POLICY.git_memo, enabled: false } }, dir, shallow: () => 'full' });
  off('/r', ['merge-base', A, C]); off('/r', ['merge-base', A, C]);
  expect(runs).toBe(8);
});

test('memo: a timed-out read is returned and retried, never cached as success', () => {
  const dir = mk('hq-git-memo-timeout-');
  let runs = 0;
  const git = memoizeGit((_cwd: string, _args: readonly string[]) => {
    runs++;
    return { status: null, stdout: '', stderr: 'timed out' };
  }, { policy: POLICY, dir, resolve: (_cwd: string, revs: string[]) => revs, shallow: () => 'full' });
  expect(git('/r', ['merge-base', A, B])).toEqual({ status: null, stdout: '', stderr: 'timed out' });
  expect(git('/r', ['merge-base', A, B])).toEqual({ status: null, stdout: '', stderr: 'timed out' });
  expect(runs).toBe(2);
});

test('memo on a real repo: merge-base · rev-list --count · diff answers equal a direct git run', () => {
  const repo = mk('hq-git-real-');
  const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(repo, 'a'), '1'); g('add', '.'); g('commit', '-qm', 'a');
  g('checkout', '-qb', 'pr'); writeFileSync(join(repo, 'b'), '1'); g('add', '.'); g('commit', '-qm', 'b');
  g('checkout', '-q', 'main'); writeFileSync(join(repo, 'c'), '1'); g('add', '.'); g('commit', '-qm', 'c');
  let runs = 0;
  const git = memoizeGit((cwd: string, args: readonly string[]) => { runs++; const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; },
    { policy: POLICY, dir: mk('hq-git-memo-') });
  for (const args of [['merge-base', 'main', 'pr'], ['rev-list', '--count', 'pr..main'], ['diff', '--name-only', 'main...pr']]) {
    const direct = g(...args).stdout;
    expect(git(repo, args).stdout).toBe(direct);
    expect(git(repo, args).stdout).toBe(direct);
  }
  expect(runs).toBe(3);
});

// Review r1 (terra · must-fix) scenes — each RED on a5f2c7fc6ed3, GREEN here.
const realRepo = () => {
  const repo = mk('hq-git-real-');
  const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  const commit = (f: string) => { writeFileSync(join(repo, f), f); g('add', '.'); g('commit', '-qm', f); return g('rev-parse', 'HEAD').stdout.trim(); };
  return { repo, g, commit };
};
const direct = (cwd: string, args: readonly string[]) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };

test('r1 ref race: the command that runs is the SHA-pinned one — a ref moved after resolution cannot land under the old key', () => {
  const { repo, g, commit } = realRepo();
  const a = commit('a'); commit('b');
  const seen: string[][] = [];
  const git = memoizeGit((cwd: string, args: readonly string[]) => {
    g('update-ref', 'refs/heads/main', a); // main moves between resolution and run
    seen.push([...args]); return direct(cwd, args);
  }, { policy: POLICY, dir: mk('hq-git-memo-') });
  const out = git(repo, ['rev-list', '--count', 'main']);
  expect(seen[0]).toEqual(['rev-list', '--count', expect.stringMatching(/^[0-9a-f]{40}$/)]);
  expect(seen[0]![2]).not.toBe(a);   // pinned to the tip read before the move
  expect(out.stdout.trim()).toBe('2'); // = the answer for the SHA in the key, not for the moved ref
});

test('r1 implicit HEAD: `..B` / `A..` are never cached (an empty side is HEAD)', () => {
  const { repo, commit } = realRepo();
  const a = commit('a'); commit('b');
  let runs = 0;
  const git = memoizeGit((cwd: string, args: readonly string[]) => { runs++; return direct(cwd, args); }, { policy: POLICY, dir: mk('hq-git-memo-') });
  git(repo, ['rev-list', '--count', `..${a}`]); git(repo, ['rev-list', '--count', `..${a}`]);
  git(repo, ['diff', '--name-only', `${a}..`]); git(repo, ['diff', '--name-only', `${a}..`]);
  expect(runs).toBe(4);
});

test('r1 flag order: `--name-only --numstat` and `--numstat --name-only` are two keys, each equal to direct git', () => {
  const { repo, commit } = realRepo();
  const a = commit('a'); const b = commit('b');
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const one = ['diff', '--name-only', '--numstat', a, b]; const two = ['diff', '--numstat', '--name-only', a, b];
  expect(git(repo, one).stdout).toBe(direct(repo, one).stdout);
  expect(git(repo, two).stdout).toBe(direct(repo, two).stdout);
  expect(git(repo, one).stdout).toBe(direct(repo, one).stdout);
});

test('r1 shallow deepen: a cached history read is recomputed once the clone is deepened', () => {
  const { repo, commit } = realRepo();
  commit('a'); commit('b'); commit('c');
  const shallow = join(mk('hq-git-shallow-'), 'clone');
  spawnSync('git', ['clone', '-q', '--depth', '1', `file://${repo}`, shallow]);
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['rev-list', '--count', 'HEAD'];
  expect(git(shallow, args).stdout.trim()).toBe('1');
  spawnSync('git', ['-C', shallow, 'fetch', '-q', '--unshallow']);
  expect(git(shallow, args).stdout.trim()).toBe(direct(shallow, args).stdout.trim());
  expect(git(shallow, args).stdout.trim()).toBe('3');
});

// Review r2 (terra · must-fix) scenes.
test('r2 diff config: a cached file list follows a diff.renames change (repo config is in the key)', () => {
  const { repo, g } = realRepo();
  writeFileSync(join(repo, 'old.txt'), 'same content for a rename\n'.repeat(20)); g('add', '.'); g('commit', '-qm', 'a');
  const a = g('rev-parse', 'HEAD').stdout.trim();
  g('mv', 'old.txt', 'new.txt'); g('commit', '-qm', 'mv');
  const b = g('rev-parse', 'HEAD').stdout.trim();
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['diff', '--name-status', a, b];
  g('config', 'diff.renames', 'false');
  expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
  g('config', 'diff.renames', 'true');
  expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
  expect(git(repo, args).stdout).toMatch(/^R/);
});

test('r2 replace refs: a repo with refs/replace is never cached (ancestry follows the replacement like direct git)', () => {
  const { repo, g, commit } = realRepo();
  const a = commit('a'); const b = commit('b'); const c = commit('c');
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['rev-list', '--count', c];
  expect(git(repo, args).stdout.trim()).toBe('3');
  g('replace', '--graft', b); // b now has no parent → history of c is 2
  expect(git(repo, args).stdout.trim()).toBe(direct(repo, args).stdout.trim());
  expect(git(repo, args).stdout.trim()).toBe('2');
  void a;
});

test('r2 GIT_DIR in the environment: never cached, never resolved against the other repo', () => {
  const { repo, commit } = realRepo();
  const other = realRepo(); other.commit('x');
  commit('a');
  let runs = 0;
  const git = memoizeGit((cwd: string, args: readonly string[]) => { runs++; return direct(cwd, args); }, { policy: POLICY, dir: mk('hq-git-memo-') });
  const prev = process.env.GIT_DIR;
  process.env.GIT_DIR = join(other.repo, '.git');
  try { git(repo, ['merge-base', 'main', 'main']); git(repo, ['merge-base', 'main', 'main']); }
  finally { if (prev === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = prev; }
  expect(runs).toBe(2);
});

// Review r3 (terra · must-fix) scenes.
test('r3 grafts: a repo with info/grafts is never cached (ancestry follows the graft like direct git)', () => {
  const { repo, g, commit } = realRepo();
  commit('a'); const b = commit('b'); const c = commit('c');
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['rev-list', '--count', c];
  expect(git(repo, args).stdout.trim()).toBe('3');
  writeFileSync(join(repo, '.git', 'info', 'grafts'), `${b}\n`);
  expect(git(repo, args).stdout.trim()).toBe(direct(repo, args).stdout.trim());
  void g;
});

test('r3 sub-directory .gitattributes in a checkout: content-level diff (--numstat) follows it like direct git', () => {
  const { repo, g } = realRepo();
  mkdirSync(join(repo, 'sub'));
  writeFileSync(join(repo, 'sub', 'f.dat'), 'line\n'); g('add', '.'); g('commit', '-qm', 'a');
  const a = g('rev-parse', 'HEAD').stdout.trim();
  writeFileSync(join(repo, 'sub', 'f.dat'), 'line\nmore\n'); g('add', '.'); g('commit', '-qm', 'b');
  const b = g('rev-parse', 'HEAD').stdout.trim();
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['diff', '--numstat', a, b];
  expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
  writeFileSync(join(repo, 'sub', '.gitattributes'), '*.dat binary\n');
  expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
  expect(git(repo, args).stdout).toMatch(/^-\t-\t/);
});

// Review r4 (terra · must-fix) scenes.
test('r4 include.path: a repo whose config includes another file is never cached (diff.renames there is followed)', () => {
  const { repo, g } = realRepo();
  writeFileSync(join(repo, 'old.txt'), 'same content for a rename\n'.repeat(20)); g('add', '.'); g('commit', '-qm', 'a');
  const a = g('rev-parse', 'HEAD').stdout.trim();
  g('mv', 'old.txt', 'new.txt'); g('commit', '-qm', 'mv');
  const b = g('rev-parse', 'HEAD').stdout.trim();
  const inc = join(mk('hq-git-inc-'), 'inc.cfg');
  writeFileSync(inc, '[diff]\n\trenames = false\n');
  g('config', 'include.path', inc);
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['diff', '--name-status', a, b];
  expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
  writeFileSync(inc, '[diff]\n\trenames = true\n');
  expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
});

test('r4 pruned object: a cached answer for a SHA the repo no longer has fails like direct git', () => {
  const { repo, g, commit } = realRepo();
  const a = commit('a');
  g('checkout', '-qb', 'side'); const s = commit('s'); g('checkout', '-q', 'main');
  const git = memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') });
  const args = ['merge-base', a, s];
  expect(git(repo, args).status).toBe(0);
  g('branch', '-qD', 'side'); g('reflog', 'expire', '--expire=now', '--all'); g('gc', '-q', '--prune=now');
  expect(direct(repo, args).status).not.toBe(0);
  expect(git(repo, args).status).toBe(direct(repo, args).status);
});

// GIT-MEMO-FREE-PIN: the pin itself was one git start per remembered read, so a hit cost as much as asking git.
/** The git commands started while `f` runs (git's own trace). */
const started = (f: () => void): string[] => {
  const file = join(mk('hq-git-trace-'), 't'); process.env.GIT_TRACE2_EVENT = file;
  try { f(); } finally { delete process.env.GIT_TRACE2_EVENT; }
  try { return readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"event":"start"')).map((l) => (JSON.parse(l) as { argv: string[] }).argv.find((a, i) => i > 0 && !a.startsWith('-') && !a.startsWith('/'))!); }
  catch { return []; }
};
const trainRepo = () => {
  const r = realRepo();
  const main = r.commit('a'); r.g('checkout', '-qb', 'pr'); const head = r.commit('b'); r.g('checkout', '-q', 'main');
  r.g('update-ref', 'refs/remotes/origin/main', main);
  return { ...r, main, head, git: memoizeGit((cwd: string, args: readonly string[]) => direct(cwd, args), { policy: POLICY, dir: mk('hq-git-memo-') }) };
};
const TRAIN_DIFF = (head: string) => ['diff', '--name-only', '-z', '--no-renames', `origin/main...${head}`];

test('free pin: the train read of a PR it has seen starts no git at all, and a moved main is followed at once', () => {
  for (const pack of [false, true]) {
    const { repo, g, commit, head, git } = trainRepo();
    if (pack) { g('pack-refs', '--all'); g('gc', '-q'); }
    expect(started(() => { expect(git(repo, TRAIN_DIFF(head)).stdout).toBe('b\0'); })).toEqual(['rev-parse', 'merge-base', 'diff']);
    expect(started(() => { expect(git(repo, TRAIN_DIFF(head)).stdout).toBe('b\0'); })).toEqual([]);
    expect(started(() => { git(repo, ['merge-base', 'refs/remotes/origin/main', head]); })).toEqual([]);   // the diff has asked it
    const next = commit('c'); g('merge', '-q', '--no-edit', 'pr'); g('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const now = direct(repo, TRAIN_DIFF(head)).stdout;
    expect(now).toBe('');   // the PR is in main now
    expect(started(() => { expect(git(repo, TRAIN_DIFF(head)).stdout).toBe(now); })).toEqual(['rev-parse', 'merge-base', 'diff']);
    expect(git(repo, ['merge-base', 'origin/main', head]).stdout.trim()).toBe(head);
    expect(next).not.toBe(head);
  }
});

test('free pin: another ref that answers to `origin/main` first is read as git reads it', () => {
  for (const packed of [false, true]) {
    const { repo, g, head, git } = trainRepo();
    git(repo, ['merge-base', 'origin/main', head]);
    g('update-ref', 'refs/tags/origin/main', head); if (packed) g('pack-refs', '--all');
    const args = ['rev-list', '--count', 'origin/main'];
    expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
    expect(git(repo, args).stdout.trim()).toBe('2');
  }
});

test('free pin: a commit seen before and then pruned from a pack fails like direct git; one that a fetch leaves alone is not asked again', () => {
  const { repo, g, main, head, git } = trainRepo();
  g('gc', '-q');
  const args = ['merge-base', main, head];
  expect(git(repo, args).status).toBe(0);
  const other = realRepo(); other.commit('z'); other.g('gc', '-q');
  g('fetch', '-q', '--keep', other.repo, 'main:refs/heads/z');            // adds a pack, takes none away
  expect(started(() => { expect(git(repo, args).status).toBe(0); })).toEqual([]);
  g('update-ref', '-d', 'refs/heads/pr'); g('reflog', 'expire', '--expire=now', '--all');
  for (const f of readdirSync(join(repo, '.git/objects/pack'))) if (f.endsWith('.keep')) rmSync(join(repo, '.git/objects/pack', f));
  g('gc', '-q', '--prune=now');
  expect(direct(repo, args).status).not.toBe(0);
  expect(git(repo, args).status).toBe(direct(repo, args).status);
});

// SHOWN-TO-ALL: every look at the pull requests is a process of its own, so what one was shown was forgotten and asked again.
test('shown to all: the next process starts no git for what the last one saw, follows a moved main, and asks again after a prune', () => {
  const { repo, g, commit, main, head } = trainRepo();
  g('gc', '-q');
  const cache = mk('hq-git-shown-'), file = join(mk('hq-git-shown-s-'), 's.ts');
  writeFileSync(file, `import { memoizeGit } from ${JSON.stringify(resolve(import.meta.dir, 'index.ts'))};
import { spawnSync } from 'node:child_process';
const git = memoizeGit((cwd: string, args: readonly string[]) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; });
const [repo, head] = process.argv.slice(2);
console.log(JSON.stringify([['rev-parse', '--verify', 'origin/main^{commit}'], ['rev-parse', '--verify', head + '^{commit}'], ['merge-base', 'origin/main', head]].map(a => { const r = git(repo!, a); return [r.status, r.stdout.trim()]; })));`);
  const look = (): { said: [number, string][]; git: string[] } => {
    let said: [number, string][] = [];
    const git = started(() => {
      const r = spawnSync(process.execPath, [file, repo, head], { encoding: 'utf8', env: { ...process.env, ELANOUS_GIT_READ_CACHE_DIR: cache } });
      expect(r.stderr).toBe(''); said = JSON.parse(r.stdout) as [number, string][];
    });
    return { said, git };
  };
  const first = look();
  expect(first.said).toEqual([[0, main], [0, head], [0, main]]);
  expect(first.git).toContain('merge-base');
  expect(look()).toEqual({ said: first.said, git: [] });
  const next = commit('c'); g('update-ref', 'refs/remotes/origin/main', next);
  expect(look().said).toEqual([[0, next], [0, head], [0, main]]);
  g('update-ref', '-d', 'refs/heads/pr'); g('reflog', 'expire', '--expire=now', '--all'); g('gc', '-q', '--prune=now');
  expect(look().said.map(x => x[0])).toEqual([0, 128, 128]);
});

// Review r5 (terra · must-fix) scene.
test('r5 GIT_CONFIG_GLOBAL: a config named by the environment is never cached (its diff.renames is followed)', () => {
  const { repo, g } = realRepo();
  writeFileSync(join(repo, 'old.txt'), 'same content for a rename\n'.repeat(20)); g('add', '.'); g('commit', '-qm', 'a');
  const a = g('rev-parse', 'HEAD').stdout.trim();
  g('mv', 'old.txt', 'new.txt'); g('commit', '-qm', 'mv');
  const b = g('rev-parse', 'HEAD').stdout.trim();
  const cfg = join(mk('hq-git-cfg-'), 'global.cfg');
  writeFileSync(cfg, '[diff]\n\trenames = false\n');
  let runs = 0;
  const git = memoizeGit((cwd: string, args: readonly string[]) => { runs++; return direct(cwd, args); }, { policy: POLICY, dir: mk('hq-git-memo-') });
  const prev = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = cfg;
  try {
    const args = ['diff', '--name-status', a, b];
    expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
    writeFileSync(cfg, '[diff]\n\trenames = true\n');
    expect(git(repo, args).stdout).toBe(direct(repo, args).stdout);
    expect(runs).toBe(2);
  } finally { if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = prev; }
});

// ── ① mirror seed ──

function fakeRunner(ssh: (script: string) => { rc: number; stdout: string }): GateRemoteRunner & { pushes: string[][]; scripts: string[] } {
  const pushes: string[][] = []; const scripts: string[] = [];
  return {
    pushes, scripts,
    local(_cmd, args) {
      if (args[0] === 'push') { pushes.push(args.slice(3)); return { rc: 0, stdout: '', stderr: '' } satisfies ExecResult; }
      if (args[0] === 'rev-parse') return { rc: 0, stdout: `${args.at(-1)!.startsWith('HEAD') ? A : B}\n`, stderr: '' };
      if (args[0] === 'config') return { rc: 1, stdout: '', stderr: '' };
      return { rc: 0, stdout: '', stderr: '' };
    },
    ssh(_host, script) { scripts.push(script); return { rc: 0, stdout: '', stderr: '\n__GATE_REMOTE_RC=0\n' }; },
    seed(_host, script) { scripts.push(script); const r = ssh(script); return { rc: r.rc, stdout: r.stdout, stderr: '' }; },
  };
}

test('seed: everything the forge has → the HQ pushes nothing (RED before: one HQ push of every gate SHA per run)', () => {
  const r = fakeRunner(() => ({ rc: 0, stdout: `__GATE_SEEDED=${A}\n__GATE_SEEDED=${B}\n` }));
  const out = runOnRemote({ repo: '/r', host: 'spot-x', mirror: '~/mirror/elanous-agent.git', argv: ['true'] }, r);
  expect(out.kind).toBe('ran');
  expect(r.pushes).toHaveLength(0);
});

test('seed: an HQ-only commit is the only thing pushed · a failed seed ssh = the old full push', () => {
  const partial = fakeRunner(() => ({ rc: 0, stdout: `__GATE_SEEDED=${B}\n` }));
  runOnRemote({ repo: '/r', host: 'spot-x', mirror: '~/mirror/elanous-agent.git', argv: ['true'] }, partial);
  expect(partial.pushes).toEqual([[`${A}:refs/elanous/gate/${A}`]]);
  const down = fakeRunner(() => ({ rc: 255, stdout: '' }));
  runOnRemote({ repo: '/r', host: 'spot-x', mirror: '~/mirror/elanous-agent.git', argv: ['true'] }, down);
  expect(down.pushes).toEqual([[`${A}:refs/elanous/gate/${A}`, `${B}:refs/elanous/gate/${B}`]]);
  const off: HqGitOffloadPolicy = { ...POLICY, mirror_seed: { ...POLICY.mirror_seed, enabled: false } };
  expect(seedGateRefsFromForge(down, { host: 'h', mirror: '~/m.git', shas: [A, C] }, off)).toEqual([A, C]);
});

test('seed script on real repos: the host fetches the forge by SHA and writes the gate refs; an unknown SHA is left for the HQ', () => {
  const forge = mk('hq-git-forge-');
  const g = (cwd: string, ...a: string[]) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });
  g(forge, 'init', '-q', '-b', 'main'); g(forge, 'config', 'user.email', 't@t'); g(forge, 'config', 'user.name', 't');
  writeFileSync(join(forge, 'f'), '1'); g(forge, 'add', '.'); g(forge, 'commit', '-qm', 'one');
  g(forge, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const sha = g(forge, 'rev-parse', 'HEAD').stdout.trim();
  const home = mk('hq-git-home-');
  const mirror = join(home, 'mirror.git');
  spawnSync('git', ['init', '-q', '--bare', mirror]);
  const url = POLICY.mirror_seed.forge_url!;
  const cfg = join(home, 'gitconfig');
  writeFileSync(cfg, `[url "${forge}"]\n\tinsteadOf = ${url}\n[protocol "file"]\n\tallow = always\n`);
  const script = mirrorSeedScript({ mirror, shas: [sha, C], forgeUrl: url });
  const run = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' } });
  expect(run.status).toBe(0);
  expect([...parseSeeded(run.stdout)]).toEqual([sha]);
  expect(g(mirror, 'rev-parse', `refs/elanous/gate/${sha}`).stdout.trim()).toBe(sha);
  expect(g(mirror, 'rev-parse', '--verify', '--quiet', `refs/elanous/gate/${C}`).status).not.toBe(0);
});

test('new shapes: rev-parse, diff-tree, rev-list --no-merges, log --format=%(trailers) accept only full SHAs without pathspecs and match plain git', () => {
  const c = POLICY.git_memo.commands;
  expect(pureShape(['rev-parse', `${A}^{commit}`, `${B}^{commit}`], c)).not.toBeNull();
  expect(pureShape(['rev-parse', `${A}^`], c)).not.toBeNull();
  expect(pureShape(['rev-parse', 'HEAD^{commit}'], c)).toBeNull();
  expect(pureShape(['rev-parse', A], c)).toBeNull();
  expect(pureShape(['diff-tree', '-r', '--no-commit-id', '--name-only', `${A}^`, A], c)).not.toBeNull();
  expect(pureShape(['diff-tree', '-r', 'origin/main^', 'origin/main'], c)).toBeNull();
  expect(pureShape(['diff-tree', '-r', `${A}^`, A, '--', 'src/a.ts'], c)).toBeNull();
  expect(pureShape(['rev-list', '--no-merges', B, `^${A}`], c)).not.toBeNull();
  expect(pureShape(['rev-list', '--no-merges', 'origin/main', `^${A}`], c)).toBeNull();
  expect(pureShape(['rev-list', '--no-merges', B], c)).toBeNull(); // unbounded
  expect(pureShape(['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${A}..${B}`], c)).not.toBeNull();
  expect(pureShape(['log', '--format=%(trailers)', 'origin/main..HEAD'], c)).toBeNull();
  expect(pureShape(['log', '--format=%H', `${A}..${B}`], c)).toBeNull();
  expect(pureShape(['log', '--format=%(trailers)', `${A}..${B}`, '--', 'file.txt'], c)).toBeNull();

  const repo = mk('hq-git-new-shapes-');
  const g = (a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'a.txt'), '1\n'); g(['add', '.']); g(['commit', '-qm', 'root\n\nCo-Authored-By: A <a@e>']);
  const root = g(['rev-parse', 'HEAD']).stdout.trim();
  writeFileSync(join(repo, 'b.txt'), '2\n'); g(['add', '.']); g(['commit', '-qm', 'c2\n\nCo-Authored-By: B <b@e>']);
  const c2 = g(['rev-parse', 'HEAD']).stdout.trim();
  writeFileSync(join(repo, 'c.txt'), '3\n'); g(['add', '.']); g(['commit', '-qm', 'c3\n\nCo-Authored-By: C <c@e>']);
  const c3 = g(['rev-parse', 'HEAD']).stdout.trim();

  const dir = mk('hq-git-new-cache-');
  let spawns = 0;
  const memo = memoizeGit((cwd, args) => {
    spawns++;
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  }, { policy: POLICY, dir });

  const queries: string[][] = [
    ['rev-parse', `${c2}^{commit}`, `${c3}^{commit}`],
    ['rev-parse', `${c3}^`],
    ['diff-tree', '-r', '--no-commit-id', '--name-only', '--no-renames', `${c3}^`, c3],
    ['merge-base', c2, c3],
    ['rev-list', '--no-merges', c3, `^${root}`],
    ['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${root}..${c3}`],
  ];
  for (const q of queries) {
    const plain = g(q);
    const first = memo(repo, q);
    expect(first.status).toBe(plain.status);
    expect(first.stdout).toBe(plain.stdout);
  }
  const afterFirst = spawns;
  expect(afterFirst).toBe(queries.length - 1); // where two commits are is read from disk
  for (const q of queries) {
    const plain = g(q);
    const second = memo(repo, q);
    expect(second.status).toBe(plain.status);
    expect(second.stdout).toBe(plain.stdout);
  }
  expect(spawns).toBe(afterFirst);

  // Failures (e.g., root^) are never cached
  const fail1 = memo(repo, ['rev-parse', `${root}^`]);
  const fail2 = memo(repo, ['rev-parse', `${root}^`]);
  expect(fail1.status).not.toBe(0);
  expect(fail2.status).toBe(fail1.status);
  expect(spawns).toBe(afterFirst + 2);
});

test('cross-process: second OS process repeating 100 fixed-commit questions starts 0 git; pruned commit fails like plain git', () => {
  const repo = mk('hq-git-xproc-repo-');
  const g = (a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  const shas: string[] = [];
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(repo, `f${i}.txt`), `${i}\n`);
    g(['add', '.']);
    g(['commit', '-qm', `commit ${i}\n\nCo-Authored-By: U${i} <u${i}@e>`]);
    shas.push(g(['rev-parse', 'HEAD']).stdout.trim());
  }
  // Pack everything so pack-list rule is exercised
  g(['repack', '-adq']);

  const cacheDir = mk('hq-git-xproc-cache-');
  const indexMod = resolve(import.meta.dir, './index.ts');
  // Build 100 fixed-commit questions across all supported shapes
  const questions: string[][] = [];
  for (let i = 1; i < shas.length; i++) {
    const prev = shas[i - 1]!;
    const cur = shas[i]!;
    questions.push(['rev-parse', `${cur}^{commit}`, `${prev}^{commit}`]);
    questions.push(['rev-parse', `${cur}^`]);
    questions.push(['diff-tree', '-r', '--no-commit-id', '--name-only', `${cur}^`, cur]);
    questions.push(['merge-base', prev, cur]);
    questions.push(['rev-list', '--no-merges', cur, `^${shas[0]!}`]);
  }
  questions.push(['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${shas[0]!}..${shas[shas.length - 1]!}`]);
  // Repeat to reach 100 questions
  while (questions.length < 100) questions.push(questions[questions.length % 10]!);
  const q100 = questions.slice(0, 100);

  const script = `
    import { spawnSync } from 'node:child_process';
    import { memoizeGit, loadHqGitOffloadPolicy } from ${JSON.stringify(indexMod)};
    const repo = ${JSON.stringify(repo)};
    const dir = ${JSON.stringify(cacheDir)};
    const questions = ${JSON.stringify(q100)};
    let gitCount = 0;
    const memo = memoizeGit((cwd, args) => {
      gitCount++;
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    }, { policy: loadHqGitOffloadPolicy(), dir });
    // Also count any git spawned inside defaultResolve via PATH wrapper if any
    const answers = questions.map((q) => memo(repo, q));
    console.log(JSON.stringify({ gitCount, ok: answers.every((a) => a.status === 0) }));
  `;

  // Process 1: warms the cache
  const p1 = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  expect(p1.status).toBe(0);
  const r1 = JSON.parse(p1.stdout.trim()) as { gitCount: number; ok: boolean };
  expect(r1.ok).toBe(true);
  expect(r1.gitCount).toBeGreaterThan(0);

  // Process 2: with a fake `git` shim on PATH that fails if ANY git process is started!
  const fakeBin = mk('hq-git-nogit-');
  const gitShim = join(fakeBin, 'git');
  writeFileSync(gitShim, '#!/bin/sh\necho "UNEXPECTED_GIT_SPAWN" >&2\nexit 99\n');
  spawnSync('chmod', ['+x', gitShim]);

  const p2 = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` },
  });
  expect(p2.status).toBe(0);
  expect(p2.stderr).not.toContain('UNEXPECTED_GIT_SPAWN');
  const r2 = JSON.parse(p2.stdout.trim()) as { gitCount: number; ok: boolean };
  expect(r2.ok).toBe(true);
  expect(r2.gitCount).toBe(0);

  // Now prune an unreachable commit from the pack (orphan commit -> repack -ad -> delete old pack)
  g(['checkout', '--orphan', 'temp-orphan']);
  writeFileSync(join(repo, 'orphan.txt'), 'orphan\n');
  g(['add', '.']); g(['commit', '-qm', 'orphan']);
  const orphanSha = g(['rev-parse', 'HEAD']).stdout.trim();
  g(['checkout', '-q', 'main']);
  g(['branch', '-D', 'temp-orphan']);
  g(['repack', '-adq']);

  // Process 1 sees orphanSha while it's still in a pack? No, repack -ad without -A? Actually orphanSha was unreachable so repack -ad dropped it unless referenced.
  // Let's create a referenced commit, pack it, warm it in Process 1, then delete the branch and repack -ad to remove its pack!
  g(['checkout', '-qb', 'prune-me', shas[0]!]);
  writeFileSync(join(repo, 'prune.txt'), 'p\n');
  g(['add', '.']); g(['commit', '-qm', 'prune me']);
  const pruneSha = g(['rev-parse', 'HEAD']).stdout.trim();
  g(['checkout', '-q', 'main']);
  g(['repack', '-adq']);

  const checkPruneScript = (sha: string) => `
    import { spawnSync } from 'node:child_process';
    import { memoizeGit, loadHqGitOffloadPolicy } from ${JSON.stringify(indexMod)};
    const memo = memoizeGit((cwd, args) => {
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    }, { policy: loadHqGitOffloadPolicy(), dir: ${JSON.stringify(cacheDir)} });
    const r = memo(${JSON.stringify(repo)}, ['rev-parse', ${JSON.stringify(`${sha}^{commit}`)}]);
    console.log(JSON.stringify({ status: r.status, stderr: r.stderr }));
  `;
  const w1 = spawnSync(process.execPath, ['-e', checkPruneScript(pruneSha)], { encoding: 'utf8' });
  expect((JSON.parse(w1.stdout.trim()) as { status: number }).status).toBe(0);

  // Remove the branch and repack -ad (removes the old pack containing pruneSha)
  g(['branch', '-D', 'prune-me']);
  g(['reflog', 'expire', '--expire=now', '--all']);
  g(['repack', '-adq']);

  const plainPruned = g(['rev-parse', `${pruneSha}^{commit}`]);
  expect(plainPruned.status).not.toBe(0);

  const w2 = spawnSync(process.execPath, ['-e', checkPruneScript(pruneSha)], { encoding: 'utf8' });
  const rPruned = JSON.parse(w2.stdout.trim()) as { status: number | null; stderr: string };
  expect(rPruned.status).toBe(plainPruned.status);
  expect(rPruned.stderr).toBe(plainPruned.stderr);
});

// 출처: TRAIN-PICKS-IN-SECONDS (12-28) — 14 git processes for each PR of a look whose head and main had not changed
test('train looks: what one PR of the line asks is kept, survives a landing beside it, and equals plain git each time', () => {
  const root = mk('hq-git-looks-'), work = join(root, 'work'), bare = join(root, 'repo.git'), dir = join(root, 'cache'); mkdirSync(work, { recursive: true });
  const at = (cwd: string, ...a: string[]) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };
  const commit = (file: string, text: string, message: string): string => { writeFileSync(join(work, file), text); at(work, 'add', '.'); at(work, 'commit', '-qm', message); return at(work, 'rev-parse', 'HEAD').stdout.trim(); };
  at(root, 'init', '-q', '-b', 'main', 'work'); at(root, 'init', '-q', '--bare', 'repo.git'); at(bare, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
  const base = commit('shared', 'one\n', 'base'); let main = commit('shared', 'main\n', 'landed (#7)');
  const from = (file: string, text: string): string => { at(work, 'checkout', '-q', '--detach', base); return commit(file, text, 'a car'); };
  const clean = from('mine', 'x\n'), clash = from('shared', 'other\n');
  const push = () => at(work, 'push', '-q', '-f', bare, `${main}:refs/remotes/origin/main`, `${clean}:refs/remotes/origin/pr/1`, `${clash}:refs/remotes/origin/pr/2`);
  push();
  const runs: string[] = [], git = memoizeGit((cwd: string, a: readonly string[]) => { runs.push(a.join(' ')); return at(cwd, ...a); }, { policy: POLICY, dir });
  const asks = (): string[][] => [clean, clash].flatMap((h, i) => [
    ['rev-parse', '--verify', `refs/remotes/origin/pr/${i + 1}`], ['cat-file', '-e', `${h}^{commit}`], ['show', '-s', '--format=%ct', h], ['rev-parse', `${main}^{tree}`],
    ['merge-base', '--is-ancestor', h, main], ['merge-base', '--is-ancestor', base, h], ['diff', '--name-only', '--no-renames', `refs/remotes/origin/main...${h}`],
    ['merge-tree', '--write-tree', '--name-only', '--no-messages', main, h], ['log', main, '--grep=(#7)', '--max-count=20', '--format=%H%x09%s'], ['remote', 'get-url', 'origin']]);
  const equal = () => { for (const a of asks()) { const got = git(bare, a), plain = at(bare, ...a); expect([a, got.status, got.stdout]).toEqual([a, plain.status, plain.stdout]); } };
  equal(); runs.length = 0; equal();
  expect(runs).toEqual([]);
  at(work, 'checkout', '-q', '--detach', main); main = commit('beside', 'y\n', 'landed (#8)'); push();
  equal();
  expect(runs.filter(r => r.startsWith('diff') || r.startsWith('show'))).toEqual([]);   // these hang on the head and its base alone
  // the merged tree of the clean one is cleaned away: the kept answer names a tree that nobody can read, so git makes it again
  const ask = ['merge-tree', '--write-tree', '--name-only', '--no-messages', main, clean], tree = git(bare, ask).stdout.slice(0, 40), file = join(bare, 'objects', tree.slice(0, 2), tree.slice(2));
  rmSync(file, { force: true }); runs.length = 0;
  expect(git(bare, ask).stdout.slice(0, 40)).toBe(tree);
  expect(runs.length).toBe(1); expect(at(bare, 'cat-file', '-t', tree).stdout.trim()).toBe('tree');
  // another address of origin is seen at once
  at(bare, 'remote', 'set-url', 'origin', 'https://example.invalid/yy.git');
  expect(git(bare, ['remote', 'get-url', 'origin']).stdout.trim()).toBe('https://example.invalid/yy.git');
  // a checkout merges by its own .gitattributes: the kept answer knows them, and a path with a merge program of its own is never kept
  const here = ['merge-tree', '--write-tree', '--name-only', '--no-messages', main, clash], twice = (): number => {
    const got = git(work, here), plain = at(work, ...here); expect([got.status, got.stdout]).toEqual([plain.status, plain.stdout]);
    runs.length = 0; git(work, here); return runs.filter(r => r.startsWith('merge-tree')).length; };
  expect(twice()).toBe(0); expect(git(work, here).status).toBe(1);
  writeFileSync(join(work, '.gitattributes'), 'shared merge=union\n'); expect(twice()).toBe(0); expect(git(work, here).status).toBe(0);
  at(work, 'config', 'merge.mine.driver', 'true'); writeFileSync(join(work, '.gitattributes'), 'shared merge=mine\n'); expect(twice()).toBe(1);
  writeFileSync(join(work, '.gitattributes'), 'another merge=mine\n'); expect(twice()).toBe(0);
  writeFileSync(join(work, '.gitattributes'), '*.x merge=mine\n'); expect(twice()).toBe(1);
  writeFileSync(join(work, '.gitattributes'), 'another -text\n'); at(work, 'add', '.gitattributes'); expect(twice()).toBe(0); rmSync(join(work, '.gitattributes')); expect(twice()).toBe(1);
});

test('two commits and paths, from a checkout: kept, equal to plain git, and a changed .gitattributes anywhere above a path is seen', () => {
  const { repo, g } = realRepo(), dir = mk('hq-git-paths-');
  const commit = (text: string, message: string): string => { mkdirSync(join(repo, 'sub', 'deep'), { recursive: true }); writeFileSync(join(repo, 'sub', 'deep', 'f.dat'), text); writeFileSync(join(repo, 'sub', 'g.ts'), text); g('add', '.'); g('commit', '-qm', message); return g('rev-parse', 'HEAD').stdout.trim(); };
  const a = commit('one\n', 'a'), b = commit('one\ntwo\n', 'b'); g('update-ref', 'refs/remotes/origin/main', a);
  const runs: string[] = [], git = memoizeGit((cwd: string, args: readonly string[]) => { runs.push(args.join(' ')); return direct(cwd, args); }, { policy: POLICY, dir });
  const long = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--binary', '--full-index', '--unified=0'];
  const asks = [['--literal-pathspecs', 'diff', ...long, a, b, '--', 'sub/deep/f.dat'], ['diff', '--no-ext-diff', '--no-renames', '--unified=0', a, b, '--', ':(literal)sub/g.ts'], ['diff', '--numstat', a, b],
    ['diff', '-U0', '--no-color', `${a}...${b}`], ['ls-tree', '-r', '-z', '--full-tree', b, '--', 'sub/deep/f.dat', 'sub/g.ts'], ['rev-list', '--no-merges', b, '--not', 'origin/main'],
    ['rev-parse', '--verify', 'origin/main'], ['rev-parse', 'origin/main^{commit}', `${b}^{commit}`]];
  const equal = () => { for (const x of asks) { const got = git(repo, x), plain = direct(repo, x); expect([x, got.status, got.stdout]).toEqual([x, plain.status, plain.stdout]); } };
  equal(); runs.length = 0; equal();
  expect(runs).toEqual([]);
  // an untracked one, a tracked one, then one that only the index still has
  const plainBefore = direct(repo, ['diff', '--numstat', a, b]).stdout;
  writeFileSync(join(repo, 'sub', '.gitattributes'), '*.dat binary\n'); equal();
  expect(git(repo, ['diff', '--numstat', a, b]).stdout).not.toBe(plainBefore);
  g('add', '.'); equal();
  rmSync(join(repo, 'sub', '.gitattributes')); equal();
  g('add', '-A'); equal();
  expect(git(repo, ['diff', '--numstat', a, b]).stdout).toBe(plainBefore);
  // main moves: the list of what a head has beyond it is another one
  g('update-ref', 'refs/remotes/origin/main', b); equal();
  expect(git(repo, ['rev-list', '--no-merges', b, '--not', 'origin/main']).stdout).toBe('');
  // paths that ask more than their name, and a side that is no full commit, are not kept
  for (const x of [['diff', '--numstat', a, b, '--', ':(attr:binary)sub'], ['diff', '--numstat', a, '--', 'sub'], ['ls-tree', '-r', 'HEAD', '--', 'sub']]) { runs.length = 0; git(repo, x); git(repo, x); expect([x, runs.length]).toEqual([x, 2]); }
});
