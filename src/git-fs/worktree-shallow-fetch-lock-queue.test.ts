// FLEET-REPAIR-NO-COMMIT (12-19): a shallow base sync waits for the fetch-lock queue in front of it instead of throwing after one
// holder's window — the repair capsule that lost that race crashed with no commit.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireBaseFetchLock, SHALLOW_BASE_FETCH_LOCK_WAIT_MS, SHALLOW_HOLDER_MAX_MS, syncBaseWithRemote, type GitRunner } from './worktree.js';
import { MAX_GIT_RETRY_ATTEMPTS } from './retry.js';

const SERIAL_HOLD_MS = 10_000; // four of these = 40 s, past the old total wait (GIT_TIMEOUT_MS 30 s + 5 s) that threw

test('one holder wait covers every bounded Git call a holder makes under the lock', () => {
  // fetch attempts + rev-parse FETCH_HEAD · update-ref · rev-parse base, each ≤ GIT_TIMEOUT_MS (30 s)
  expect(SHALLOW_HOLDER_MAX_MS).toBeGreaterThanOrEqual((MAX_GIT_RETRY_ATTEMPTS + 3) * 30_000); // 출처: #48290 FLEET-REPAIR-NO-COMMIT — lock wait bound under test
  expect(SHALLOW_BASE_FETCH_LOCK_WAIT_MS).toBeGreaterThan(SHALLOW_HOLDER_MAX_MS); // 출처: #48290 FLEET-REPAIR-NO-COMMIT — lock wait bound under test
});

// Serial holders: each keeps the lock under the window but together they keep it far longer — the queue moved, so the waiter wins.
// A single holder past the window is a stall: the waiter gives up.
const holders = (lock: string, tokens: string[], eachMs: number) => Bun.spawn([process.execPath, '-e', `
  const fs = require('node:fs'), path = require('node:path');
  const tokens = ${JSON.stringify(tokens)}; let i = 0;
  const take = () => { fs.rmSync(${JSON.stringify(lock)}, { recursive: true, force: true });
    if (i === tokens.length) return;
    fs.mkdirSync(${JSON.stringify(lock)}, { recursive: true });
    fs.writeFileSync(path.join(${JSON.stringify(lock)}, 'owner.json'), JSON.stringify({ pid: process.pid, token: tokens[i++] }));
    setTimeout(take, ${eachMs}); };
  take(); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), ${eachMs} * (tokens.length + 2));`]);

test('per-holder wait outlasts a queue of serial holders but not one stuck holder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fetch-lock-serial-'));
  try {
    const lock = join(root, 'repository-fetch.lock');
    const queue = holders(lock, ['a', 'b', 'c', 'd'], 600);
    while (!existsSync(join(lock, 'owner.json'))) await Bun.sleep(10);
    const started = Date.now();
    const release = acquireBaseFetchLock(lock, 1_000, { perHolder: true });
    expect(release).not.toBeNull();
    expect(Date.now() - started).toBeGreaterThan(1_000); // 출처: #48290 FLEET-REPAIR-NO-COMMIT — lock wait bound under test
    release!();
    queue.kill(); await queue.exited;
    const stuck = holders(lock, ['stuck'], 3_000);
    while (!existsSync(join(lock, 'owner.json'))) await Bun.sleep(10);
    expect(acquireBaseFetchLock(lock, 1_000, { perHolder: true })).toBeNull();
    stuck.kill(); await stuck.exited;
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a shallow base sync on the production path outlasts serial holders that together pass the old total wait', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fetch-lock-queue-'));
  const source = join(root, 'source');
  const repo = join(root, 'repo.git');
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  try {
    mkdirSync(source);
    git(source, 'init', '-q');
    git(source, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
    const branch = git(source, 'branch', '--show-current');
    git(root, 'clone', '-q', '--bare', `file://${source}`, repo);
    writeFileSync(join(repo, 'shallow'), `${git(repo, 'rev-parse', 'HEAD')}\n`);
    const lock = join(repo, 'elanous-fetch-coalesce', 'repository-fetch.lock');
    // four other capsules hold the lock one after another, each under one window, 40 s in all (> the old 35 s total wait)
    const queue = holders(lock, ['c1', 'c2', 'c3', 'c4'], SERIAL_HOLD_MS);
    while (!existsSync(join(lock, 'owner.json'))) await Bun.sleep(10);
    const runner: GitRunner = (args) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };
    const started = Date.now();
    const result = syncBaseWithRemote(repo, branch, false, runner);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4 * SERIAL_HOLD_MS - 1_000); // 출처: #48290 FLEET-REPAIR-NO-COMMIT — lock wait bound under test
    expect(result.freshness).toBe('remote-synced');
    queue.kill(); await queue.exited;
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
