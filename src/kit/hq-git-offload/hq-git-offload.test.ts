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
  expect(Object.keys(POLICY.git_memo.commands).sort()).toEqual(['diff', 'merge-base', 'rev-list']);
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
  const run = (_cwd: string, args: readonly string[]) => { runs++; return { status: 0, stdout: `files of ${args.at(-1)} @${tip}\n`, stderr: '' }; };
  const resolveRevs = (_cwd: string, revs: string[]) => revs.map((r) => (r === 'origin/main' ? tip : /^[0-9a-f]{40}$/.test(r) ? r : C));
  const git = memoizeGit(run, { policy: POLICY, dir, resolve: resolveRevs, shallow: () => 'full' });
  const first = git('/repo', ['diff', '--name-only', `origin/main...${B}`]);
  const second = git('/repo', ['diff', '--name-only', `origin/main...${B}`]);
  expect(runs).toBe(1);
  expect(second.stdout).toBe(first.stdout);
  tip = C; // main moved → another key → computed again
  git('/repo', ['diff', '--name-only', `origin/main...${B}`]);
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
    expect(started(() => { expect(git(repo, TRAIN_DIFF(head)).stdout).toBe('b\0'); })).toEqual(['rev-parse', 'diff']);
    expect(started(() => { expect(git(repo, TRAIN_DIFF(head)).stdout).toBe('b\0'); })).toEqual([]);
    expect(started(() => { git(repo, ['merge-base', 'refs/remotes/origin/main', head]); })).toEqual(['merge-base']);
    const next = commit('c'); g('merge', '-q', '--no-edit', 'pr'); g('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const now = direct(repo, TRAIN_DIFF(head)).stdout;
    expect(now).toBe('');   // the PR is in main now
    expect(started(() => { expect(git(repo, TRAIN_DIFF(head)).stdout).toBe(now); })).toEqual(['rev-parse', 'diff']);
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
