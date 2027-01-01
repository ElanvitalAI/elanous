// A server without the start of a job fetches main itself, one at a time, and is refused only when it still has not got it (12-29).
import { afterAll, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import { liveSeedRepair, startOnHost } from './light-repair.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
function late() {
  const root = mkdtempSync(join(tmpdir(), 'start-')); roots.push(root); const seed = join(root, 'seed'), host = join(root, 'host');
  mkdirSync(seed); git(seed, 'init', '-q', '-b', 'main'); git(seed, 'commit', '-q', '--allow-empty', '-m', 'one'); git(root, 'clone', '-q', seed, host); git(seed, 'commit', '-q', '--allow-empty', '-m', 'two');
  const start = git(seed, 'rev-parse', 'HEAD'), lock = join(host, '.git/elanous-fetch-coalesce/repository-fetch.lock');
  const ask = (commit = start) => new Promise<string>(ok => { let out = ''; const p = spawn('bash', ['-c', startOnHost(commit, { placement: { remoteRepo: host }, ship: { remote: 'origin', base: 'main' } } as never)]); p.stdout.on('data', d => { out += d; }); p.on('close', code => ok(`${code} ${out.trim() ? 'has' : 'not'}`)); });
  return { host, start, lock, ask };
}

test('several that ask at once all get the start, and the lock is free afterwards', async () => {
  const w = late(); expect(await Promise.all([w.ask(), w.ask(), w.ask()])).toEqual(['0 has', '0 has', '0 has']); expect(existsSync(w.lock)).toBe(false);
}, 30_000);
test('a commit that main does not have is refused, not waited for', async () => { expect(await late().ask('0'.repeat(40))).toBe('0 not'); }, 30_000);
test('while another program fetches, it waits a few seconds, uses what came, and leaves that lock alone', async () => {
  const w = late(); mkdirSync(w.lock, { recursive: true }); writeFileSync(join(w.lock, 'owner.json'), '{}');
  const came = w.ask(); setTimeout(() => git(w.host, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main'), 1200); expect(await came).toBe('0 has'); expect(existsSync(w.lock)).toBe(true);
  const none = late(); mkdirSync(none.lock, { recursive: true }); const t = Date.now(); expect(await none.ask()).toBe('0 not'); expect(Date.now() - t).toBeLessThan(15_000); expect(existsSync(none.lock)).toBe(true);
}, 60_000);

test('a commit of main gets its name on the server and nothing is sent', () => {
  const w = late(), hq = join(w.host, '../hq'), door = join(w.host, '../door'), shipped = loadFleetConductorPolicy(); git(join(w.host, '..'), 'clone', '-q', 'seed', 'hq'); git(hq, 'update-ref', 'refs/fleet-repair/main', w.start);
  writeFileSync(door, '#!/bin/sh\nshift\nexec sh -c "$1"\n'); chmodSync(door, 0o755);
  const policy = { ...shipped, ship: { ...shipped.ship, cwd: hq, gitSsh: door }, placement: { ...shipped.placement, remoteRepo: w.host } }, seed = (head: string) => liveSeedRepair('server', { pr: 0, branch: 'grid', head } as never, policy, hq, '/no/such/server');
  expect(seed(w.start)).toEqual({ ok: true, base: w.start }); expect(git(w.host, 'rev-parse', `refs/heads/capsule-base/${w.start}`)).toBe(w.start);
  // A commit of a pull request is not there: it is still sent, and a server that cannot be reached is a refusal.
  git(hq, 'commit', '-q', '--allow-empty', '-m', 'mine'); expect(seed(git(hq, 'rev-parse', 'HEAD')).ok).toBe(false);
}, 60_000);
