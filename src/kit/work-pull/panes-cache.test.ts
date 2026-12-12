import { afterEach, describe, expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { panesCachePath, panesForWalk, primePanes, readPanesCache, refreshPanes, resetPanesRefreshForTest } from './panes-cache.js';
import { parsePullPolicy, PANES_CACHE_DEFAULT, KNOCK_DEFAULT, legacyPullPolicy } from './policy.js';
import { parsePanes } from '../../steward/space/sources.js';
import { prodInstanceRoot } from '../../instance/resolve.js';

// WORK-NEXT-NO-SIDE-LS-CHILD (0.4.12 P0) — owners' activity without an `eln side ls` child: one in-process federation read,
// shared through a file for panes.ttl_s.
const policy = { ...PANES_CACHE_DEFAULT, refreshWaitMs: 50 }; // the shipped ttl / max_stale · a short wait for the hang case
const NOW = 1_800_000_000_000;
const listing = { hosts: [{ name: 'hq', reach: 'local' }], panes: [
  { seat: 'HAND-01', activityState: 'idle', lastEventAtMs: NOW - 120_000, status: { state: 'IDLE', since: NOW - 120_000 }, host: 'hq' },
  { seat: 'TC', activityState: 'working', lastEventAtMs: NOW - 1_000, host: 'hq' },
] };

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'panes-cache-')); dirs.push(d); return join(d, 'steward', 'work-next-panes.json'); };
afterEach(() => { resetPanesRefreshForTest(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('panes cache', () => {
  test('prime: a missing file → one in-process fetch, written; a second prime within ttl fetches nothing', async () => {
    const path = tmp();
    let calls = 0;
    const fetch = async () => { calls++; return listing; };
    await primePanes(policy, { path, fetch, now: () => NOW });
    expect(calls).toBe(1);
    expect(readPanesCache(path, NOW)).toEqual({ body: listing, ageMs: 0 });
    await primePanes(policy, { path, fetch, now: () => NOW + 29_000 });
    expect(calls).toBe(1);
    await primePanes(policy, { path, fetch, now: () => NOW + 31_000 });
    expect(calls).toBe(2);
  });

  test('walk read: fresh = body, no fetch · stale ≤ max = body + one background refresh · none = null + refresh', async () => {
    const path = tmp();
    let calls = 0;
    const fetch = async () => { calls++; return listing; };
    expect(panesForWalk(policy, { path, fetch, now: () => NOW })).toBeNull();
    await refreshPanes({ path, fetch, now: () => NOW }); // joins the in-flight one
    expect(calls).toBe(1);
    expect(panesForWalk(policy, { path, fetch, now: () => NOW + 10_000 })).toEqual(listing);
    expect(calls).toBe(1);
    expect(panesForWalk(policy, { path, fetch, now: () => NOW + 200_000 })).toEqual(listing);
    await refreshPanes({ path, fetch });
    expect(calls).toBe(2);
  });

  test('a stale file past max_stale is not used', () => {
    const path = tmp();
    require('node:fs').mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify({ atMs: NOW - 400_000, body: listing }));
    expect(panesForWalk(policy, { path, fetch: async () => { throw new Error('down'); }, now: () => NOW })).toBeNull();
  });

  test('a failed refresh keeps the last good file', async () => {
    const path = tmp();
    await refreshPanes({ path, fetch: async () => listing, now: () => NOW });
    const out = await refreshPanes({ path, fetch: async () => { throw new Error('els down'); }, now: () => NOW + 60_000 });
    expect(out).toBeNull();
    expect(JSON.parse(readFileSync(path, 'utf8')).body).toEqual(listing);
  });

  test('across processes: a live lock held by another refresher → no fetch here (null at once) · a dead lock is taken over', async () => {
    const path = tmp();
    require('node:fs').mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(`${path}.lock`, '');
    let calls = 0;
    const fetch = async () => { calls++; return listing; };
    expect(await refreshPanes({ path, fetch, lockStaleMs: 60_000 })).toBeNull();
    expect(calls).toBe(0);
    expect(await refreshPanes({ path, fetch, lockStaleMs: -1 })).toEqual(listing); // the old lock counts as dead
    expect(calls).toBe(1);
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  test('a finishing refresher never deletes a lock it does not own (a taker replaced it)', async () => {
    const path = tmp();
    let release!: () => void;
    const fetch = () => new Promise<unknown>((r) => { release = () => r(listing); });
    const run = refreshPanes({ path, fetch });
    await Promise.resolve();
    writeFileSync(`${path}.lock`, 'someone-else');
    release();
    await run;
    expect(readFileSync(`${path}.lock`, 'utf8')).toBe('someone-else');
  });

  test('an unwritable instance root: prime resolves · the walk reads «unreadable» (null) · nothing throws', async () => {
    const path = '/dev/null/steward/work-next-panes.json';
    let calls = 0;
    await primePanes(policy, { path, fetch: async () => { calls++; return listing; } });
    expect(panesForWalk(policy, { path, fetch: async () => { calls++; return listing; } })).toBeNull();
    expect(calls).toBe(0);
  });

  test('real `work next`-like processes racing on a missing file: exactly one federation read (the lock holder · late starters see it fresh)', async () => {
    const path = tmp();
    const counter = `${path}.reads`;
    const script = join(path, '..', '..', 'racer.ts');
    const racePolicy = { ...PANES_CACHE_DEFAULT, refreshWaitMs: PANES_CACHE_DEFAULT.maxStaleMs }; // the file stays fresh for late starters
    const slowFetch = 'async () => { appendFileSync(' + JSON.stringify(counter) + ', "x"); await Bun.sleep(400); return { panes: [] }; }';
    writeFileSync(script, [
      "import { appendFileSync } from 'node:fs';",
      'const { primePanes } = await import(' + JSON.stringify(join(import.meta.dir, 'panes-cache.ts')) + ');',
      'await primePanes(' + JSON.stringify(racePolicy) + ', { path: ' + JSON.stringify(path) + ', fetch: ' + slowFetch + ' });',
    ].join('\n'));
    const procs = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, script], { stdout: 'ignore', stderr: 'ignore' }));
    await Promise.all(procs.map((p) => p.exited));
    expect(readFileSync(counter, 'utf8')).toBe('x');
    expect(existsSync(`${path}.lock`)).toBe(false);
  }, 30_000); // 출처: #45454 (4 bun boots on a loaded host)

  test('prime never hangs a pull: a stuck federation read is waited for at most refreshWaitMs', async () => {
    const path = tmp();
    const started = Date.now();
    await primePanes(policy, { path, fetch: () => new Promise(() => {}) });
    expect(Date.now() - started).toBeLessThan(2_000); // 출처: #45454 (refreshWaitMs 50 in this test)
    expect(readPanesCache(path, Date.now())).toBeNull();
  });

  test('a body without panes is refused (never written)', async () => {
    const path = tmp();
    expect(await refreshPanes({ path, fetch: async () => ({ hosts: [] }), now: () => NOW })).toBeNull();
    expect(existsSync(path)).toBe(false);
  });

  test('same answer as the child: parsePanes over the cached body = parsePanes over `side ls --json` output (viewer + loop rows ride along there)', () => {
    const childPrinted = { viewer: { terminal: { cols: 200, rows: 50 }, paneArea: { cols: 170, rows: 48 } }, ...listing, loops: [{ seat: 'LOOP-X' }], organs: [] };
    expect(parsePanes(listing, NOW)).toEqual(parsePanes(childPrinted, NOW));
  });

  test('the cache path lives under the instance root steward dir', () => {
    expect(panesCachePath('/r')).toBe('/r/steward/work-next-panes.json');
  });
});

describe('work-pull policy · panes ⊕ knock', () => {
  const base = 'coordinator_depths: [1]\norder: { priorities: [P0] }\nwriter: { lease_min: 45, progress: [claim] }\nblock: { resolve_on: [reply-to] }\n';
  test('absent sections = the pre-policy values (60 s knock · no backoff)', () => {
    const p = parsePullPolicy(base);
    expect([p.panesCache, p.knock]).toEqual([PANES_CACHE_DEFAULT, KNOCK_DEFAULT]);
    expect(legacyPullPolicy().knock).toEqual({ intervalMs: 60_000, emptyBackoffMaxMs: 60_000 });
  });
  test('seconds → ms · bad shapes refused', () => {
    const p = parsePullPolicy(base + 'panes: { ttl_s: 10, max_stale_s: 20, refresh_wait_s: 2 }\nknock: { interval_s: 60, empty_backoff_max_s: 240 }\n');
    expect([p.panesCache, p.knock]).toEqual([{ ttlMs: 10_000, maxStaleMs: 20_000, refreshWaitMs: 2_000 }, { intervalMs: 60_000, emptyBackoffMaxMs: 240_000 }]); // 출처: #45454 (work-pull.yaml fixture)
    expect(() => parsePullPolicy(base + 'panes: { ttl_s: 30, max_stale_s: 10 }\n')).toThrow(/max_stale_s/);
    expect(() => parsePullPolicy(base + 'knock: { interval_s: 60, empty_backoff_max_s: 30 }\n')).toThrow(/empty_backoff_max_s/);
    expect(() => parsePullPolicy(base + 'knock: { interval_s: 0 }\n')).toThrow(/interval_s/);
  });
  test('the shipped file parses (panes 30/300 · knock 60/240)', () => {
    const { loadPullPolicy } = require('./policy.js') as typeof import('./policy.js');
    const p = loadPullPolicy();
    expect([p.panesCache, p.knock]).toEqual([{ ttlMs: 30_000, maxStaleMs: 300_000, refreshWaitMs: 3_000 }, { intervalMs: 60_000, emptyBackoffMaxMs: 240_000 }]); // 출처: #45454 (work-pull.yaml shipped)
  });
});

describe('the live walk spawns no child for owners\' activity', () => {
  test('ctx.active() reads the shared file — spawnElanousSync is never called', async () => {
    const spawned: unknown[] = [];
    mock.module('../../instance/spawn-elanous.js', () => ({
      ...require('../../instance/spawn-elanous.js'),
      spawnElanousSync: (...a: unknown[]) => { spawned.push(a); return { status: 1, stdout: '', stderr: '' }; },
    }));
    const { liveWorkNextContext } = await import('./board-walk-live.js');
    const path = panesCachePath(); // the test universe's instance root (test/preload-isolation.ts) — kept and restored anyway
    expect(path).not.toBe(panesCachePath(prodInstanceRoot())); // never the operating instance
    require('node:fs').mkdirSync(join(path, '..'), { recursive: true });
    const before = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const now = Date.now();
    writeFileSync(path, JSON.stringify({ atMs: now, body: { panes: [{ seat: 'HAND-01', activityState: 'working', lastEventAtMs: now }] } }));
    try {
      const active = liveWorkNextContext(now).active();
      expect(active?.get('HAND-01')).toBe(now);
      expect(spawned).toEqual([]);
    } finally { if (before === null) rmSync(path, { force: true }); else writeFileSync(path, before); }
  });
});
