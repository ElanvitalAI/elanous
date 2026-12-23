import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from './index.js';
import { readOpenPrSnapshot, snapshotPath, type SnapshotDeps } from './open-pr-snapshot.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-deadline-')); roots.push(root);
  let now = Date.now();
  const deps: SnapshotDeps = { stateRoot: root, policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')), now: () => now, sleep: ms => { now += ms; }, totalTimeoutMs: 1000, timeoutMs: 900, run: () => { throw new Error('unexpected'); } }; // 출처: #42796 synthetic budget; 700ms elapsed leaves 300ms for the next call.
  return { root, deps, advance: (ms: number) => { now += ms; }, now: () => now };
};
const target = { slug: 'o/r' };

test('refresh shares one budget across list and file fetch; timeout does not publish partial snapshot', () => {
  const s = setup(); const timeouts: number[] = [];
  const deps: SnapshotDeps = { ...s.deps, run: (args, opts) => {
    timeouts.push(opts.timeoutMs);
    if (args[0] === 'pr') { s.advance(700); return { ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 1, headRefOid: 'a'.repeat(40) }]), stderr: '' }; }
    s.advance(300); return { ok: true, exitCode: 0, stdout: '{}', stderr: '' };
  } };
  expect(() => readOpenPrSnapshot(target, deps)).toThrow();
  expect(timeouts).toEqual([900, 300]);
  expect(() => readFileSync(snapshotPath(s.root, target))).toThrow();
});

test('waiting on a live refresher stops at total deadline without spawning', () => {
  const s = setup(); const path = snapshotPath(s.root, target); mkdirSync(dirname(path), { recursive: true });
  const started = s.now();
  writeFileSync(`${path}.lock`, `42 ${started}`);
  expect(() => readOpenPrSnapshot(target, { ...s.deps, alive: () => true })).toThrow();
  expect(s.now()).toBe(started + 1000);
});

test('a pull past ttl answers from the known copy at once, held lock or not; an incomplete or too old copy still needs a refresh', () => {
  const s = setup(); const path = snapshotPath(s.root, target); mkdirSync(dirname(path), { recursive: true });
  const { ttlSec, staleMaxSec } = s.deps.policy.snapshot;
  const started = s.now();
  const put = (ageSec: number, extra: object = {}) => writeFileSync(path, JSON.stringify({ v: 1, slug: target.slug, fetchedAt: started - ageSec * 1000, prs: [], by: 1, ...extra }));
  let asked = 0;
  const pull: SnapshotDeps = { ...s.deps, serveStale: true, alive: () => true, run: () => { asked++; return { ok: false, exitCode: 1, stdout: '', stderr: 'slow' }; } };
  put(ttlSec + 1);
  expect(readOpenPrSnapshot(target, pull).source).toBe('stale');
  writeFileSync(`${path}.lock`, `42 ${started}`);
  expect(readOpenPrSnapshot(target, pull).source).toBe('stale');
  expect([asked, s.now()]).toEqual([0, started]);
  rmSync(`${path}.lock`);
  put(staleMaxSec + 1);
  expect(() => readOpenPrSnapshot(target, pull)).toThrow();
  expect(asked).toBeGreaterThan(0);
  asked = 0; rmSync(`${path}.failed`, { force: true });
  put(ttlSec + 1, { skipped: [{ number: 1, head: 'a'.repeat(40), why: 'head-moved' }] });
  s.advance(s.deps.policy.snapshot.failedRetrySec * 1000);
  try { readOpenPrSnapshot(target, pull); } catch { /* the refresh fails here */ }
  expect(asked).toBeGreaterThan(0);
});
