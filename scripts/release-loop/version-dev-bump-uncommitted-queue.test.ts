/** 0.4.23 (12-22 04:10, 04:41): the land step refused the bump before committing it, and the queue fallback pushed a branch equal to main. */
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main as versionNodeMain } from './version-node.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const identity = { GIT_AUTHOR_NAME: 'Release Bot', GIT_AUTHOR_EMAIL: 'release@example.test', GIT_COMMITTER_NAME: 'Release Bot', GIT_COMMITTER_EMAIL: 'release@example.test' };
function git(cwd: string, ...args: string[]): string {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity } });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
}

/** Runs the real `version-node dev-bump` against a real origin. The land step refuses an uncommitted tree, as the HQ's remote type check does. */
function devBump(graphqlSpent: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'devbump-uncommitted-'));
  dirs.push(root);
  const [remote, repo, bin, queue, ghCalls] = ['origin.git', 'repo', 'bin', 'hq-lane.queue', 'gh-calls'].map((name) => join(root, name)) as [string, string, string, string, string];
  for (const dir of [remote, repo, bin]) mkdirSync(dir);
  git(remote, 'init', '--bare', '--initial-branch=main');
  git(repo, 'init', '--initial-branch=main');
  git(repo, 'remote', 'add', 'origin', remote);
  writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'elanous', version: '0.4.2-dev.0' }, null, 2)}\n`);
  writeFileSync(join(repo, 'bun.lock'), `${JSON.stringify({ workspaces: { '': { name: 'elanous', dependencies: {} } } }, null, 2)}\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'cut 0.4.2');
  git(repo, 'push', '-u', 'origin', 'main');
  const cut = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(queue, '777|p1\n');
  const shim = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}`); chmodSync(join(bin, name), 0o755); };
  // `elanous git` is the real one: its push refuses a commit without author trailers (found by the 12-22 rehearsal of this fallback).
  shim('bun', `case "$1 $2 $3" in
"install --frozen-lockfile ") exit 0;;
"bin/elanous.mjs pr land") [ -z "$(git status --porcelain)" ] || { echo 'remote unmeasured: dirty-tree' >&2; exit 1; }; echo 'unexpected clean tree' >&2; exit 1;;
"bin/elanous.mjs git "*) shift; exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(import.meta.dir, '../../bin/elanous.mjs'))} "$@";;
esac
echo "unexpected bun $*" >&2; exit 2
`);
  // GitHub refuses a PR whose branch holds nothing main does not.
  shim('gh', `echo "$1 $2" >> ${JSON.stringify(ghCalls)}
${graphqlSpent ? `[ "$1" = pr ] && { echo 'GraphQL: API rate limit exceeded' >&2; exit 1; }` : ''}
[ "$(git rev-list --count origin/main..HEAD)" -gt 0 ] || { echo 'No commits between main and branch' >&2; exit 1; }
echo https://github.com/example/repo/pull/42
`);
  const previous = { PATH: process.env.PATH, RELEASE_DEV_BUMP_QUEUE: process.env.RELEASE_DEV_BUMP_QUEUE, ...Object.fromEntries(Object.keys(identity).map((key) => [key, process.env[key]])) };
  Object.assign(process.env, identity, { PATH: `${bin}:${process.env.PATH ?? ''}`, RELEASE_DEV_BUMP_QUEUE: queue });
  try {
    const out = versionNodeMain(['dev-bump', '--version', '0.4.2', '--cut', cut, '--json'], repo);
    if (out.outcome !== 'ok') throw new Error(out.error);
    const branch = git(repo, 'ls-remote', '--heads', 'origin').split('\n').map((line) => line.split('refs/heads/')[1]!).find((name) => name.startsWith('release-version-dev-bump-'))!;
    return { out, queue: readFileSync(queue, 'utf8'), gh: readFileSync(ghCalls, 'utf8').trim().split('\n'), pushed: JSON.parse(git(remote, 'show', `${branch}:package.json`)) as { version: string },
      message: git(remote, 'log', '-1', '--format=%B', branch) };
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

test('a bump the land step refused before committing is committed, pushed and queued on the train', () => {
  const run = devBump(false);
  expect(run.out.outcome, run.out.error).toBe('ok');
  expect(run.out).toMatchObject({ kind: 'dev-bump', version: '0.4.3-dev.0', pr: 42, pushed: 'pushed' });
  expect(run.pushed.version).toBe('0.4.3-dev.0');
  expect(run.message).toMatch(/^version: 0\.4\.3-dev\.0\n[\s\S]*^Seat: \S+\nRuntime: release-graph\(dev-bump\)$/m);
  expect(run.queue.split('\n').slice(0, 2)).toEqual(['42|p0 · release dev-bump 0.4.3-dev.0', '777|p1']);
  expect(run.gh).toEqual(['pr create']);
});

test('with the GraphQL allowance spent the bump PR opens through the REST door', () => {
  const run = devBump(true);
  expect(run.out.outcome, run.out.error).toBe('ok');
  expect(run.out).toMatchObject({ pr: 42, pushed: 'pushed' });
  expect(run.gh).toEqual(['pr create', 'api --method']);
});
