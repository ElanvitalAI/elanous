// THE-REVIEWER-LOOKS-WITHOUT-A-DOWNLOAD, with a real git and a repository that brings missing commits by itself (a partial clone, as on the review server).
import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchWithEnd } from '../../git-fs/fetch-with-end.js';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from './index.js';

const root = mkdtempSync(join(tmpdir(), 'look-')); afterAll(() => rmSync(root, { recursive: true, force: true }));
const kept = process.env.GIT_NO_LAZY_FETCH; delete process.env.GIT_NO_LAZY_FETCH; afterAll(() => { if (kept !== undefined) process.env.GIT_NO_LAZY_FETCH = kept; });
const sh = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@localhost', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
let n = 0;
function world() {
  const src = join(root, `src${n}`), here = join(root, `here${n++}`); sh(root, 'init', '-q', '-b', 'main', src);
  const commit = (file: string) => { writeFileSync(join(src, file), `${file}\n`); sh(src, 'add', '.'); sh(src, 'commit', '-q', '-m', file); return sh(src, 'rev-parse', 'HEAD'); };
  commit('a'); for (const k of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) sh(src, 'config', k, 'true');
  sh(root, 'clone', '-q', '--filter=blob:none', `file://${src}`, here);
  sh(src, 'checkout', '-q', '-b', 'pr'); const head = commit('b');
  const asked: string[][] = [], real = gitAt(here), git: GitRun = (args, o) => { asked.push([...args]); return real(args, o); };
  return { head, git, fetches: () => asked.filter(a => a[0] === 'fetch').length, isHere: () => real(['cat-file', '-e', `${head}^{commit}`], { env: { GIT_NO_LAZY_FETCH: '1' } }).status === 0 };
}

test('a commit that is not here is not downloaded by the look; the door\'s own fetch, asked once by name, brings it', () => {
  const quiet = world(), none = createReceiptIdentity({ git: quiet.git, policy: loadReceiptIdentityPolicy, ensure: () => {} });
  expect(none.of(quiet.head).ok).toBe(false); expect(quiet.isHere()).toBe(false); expect(quiet.fetches()).toBe(0);
  const named = world(), door = createReceiptIdentity({ git: named.git, policy: loadReceiptIdentityPolicy });
  expect(door.of(named.head)).toMatchObject({ ok: true, files: 1 }); expect(named.fetches()).toBe(1);
  expect(door.of(named.head).ok).toBe(true); expect(named.fetches()).toBe(1);
});

test('a fetch over its time ends with what it started; one in time answers as git does; other commands are not touched', async () => {
  const bin = join(root, 'bin'), pids = join(root, 'pids'); execFileSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'git'), `#!/bin/bash\n[ "$1" = fetch ] && [ "$2" = quick ] && { echo out; echo err >&2; exit 3; }\nsleep 60 & echo $! $$ > ${pids}; wait\n`); chmodSync(join(bin, 'git'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  expect(fetchWithEnd(undefined, ['fetch', 'quick'], 20_000, env)).toEqual({ status: 3, stdout: 'out\n', stderr: 'err\n' });
  const from = Date.now(), r = fetchWithEnd(undefined, ['fetch', 'origin'], 1_000, env)!;
  expect(r.status).toBeNull(); expect(r.stderr).toContain('git timeout'); expect(Date.now() - from).toBeLessThan(9_000);
  await Bun.sleep(300);
  for (const pid of readFileSync(pids, 'utf8').trim().split(' ')) expect(() => process.kill(Number(pid), 0)).toThrow();
  expect(fetchWithEnd(undefined, ['rev-parse', 'HEAD'], 1_000, env)).toBeNull();
}, 30_000);
