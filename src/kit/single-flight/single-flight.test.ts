// FED-SNAPSHOT-SINGLE-FLIGHT ⑤ — the four numbers of the 12-02 incident, each against real processes / a real lock / real git:
//   10 concurrent callers → 1 run · a call inside the TTL → 0 runs · a deadline-expired process that ignores SIGTERM → 0
//   processes left · 200 shas → ≤ 2 git processes. Expected values are literals (not derived from the policy file).
import { afterAll, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { singleFlight, type Cached, type SingleFlightPolicy } from './index.js';
import { commitTimesBatch, spawnGit, type GitRunner } from '../feature-overlap/git.js';
import { resetSharedLiveOverlapMap, sharedLiveOverlapMap } from '../feature-overlap/live.js';
import { parseRunControl } from '../../fed-observe/run-control.js';

const roots: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); roots.push(d); return d; };
afterAll(() => { for (const d of roots) rmSync(d, { recursive: true, force: true }); });

const POLICY: SingleFlightPolicy = { ttlMs: 120_000, waitMs: 10_000, staleLockMs: 300_000, pollMs: 20 };

function fileCache(dir: string): { read: () => Cached<number> | null; write: (v: number) => void } {
  const p = join(dir, 'result.json');
  return {
    read: () => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Cached<number> : null),
    write: (v) => writeFileSync(p, JSON.stringify({ at: Date.now(), value: v })),
  };
}

describe('single flight', () => {
  test('10 concurrent callers → the expensive run happens once; all 10 get its value', async () => {
    const dir = tmp('sf-10-');
    const cache = fileCache(dir);
    let runs = 0;
    const compute = async (): Promise<number> => { runs++; await new Promise(r => setTimeout(r, 300)); cache.write(42); return 42; };
    const results = await Promise.all(Array.from({ length: 10 }, () => singleFlight(join(dir, 'x.lock'), POLICY, cache.read, compute)));
    expect(runs).toBe(1);
    expect(results.map(r => r.value)).toEqual([42, 42, 42, 42, 42, 42, 42, 42, 42, 42]);
    expect(results.filter(r => r.source === 'computed').length).toBe(1);
    expect(results.filter(r => r.source === 'waited').length).toBe(9);
    expect(existsSync(join(dir, 'x.lock'))).toBe(false);
  });

  test('inside the TTL a second call runs nothing (cache) · past it, one run', async () => {
    const dir = tmp('sf-ttl-');
    const cache = fileCache(dir);
    let runs = 0;
    const compute = (): number => { runs++; cache.write(7); return 7; };
    await singleFlight(join(dir, 'x.lock'), POLICY, cache.read, compute);
    const again = await singleFlight(join(dir, 'x.lock'), POLICY, cache.read, compute);
    expect(runs).toBe(1);
    expect(again.source).toBe('cache');
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ at: Date.now() - 121_000, value: 7 }));
    const expired = await singleFlight(join(dir, 'x.lock'), POLICY, cache.read, compute);
    expect(runs).toBe(2);
    expect(expired.source).toBe('computed');
  });

  test('a lock left by a dead pid is reclaimed; a live holder past the wait → the last result with its age (stale)', async () => {
    const dir = tmp('sf-lock-');
    const cache = fileCache(dir);
    writeFileSync(join(dir, 'x.lock'), '2147483\n'); // no such pid
    const r1 = await singleFlight(join(dir, 'x.lock'), POLICY, cache.read, () => { cache.write(5); return 5; });
    expect(r1.source).toBe('computed');
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ at: Date.now() - 200_000, value: 5 }));
    writeFileSync(join(dir, 'x.lock'), `${process.pid}\n`); // held by a live process (this one)
    let runs = 0;
    const r2 = await singleFlight(join(dir, 'x.lock'), { ...POLICY, waitMs: 100 }, cache.read, () => { runs++; return 9; });
    expect(runs).toBe(0);
    expect(r2.source).toBe('stale');
    expect(r2.value).toBe(5);
  });
});

