import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveRealWork } from './machine-prepare.js';
import { unboundReady } from '../kit/spot-ready/index.js';

const git = (cwd: string, ...a: string[]) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };

/** The guest is a home of its own on this machine: the scripts are the real ones. */
function guest(o: { identity: boolean; brain?: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'first-work-')), home = join(dir, 'home'), hq = join(dir, 'hq.git'), repo = join(home, 'source/repo'), bin = join(home, '.bun/bin');
  mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
  git(repo, 'init', '-q'); writeFileSync(join(repo, 'a'), '1'); git(repo, 'add', 'a');
  git(repo, '-c', 'user.name=x', '-c', 'user.email=x@localhost', 'commit', '-qm', 'one'); git(dir, 'clone', '-q', '--bare', repo, hq);
  if (o.identity) { git(repo, 'config', 'user.name', 'capsule'); git(repo, 'config', 'user.email', 'capsule@localhost'); } else git(repo, 'config', 'user.useConfigOnly', 'true');
  writeFileSync(join(bin, 'eln'), `#!/bin/sh\necho '${o.brain ?? '{"ok":true}'}'\n`, { mode: 0o755 });
  // 출처: #53734 real work on two servers took 5.4 s and 6.4 s (12-24)
  const made = (repoDir: string) => liveRealWork({ hqRepo: () => hq, repoDir, brain: () => 'one', timeoutMs: 20_000,
    ssh: async (_, script) => { const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }); return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 }; } });
  return { work: made('$HOME/source/repo'), bare: made('$HOME/source/repo/.git'), repo, hq };
}

test('a machine that works: HQ holds its commit, its note is read back, its brain answers, and nothing is left on it', async () => {
  const g = guest({ identity: true });
  expect(await g.work.commit('m')).toBeNull();
  expect(await g.work.store('m')).toBeNull();
  expect(await g.work.think('m')).toBeNull();
  expect(git(g.hq, 'cat-file', '--batch-check', '--batch-all-objects').split('\n').filter(l => l.includes(' commit ')).length).toBe(2);
  expect(git(g.repo, 'for-each-ref', 'refs/elanous')).toBe('');
  expect(git(g.repo, 'worktree', 'list').split('\n').length).toBe(1);
});
test('a bare copy whose HEAD names no branch: the commit stands on main, and with no commit at all it says so', async () => {
  for (const at of ['refs/remotes/origin/main', 'refs/heads/main', null]) {
    const g = guest({ identity: true }), one = git(g.repo, 'rev-parse', 'HEAD');
    git(g.repo, 'config', 'core.bare', 'true'); const bare = join(g.repo, '.git');
    for (const f of ['HEAD']) writeFileSync(join(bare, f), 'ref: refs/heads/nobody\n');
    for (const r of git(bare, 'for-each-ref', '--format=%(refname)').split('\n').filter(Boolean)) git(bare, 'update-ref', '-d', r);
    if (at) git(bare, 'update-ref', at, one);
    const said = await g.bare.commit('m');
    if (at) { expect(said).toBeNull(); expect(git(bare, 'for-each-ref', '--format=%(refname)')).toBe(at); } else expect(said).toContain('no commit came out');
  }
});
test('no name for its commits, no brain: each says so', async () => {
  const g = guest({ identity: false, brain: '{"ok":false,"error":"connect ECONNREFUSED"}' });
  expect(await g.work.commit('m')).toContain('no commit came out');
  expect(await g.work.think('m')).toBe('no brain answered: connect ECONNREFUSED');
  expect(await guest({ identity: true, brain: '{"ok":false,"error":"relay full: tried a:payer-at-cap"}' }).work.think('m')).toBeNull();
});
test('no configured brain is not a passed think step', async () => {
  const work = liveRealWork({ brain: () => null, repoDir: '.', hqRepo: () => '.', timeoutMs: Infinity,
    ssh: async () => { throw new Error('must not ask without a brain'); } });
  expect(await work.think('m')).toContain('no brain answered');
});

test('a required note read that fails is reported, not passed', async () => {
  const work = liveRealWork({ brain: () => 'one', repoDir: '.', hqRepo: () => '.', timeoutMs: Infinity,
    ssh: async () => ({ status: 1, stdout: '', stderr: 'required read failed', startMs: 0, endMs: 0 }) });
  expect(await work.store('m')).toContain('required read failed');
});

test('a broken command cannot turn a stale successful brain answer into success', async () => {
  const work = liveRealWork({ hqRepo: () => '', repoDir: '$HOME/source/repo', brain: () => 'one', timeoutMs: Infinity,
    ssh: async () => ({ status: 1, stdout: '{"ok":true}', stderr: 'command failed', startMs: 0, endMs: 0 }) });
  expect(await work.think('m')).toBe('no brain answered: command failed');
});
test('a graph that includes the unit without its own ports lets nothing in', async () => {
  const ctx = { input: { host: 'm', kind: 'pod', roles: ['test'] }, nodeInput: { needs: ['test'], repairs: 0 }, outputs: {} } as never;
  const said = await unboundReady['spot-ready-detect']!(ctx) as { outcome: string; result: { stop: { code: string } } };
  expect([said.outcome, said.result.stop.code]).toEqual(['end', 'not-measured']);
});