describe('hard deadline', () => {
  test('a process that catches SIGTERM inside a spawnSync loop is gone at deadline ⊕ grace, with 0 children left', async () => {
    const dir = tmp('sf-dl-');
    const script = join(dir, 'wedged.ts');
    // The 12-02 shape: a JS SIGTERM handler (the log sink's) ⊕ a synchronous child loop — SIGTERM alone never ends it.
    writeFileSync(script, `import { spawnSync } from 'node:child_process';
import { armHardDeadline } from ${JSON.stringify(join(import.meta.dir, 'index.ts'))};
process.on('SIGTERM', () => { process.exit(143); });
armHardDeadline(2000, 1000);
for (;;) spawnSync('sleep', ['0.3']);
`);
    const child = spawn(process.execPath, [script], { stdio: 'ignore' });
    const pid = child.pid!;
    await new Promise(r => setTimeout(r, 500));
    const kids = (): string[] => spawnSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' }).stdout.split('\n').map(l => l.trim().split(/\s+/)).filter(p => p[1] === String(pid)).map(p => p[0]!);
    process.kill(pid, 'SIGTERM'); // the caller gives up first: ignored, as on 12-02
    await new Promise(r => setTimeout(r, 300));
    expect(spawnSync('kill', ['-0', String(pid)]).status).toBe(0);
    const exited = await new Promise<boolean>(r => { const t = setTimeout(() => r(false), 6_000); child.once('exit', () => { clearTimeout(t); r(true); }); });
    expect(exited).toBe(true);
    await new Promise(r => setTimeout(r, 400));
    expect(kids()).toEqual([]);
  }, 15_000);
});

describe('batched git (④)', () => {
  test('200 shas (3 commits here · 197 absent) → 2 git processes · 3 commit times', () => {
    const repo = tmp('sf-git-');
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    g('init', '-q');
    const shas: string[] = [];
    for (const [i, when] of ['1700000000', '1700000100', '1700000200'].entries()) {
      writeFileSync(join(repo, 'f'), String(i)); g('add', 'f');
      spawnSync('git', ['-C', repo, 'commit', '-q', '-m', `c${i}`], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_COMMITTER_DATE: `${when} +0000`, GIT_AUTHOR_DATE: `${when} +0000` } });
      shas.push(g('rev-parse', 'HEAD').stdout.trim());
    }
    const absent = Array.from({ length: 197 }, (_, i) => i.toString(16).padStart(40, 'a'));
    let calls = 0;
    const counting: GitRunner = (cwd, args, t, o) => { calls++; return spawnGit(cwd, args, t, o); };
    const got = commitTimesBatch(counting, repo, [...shas, ...absent], 10_000);
    expect(calls).toBeLessThanOrEqual(2);
    expect(got.size).toBe(3);
    expect([...got.values()]).toEqual([1700000000000, 1700000100000, 1700000200000]);
  });

  test('one overlap map per process and state root inside the share TTL (every seat × board shares it)', () => {
    resetSharedLiveOverlapMap();
    let builds = 0;
    const build = () => { builds++; return { map: { nodes: [], edges: [] } as never, unmeasured: [], version: null }; };
    for (let seat = 0; seat < 30; seat++) sharedLiveOverlapMap('/state', 1_000_000 + seat, 60_000, build);
    expect(builds).toBe(1);
    sharedLiveOverlapMap('/state', 1_000_000 + 61_000, 60_000, build);
    expect(builds).toBe(2);
  });
});

describe('run control policy', () => {
  test('the yaml numbers in seconds → ms · a missing key keeps the guard on', () => {
    const p = parseRunControl('cacheTtlSeconds: 30\nwaitSeconds: 10\nhardDeadlineSeconds: 60\n');
    expect(p.ttlMs).toBe(30_000);
    expect(p.waitMs).toBe(10_000);
    expect(p.deadlineMs).toBe(60_000);
    expect(p.graceMs).toBe(5_000);
    expect(p.advancedMaxAgeMs).toBe(900_000);
  });
});
