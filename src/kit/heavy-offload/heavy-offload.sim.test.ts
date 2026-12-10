// HEAVY-OFFLOAD sim + edge scenes (GATE-INTAKE §11 · cell HEAVY-OFFLOAD). The desk is the real file ledger (kit/gate-desk) in a
// temp state root; the «remote host» is a detached git worktree of the pushed snapshot commit (the same bytes a host checkout
// gets), so stdout · stderr · rc are compared against a real local run. Expected values are independent literals.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as desk from '../gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runOffloadJob } from '../gate-desk/live.js';
import type { RemoteRunOutcome } from '../../self-implement/gate-remote.js';
import { casePattern, classify, cmdHashOf, isHq, kpi, parseOffloadPolicy, RC_TEMPFAIL, relativizeToCwd, remoteArgv, runawayWhy, shimRules, type OffloadPolicy, type OffloadRow } from './index.js';
import { acquireSlot, installShims, loadOffloadPolicy, offloadRun, readLedger, snapshotWorktree } from './live.js';

const REPO = resolve(import.meta.dir, '../../..');
const roots: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); roots.push(d); return d; };
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const g = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const POLICY = loadOffloadPolicy();

function fixtureRepo(): string {
  const r = tmp('offload-repo-');
  g(r, 'init', '-q', '-b', 'main'); g(r, 'config', 'user.email', 't@t'); g(r, 'config', 'user.name', 't');
  mkdirSync(join(r, 'pkg'), { recursive: true });
  writeFileSync(join(r, 'pkg', 'a.txt'), 'committed\n');
  writeFileSync(join(r, '.gitignore'), 'ignored.txt\n');
  g(r, 'add', '-A'); g(r, 'commit', '-q', '-m', 'base');
  return r;
}
/** The «remote host»: a detached worktree at exactly the snapshot commit · runs the remote argv there · removed after. */
function fakeRemote(calls: string[], mode: 'ok' | 'infra' | 'busy-once' = 'ok') {
  let busy = mode === 'busy-once';
  return (o: { repo: string; host: string; commit: string; argv: string[]; timeoutMs: number }): RemoteRunOutcome => {
    calls.push(`${o.host}:${o.commit.slice(0, 12)}`);
    if (mode === 'infra') return { kind: 'infra', reason: 'remote-bun-install', stage: 'bun-install' };
    if (busy) { busy = false; return { kind: 'busy', occupied: 2 }; }
    const wt = join(tmp('offload-host-'), 't');
    g(o.repo, 'worktree', 'add', '-q', '--detach', wt, o.commit);
    const r = spawnSync(o.argv[0]!, o.argv.slice(1), { cwd: wt, env: { PATH: process.env.PATH ?? '' } });
    g(o.repo, 'worktree', 'remove', '--force', wt);
    return { kind: 'ran', rc: r.status ?? 1, stdout: Buffer.from(r.stdout), stderr: Buffer.from(r.stderr), commit: o.commit, host: o.host, ms: 1 };
  };
}
function harness(opts: { room: string[]; remote: ReturnType<typeof fakeRemote>; policy?: Partial<OffloadPolicy> }) {
  const stateRoot = tmp('offload-state-');
  const home = tmp('offload-home-');
  const out: string[] = []; const err: string[] = []; const said: string[] = [];
  let clock = Date.parse('2026-12-07T01:00:00Z');
  const policy: OffloadPolicy = { ...POLICY, ...opts.policy };
  const base = {
    policy, home, stateRoot, env: { ELANOUS_HOST_ROLE: 'hq', PATH: process.env.PATH, ELANOUS_TEST_TIER: 'x', SECRET_TOKEN: 'no' } as NodeJS.ProcessEnv,
    out: (b: Uint8Array) => { out.push(Buffer.from(b).toString('utf8')); }, err: (b: Uint8Array) => { err.push(Buffer.from(b).toString('utf8')); },
    say: (l: string) => { said.push(l); }, sleep: (ms: number) => { clock += ms; }, now: () => clock, load1: () => 50,
    claim: (root: string, key: string) => {
      const store = liveDeskStore(root);
      const only = { ...store, list: () => store.list().filter((j) => j.status === 'running' || j.key === key) };
      desk.dispatchOnce(only, loadJobKinds(), { nowMs: clock, runnerHost: require('node:os').hostname(), alive: () => true, kill: () => {},
        room: () => opts.room.map((host) => ({ host, free: 1 })), launch: (j) => (j.key === key ? process.pid : null) });
    },
    runJob: (root: string, key: string) => {
      const store = liveDeskStore(root);
      const job = store.read(key)!;
      const o = runOffloadJob(job, { stateRoot: root, timeoutMs: 60_000, runRemote: opts.remote });
      if ('busy' in o) desk.requeueBusy(store, key, job.attempt, o.busy, clock); else desk.finish(store, key, job.attempt, o, clock);
    },
  };
  return { base, out, err, said, home, stateRoot, ledger: () => readLedger(join(home, '.elanous/heavy-offload/ledger.jsonl')) };
}

describe('HEAVY-OFFLOAD policy (one reader)', () => {
  test('classes: heavy vs light', () => {
    expect(classify(POLICY, 'bun', ['test', 'src/x.test.ts'])?.id).toBe('bun-test');
    expect(classify(POLICY, 'bun', ['test'])?.id).toBe('bun-test');
    expect(classify(POLICY, 'bun', ['run', 'test:deterministic'])?.id).toBe('bun-test');
    expect(classify(POLICY, 'bunx', ['tsc', '--noEmit'])?.id).toBe('bunx-tsc');
    expect(classify(POLICY, 'tsc', ['-p', '.'])?.id).toBe('tsc');
    expect(classify(POLICY, 'bun', ['bin/elanous.mjs', 'msg', 'list'])).toBeNull();
    expect(classify(POLICY, 'bun', ['install'])).toBeNull();
    expect(classify(POLICY, 'bun', ['testing.ts'])).toBeNull();
  });
  test('the generated shell rules answer exactly like classify (same table)', () => {
    const rules = shimRules(POLICY, { eln: ['/x/bun', '/x/elanous.mjs'], hqHosts: [], self: 'mshq', digest: 'd' });
    const table: Array<[string, string]> = [['bun', 'test src/x.test.ts'], ['bun', 'test'], ['bun', 'run test:deterministic'], ['bun', 'run build'], ['bunx', 'tsc --noEmit'], ['tsc', '-p .'], ['bun', 'bin/elanous.mjs msg list'], ['bun', 'install'], ['bun', "test it's"], ['bunx', 'prettier x']];
    for (const [tool, line] of table) {
      const sh = spawnSync('sh', ['-c', `${rules}\noffload_class "$1" "$2"`, 'sh', tool, line], { encoding: 'utf8' });
      expect(sh.stdout.trim()).toBe(classify(POLICY, tool, line.split(' '))?.id ?? '');
    }
    expect(casePattern("it's *")).toBe(`'it'\\''s '*`);
  });
  test('HQ detection: role env first, else hostname', () => {
    expect(isHq(POLICY, { ELANOUS_HOST_ROLE: 'hq' }, 'msb1', [])).toBe(true);
    expect(isHq(POLICY, { ELANOUS_HOST_ROLE: 'worker' }, 'mshq', [])).toBe(false);
    expect(isHq(POLICY, {}, 'mshq.local', ['mshq'])).toBe(true);
    expect(isHq(POLICY, {}, 'msb1', ['mshq'])).toBe(false);
  });
  test('malformed policy throws', () => {
    expect(() => parseOffloadPolicy('version: 2')).toThrow();
    expect(() => parseOffloadPolicy(readFileSync(join(REPO, 'graphs/policies/heavy-offload.yaml'), 'utf8').replace("role_env: ELANOUS_HOST_ROLE", "role_env: 'x;rm'"))).toThrow();
  });
  test('remote argv and arg relativizing', () => {
    expect(remoteArgv('pkg', { A: '1' }, ['bun', 'test'])).toEqual(['sh', '-c', 'cd "$0" && exec env "$@"', 'pkg', 'A=1', 'ELANOUS_OFFLOAD_CHILD=1', 'bun', 'test']);
    expect(relativizeToCwd(['test', '/r/pkg/a.test.ts', '/etc/x'], '/r', '/r/pkg')).toEqual(['test', 'a.test.ts', '/etc/x']);
  });
  test('runaway + kpi', () => {
    const now = Date.parse('2026-12-07T01:00:00Z');
    const row = (min: number, where: OffloadRow['where'], extra: Partial<OffloadRow> = {}): OffloadRow => ({ schema: 1, at: new Date(now - min * 60_000).toISOString(), by: 'HAND-15', cls: 'bun-test', cmdHash: 'h', cmd: 'bun test', snapshot: 's', where, host: where === 'remote' ? 'room-a' : null, waitSec: 4, runSec: 30, cpuSec: where === 'local' ? 90 : null, rc: 0, ...extra });
    const rows = [row(1, 'remote'), row(2, 'remote'), row(3, 'remote'), row(4, 'remote'), row(30, 'remote')];
    expect(runawayWhy(rows, { by: 'HAND-15', cmdHash: 'h', snapshot: 's' }, now, POLICY)).toContain('4×');
    expect(runawayWhy(rows.slice(1), { by: 'HAND-15', cmdHash: 'h', snapshot: 's' }, now, POLICY)).toBeNull();
    const k = kpi([...rows, row(5, 'local', { why: 'no-snapshot: not-a-repo' }), row(6, 'refused', { why: 'no remote host free' })], now, 60);
    expect(k.remote).toEqual({ n: 5, sec: 150, hosts: { 'room-a': 5 } });
    expect(k.hqHeavyCpuSec).toBe(90);
    expect(k.local.why).toEqual({ 'no-snapshot': 1 });
    expect(k.refused.n).toBe(1);
  });
  test('HQ in-flight cap: max slots then null · a dead holder is reclaimed', () => {
    const d = tmp('offload-slots-');
    const a = acquireSlot(d, 2); const b = acquireSlot(d, 2);
    expect(a && b).toBeTruthy();
    expect(acquireSlot(d, 2)).toBeNull();
    writeFileSync(join(d, '1.slot'), '999999');
    expect(acquireSlot(d, 2, (pid) => pid === process.pid)).toBeTruthy();
    // a cleaner lock left by a dead cleaner is cleared, and a slot whose holder is alive is never removed by a cleaner
    writeFileSync(join(d, '0.clean'), '999998');
    expect(acquireSlot(d, 2, (pid) => pid === process.pid)).toBeNull();
    expect(readFileSync(join(d, '0.slot'), 'utf8')).toBe(String(process.pid));
    a!.release();
  });
});

describe('HEAVY-OFFLOAD snapshot', () => {
  test('uncommitted ⊕ untracked go in · ignored stays out · branch · index · files untouched', () => {
    const r = fixtureRepo();
    const head = g(r, 'rev-parse', 'HEAD').stdout.trim();
    writeFileSync(join(r, 'pkg', 'a.txt'), 'edited\n'); writeFileSync(join(r, 'pkg', 'new.txt'), 'new\n'); writeFileSync(join(r, 'ignored.txt'), 'x');
    const before = g(r, 'status', '--porcelain').stdout;
    const s = snapshotWorktree(join(r, 'pkg'));
    expect(s.ok && s.dirty && s.rel).toBe('pkg');
    if (!s.ok) return;
    expect(g(r, 'show', `${s.commit}:pkg/a.txt`).stdout).toBe('edited\n');
    expect(g(r, 'show', `${s.commit}:pkg/new.txt`).stdout).toBe('new\n');
    expect(g(r, 'cat-file', '-e', `${s.commit}:ignored.txt`).status).not.toBe(0);
    expect(g(r, 'rev-parse', `${s.commit}^`).stdout.trim()).toBe(head);
    expect(g(r, 'rev-parse', 'HEAD').stdout.trim()).toBe(head);
    expect(g(r, 'status', '--porcelain').stdout).toBe(before);
    expect(snapshotWorktree(join(r, 'pkg'))).toEqual(s); // same tree on the same parent = the same commit
  });
  test('clean tree = HEAD · outside a repo = no snapshot', () => {
    const r = fixtureRepo();
    const s = snapshotWorktree(r);
    expect(s.ok && !s.dirty && s.commit).toBe(g(r, 'rev-parse', 'HEAD').stdout.trim());
    expect(snapshotWorktree(tmp('offload-norepo-'))).toEqual({ ok: false, why: 'not-a-repo' });
  });
});

describe('HEAVY-OFFLOAD scenes (sim · desk file ledger · remote = detached checkout of the snapshot)', () => {
  const CMD = ['sh', '-c', 'cat a.txt; ls; echo to-stderr >&2; echo "tier=$ELANOUS_TEST_TIER secret=${SECRET_TOKEN:-none} child=$ELANOUS_OFFLOAD_CHILD"; exit 3'];
  test('S1 HQ heavy command → runs on the room host · stdout · stderr · rc identical to a local run · uncommitted change included', () => {
    const r = fixtureRepo();
    writeFileSync(join(r, 'pkg', 'a.txt'), 'uncommitted edit\n');
    const calls: string[] = [];
    const h = harness({ room: ['minim5'], remote: fakeRemote(calls) });
    const res = offloadRun({ ...h.base, cmd: CMD, cwd: join(r, 'pkg'), by: 'HAND-15', cls: 'bun-test' });
    const local = spawnSync(CMD[0]!, CMD.slice(1), { cwd: join(r, 'pkg'), env: { PATH: process.env.PATH ?? '', ELANOUS_TEST_TIER: 'x', ELANOUS_OFFLOAD_CHILD: '1' }, encoding: 'utf8' });
    expect(res).toMatchObject({ rc: 3, where: 'remote', host: 'minim5' });
    expect(h.out.join('')).toBe(local.stdout);
    expect(h.err.join('')).toBe(local.stderr);
    expect(h.said).toEqual([]);
    expect(h.out.join('')).toContain('uncommitted edit');
    expect(h.out.join('')).toContain('tier=x secret=none child=1');
    expect(calls).toHaveLength(1);
    const [row] = h.ledger();
    expect(row).toMatchObject({ by: 'HAND-15', cls: 'bun-test', where: 'remote', host: 'minim5', rc: 3 });
    const job = liveDeskStore(h.stateRoot).read(row!.key!)!;
    expect(job.kind).toBe('offload-run');
    expect(desk.collect(liveDeskStore(h.stateRoot), 'HAND-15')).toEqual([]); // the client collected it itself
  });
  test('S2 no free host → bounded wait then one clear line · rc 75 · nothing run anywhere', () => {
    const r = fixtureRepo();
    const calls: string[] = [];
    const h = harness({ room: [], remote: fakeRemote(calls) });
    const res = offloadRun({ ...h.base, cmd: CMD, cwd: r, by: 'HAND-15' });
    expect(res.rc).toBe(RC_TEMPFAIL);
    expect(res.where).toBe('refused');
    expect(calls).toEqual([]);
    expect(h.said.at(-1)).toContain('no remote host free');
    expect(h.ledger()[0]).toMatchObject({ where: 'refused', rc: 75 });
    expect(h.ledger()[0]!.waitSec).toBe(607); // backoff 2 · 5 · 10 · 20 · then 30 s steps until wait.max_min (10 min) is passed
    expect(liveDeskStore(h.stateRoot).read(h.ledger()[0]!.key!)?.status).toBe('cancelled');
  });
  test('S3 remote infra failure → rc 75 with the why · a busy host is retried, not failed', () => {
    const r = fixtureRepo();
    const h = harness({ room: ['aws2'], remote: fakeRemote([], 'infra') });
    const res = offloadRun({ ...h.base, cmd: CMD, cwd: r, by: 'HAND-15' });
    expect(res.rc).toBe(RC_TEMPFAIL);
    expect(res.why).toContain('remote-bun-install');
    const calls: string[] = [];
    const h2 = harness({ room: ['aws2'], remote: fakeRemote(calls, 'busy-once') });
    expect(offloadRun({ ...h2.base, cmd: CMD, cwd: r, by: 'HAND-15' }).rc).toBe(3);
    expect(calls).toHaveLength(2);
  });
  test('S3b remote push rc128 / infra failure on one host requeues onto another healthy host in the room', () => {
    const r = fixtureRepo();
    const tried: string[] = [];
    const h = harness({
      room: ['minim5', 'aws2'],
      remote: (o) => {
        tried.push(o.host);
        if (o.host === 'aws2') return { kind: 'infra', reason: 'push-failed rc=128 @push', stage: 'push' };
        return fakeRemote([])(o);
      },
      policy: { envPass: [], envPassPrefix: [] },
    });
    // Force the first claim onto aws2 by ordering room with aws2 having higher free capacity via claim override.
    const hAwsFirst = {
      ...h.base,
      claim: (root: string, key: string) => {
        const store = liveDeskStore(root);
        const only = { ...store, list: () => store.list().filter((j) => j.status === 'running' || j.key === key) };
        desk.dispatchOnce(only, loadJobKinds(), {
          nowMs: h.base.now(), runnerHost: require('node:os').hostname(), alive: () => true, kill: () => {},
          room: () => [{ host: 'aws2', free: 8 }, { host: 'minim5', free: 4 }],
          launch: (j) => (j.key === key ? process.pid : null),
        });
      },
    };
    const res = offloadRun({ ...hAwsFirst, cmd: ['sh', '-c', 'echo ok'], cwd: r, by: 'OP' });
    expect(res).toMatchObject({ rc: 0, where: 'remote', host: 'minim5' });
    expect(tried).toEqual(['aws2', 'minim5']);
    expect(h.out.join('')).toContain('ok');
  });
  test('S4 the remote tool rc propagates (0 and non-zero)', () => {
    const r = fixtureRepo();
    const h = harness({ room: ['minim5'], remote: fakeRemote([]) });
    expect(offloadRun({ ...h.base, cmd: ['sh', '-c', 'exit 0'], cwd: r, by: 'A' }).rc).toBe(0);
    expect(offloadRun({ ...h.base, cmd: ['sh', '-c', 'exit 42'], cwd: r, by: 'A' }).rc).toBe(42);
  });
  test('S5 off the HQ → passthrough here · no desk job · no ledger row', () => {
    const r = fixtureRepo();
    const calls: string[] = [];
    const h = harness({ room: ['minim5'], remote: fakeRemote(calls) });
    const res = offloadRun({ ...h.base, env: { ...h.base.env, ELANOUS_HOST_ROLE: 'worker' }, cmd: ['sh', '-c', 'exit 7'], cwd: r, by: 'A' });
    expect(res).toMatchObject({ rc: 7, where: 'local', why: 'not-hq' });
    expect(calls).toEqual([]);
    expect(h.ledger()).toEqual([]);
    expect(liveDeskStore(h.stateRoot).list()).toEqual([]);
  });
  test('S6 runaway: the same command at the same snapshot the 5th time in the window → refused', () => {
    const r = fixtureRepo();
    const calls: string[] = [];
    const h = harness({ room: ['minim5'], remote: fakeRemote(calls) });
    const rcs = [1, 2, 3, 4, 5].map(() => offloadRun({ ...h.base, cmd: ['sh', '-c', 'exit 1'], cwd: r, by: 'HAND-15' }).rc);
    expect(rcs).toEqual([1, 1, 1, 1, 75]);
    expect(calls).toHaveLength(4);
    expect(h.ledger().at(-1)?.why).toContain('runaway');
  });
  test('S7 outside any repo on the HQ → local run, counted on the HQ KPI', () => {
    const h = harness({ room: ['minim5'], remote: fakeRemote([]) });
    const res = offloadRun({ ...h.base, cmd: ['sh', '-c', 'exit 0'], cwd: tmp('offload-norepo-'), by: 'A' });
    expect(res).toMatchObject({ rc: 0, where: 'local', why: 'no-snapshot: not-a-repo' });
    expect(h.ledger()[0]).toMatchObject({ where: 'local' });
    expect(cmdHashOf(['a'], '.')).toHaveLength(16);
  });
  // OFFLOAD-REMOTE-NO-SILENT-LOCAL (대표 12-09 22:0x «무거운 일은 모두 수출» · OP 22:1x: `--remote` outside the repo ran on the HQ
  // and the ledger said local@HQ — «exported» in the caller's head, HQ CPU in fact).
  test('S7b `--remote` outside any repo → refused rc 75 with the why · nothing run anywhere · ledger «refused»', () => {
    const h = harness({ room: ['minim5'], remote: fakeRemote([]) });
    const dir = tmp('offload-norepo-');
    const said: string[] = [];
    const res = offloadRun({ ...h.base, cmd: ['sh', '-c', 'touch ran-here'], cwd: dir, by: 'A', forceRemote: true, say: (l) => { said.push(l); } });
    expect(res).toMatchObject({ rc: 75, where: 'refused' });
    expect(res.why).toContain('--allow-local');
    expect(said.join('\n')).toContain('not inside a git repo');
    expect(existsSync(join(dir, 'ran-here'))).toBe(false);
    expect(h.ledger().at(-1)).toMatchObject({ where: 'refused' });
  });
  test('S7c `--remote --allow-local` outside any repo → the explicit local run (counted local on the HQ KPI)', () => {
    const h = harness({ room: ['minim5'], remote: fakeRemote([]) });
    const dir = tmp('offload-norepo-');
    const res = offloadRun({ ...h.base, cmd: ['sh', '-c', 'touch ran-here'], cwd: dir, by: 'A', forceRemote: true, allowLocal: true });
    expect(res).toMatchObject({ rc: 0, where: 'local', why: 'no-snapshot: not-a-repo' });
    expect(existsSync(join(dir, 'ran-here'))).toBe(true);
  });
});

describe('HEAVY-OFFLOAD review fixes (terra 49f97239)', () => {
  test('a repo whose snapshot fails (no HEAD yet) is not run on the HQ — rc 75 with why', () => {
    const r = tmp('offload-nohead-');
    g(r, 'init', '-q', '-b', 'main');
    const h = harness({ room: ['minim5'], remote: fakeRemote([]) });
    const res = offloadRun({ ...h.base, cmd: ['sh', '-c', 'exit 0'], cwd: r, by: 'A' });
    expect(res).toMatchObject({ rc: RC_TEMPFAIL, where: 'refused' });
    expect(res.why).toContain('snapshot failed (no-head)');
  });
  test('a finished remote run whose output files are gone is not a success', () => {
    const r = fixtureRepo();
    const h = harness({ room: ['minim5'], remote: fakeRemote([]) });
    const res = offloadRun({ ...h.base, cmd: ['sh', '-c', 'echo hi'], cwd: r, by: 'A',
      runJob: (root: string, key: string) => {
        const store = liveDeskStore(root);
        const job = store.read(key)!;
        desk.finish(store, key, job.attempt, { rc: 0, outTail: 'hi' }, Date.parse('2026-12-07T01:00:00Z'));
      } });
    expect(res).toMatchObject({ rc: RC_TEMPFAIL, where: 'refused' });
    expect(res.why).toContain('output could not be read');
  });
  test('an unknown-kind job whose local runner is alive is never reaped by time', () => {
    const store = liveDeskStore(tmp('offload-skew4-'));
    const now = Date.parse('2026-12-07T01:00:00Z');
    const all = loadJobKinds();
    const { job } = desk.submit(store, all, { kind: 'offload-run', by: 'A', params: { snapshot: 's', cmd: '["true"]', cwd: '.', nonce: 'n4' } }, now);
    store.write({ ...job, status: 'running', host: 'aws2', runner: { host: 'hq', pid: 4242 }, startedAt: new Date(now).toISOString() });
    const older = { ...all, kinds: new Map([...all.kinds].filter(([id]) => id !== 'offload-run')) };
    const killed: number[] = [];
    const deps = { runnerHost: 'hq', alive: () => true, kill: (p: number) => { killed.push(p); }, room: () => [], launch: () => null };
    expect(desk.dispatchOnce(store, older, { ...deps, nowMs: now + 600 * 60_000 }).reaped).toEqual([]);
    expect(killed).toEqual([]);
  });
});

describe('HEAVY-OFFLOAD version skew', () => {
  test('a desk that does not know offload-run leaves a live offload inside its own timeout (12-07 09:5x: an older desk SIGTERMed one)', () => {
    const store = liveDeskStore(tmp('offload-skew-'));
    const now = Date.parse('2026-12-07T01:00:00Z');
    const all = loadJobKinds();
    const { job } = desk.submit(store, all, { kind: 'offload-run', by: 'A', params: { snapshot: 's', cmd: '["true"]', cwd: '.', nonce: 'n' } }, now);
    store.write({ ...job, status: 'running', host: 'aws2', runner: { host: 'hq', pid: 4242 }, startedAt: new Date(now).toISOString() });
    const older = { ...all, kinds: new Map([...all.kinds].filter(([id]) => id !== 'offload-run')) };
    const killed: number[] = [];
    // the job carries offload-run's own timeout (30 min) from its submit: alive at 20 min → stays · past 30 ⊕ grace 2 → reaped
    expect(job.timeoutMin).toBe(30);
    const deps = { runnerHost: 'hq', alive: () => true, kill: (p: number) => { killed.push(p); }, room: () => [], launch: () => null };
    expect(desk.dispatchOnce(store, older, { ...deps, nowMs: now + 20 * 60_000 }).reaped).toEqual([]);
    expect(killed).toEqual([]);
    expect(desk.dispatchOnce(store, older, { ...deps, nowMs: now + 20 * 60_000, alive: () => false }).reaped[0]?.why).toBe('runner pid 4242 gone');
  });
  test('an unknown-kind job reaps by the timeout it carries · a legacy job without one by the desk keep window (never forever)', () => {
    const now = Date.parse('2026-12-07T01:00:00Z');
    const all = loadJobKinds();
    const older = { ...all, kinds: new Map([...all.kinds].filter(([id]) => id !== 'offload-run')) };
    const deps = { runnerHost: 'hq', alive: () => true, kill: () => {}, room: () => [], launch: () => null };
    const store = liveDeskStore(tmp('offload-skew2-'));
    const { job } = desk.submit(store, all, { kind: 'offload-run', by: 'A', params: { snapshot: 's', cmd: '["true"]', cwd: '.', nonce: 'n2' } }, now);
    store.write({ ...job, status: 'running', host: 'aws2', runner: { host: 'other-runner', pid: null }, startedAt: new Date(now).toISOString() });
    expect(desk.dispatchOnce(store, older, { ...deps, nowMs: now + 31 * 60_000 }).reaped).toEqual([]);
    expect(desk.dispatchOnce(store, older, { ...deps, nowMs: now + 33 * 60_000 }).reaped[0]?.why).toBe('past timeout 30m (kind unknown here · its own) + grace');
    const legacy = liveDeskStore(tmp('offload-skew3-'));
    const { timeoutMin: _t, ...old } = desk.submit(legacy, all, { kind: 'offload-run', by: 'A', params: { snapshot: 's', cmd: '["true"]', cwd: '.', nonce: 'n3' } }, now).job;
    legacy.write({ ...old, status: 'running', host: 'aws2', runner: { host: 'other-runner', pid: null }, startedAt: new Date(now).toISOString() });
    expect(desk.dispatchOnce(legacy, older, { ...deps, nowMs: now + 600 * 60_000 }).reaped).toEqual([]);
    expect(desk.dispatchOnce(legacy, older, { ...deps, nowMs: now + 1443 * 60_000 }).reaped[0]?.why).toBe('past timeout 1440m (kind unknown here · desk keep window) + grace');
  });
});

describe('HEAVY-OFFLOAD PATH shim', () => {
  function shimWorld() {
    const home = tmp('offload-shimhome-');
    const realDir = join(home, 'realbin'); mkdirSync(realDir);
    writeFileSync(join(realDir, 'bun'), '#!/bin/sh\necho "REAL bun $* child=${ELANOUS_OFFLOAD_CHILD:-}"\n'); chmodSync(join(realDir, 'bun'), 0o755);
    const fakeEln = join(home, 'fake-eln'); writeFileSync(fakeEln, '#!/bin/sh\necho "ELN $* active=$ELN_OFFLOAD_SHIM_ACTIVE"\nexit 9\n'); chmodSync(fakeEln, 0o755);
    const r = installShims({ eln: [fakeEln], home, dir: join(home, 'shims'), self: 'mshq', hqHosts: ['mshq'] });
    const run = (args: string[], env: Record<string, string> = {}) => spawnSync(join(r.dir, 'bun'), args, { encoding: 'utf8', env: { HOME: home, PATH: `${r.dir}:${realDir}:/usr/bin:/bin`, ...env } });
    return { r, run, realDir };
  }
  test('HQ heavy → eln offload run with class and the real tool path · exit code back', () => {
    const { r, run, realDir } = shimWorld();
    expect(r.tools.sort()).toEqual(['bun', 'bunx', 'tsc']);
    const o = run(['test', 'src/a b.test.ts'], { ELANOUS_HOST_ROLE: 'hq' });
    expect(o.stdout.trim()).toBe(`ELN offload run --class bun-test --tool-path ${realDir}/bun -- bun test src/a b.test.ts active=1`);
    expect(o.status).toBe(9);
  });
  test('light call · off the HQ · inside an offload → the real tool untouched', () => {
    const { run } = shimWorld();
    expect(run(['x.ts'], { ELANOUS_HOST_ROLE: 'hq' }).stdout.trim()).toBe('REAL bun x.ts child=');
    expect(run(['test'], { ELANOUS_HOST_ROLE: 'worker' }).stdout.trim()).toBe('REAL bun test child=');
    expect(run(['test'], { ELANOUS_HOST_ROLE: 'hq', ELANOUS_OFFLOAD_CHILD: '1' }).stdout.trim()).toBe('REAL bun test child=1');
  });
  test('no role env: the fleet name written at install decides (an HQ install offloads · another host passes through)', () => {
    const { r, run } = shimWorld();
    expect(run(['test']).stdout.trim()).toContain('ELN offload run --class bun-test');
    writeFileSync(join(r.dir, 'shim-rules.sh'), readFileSync(join(r.dir, 'shim-rules.sh'), 'utf8').replace("OFFLOAD_SELF='mshq'", "OFFLOAD_SELF='msb1'"));
    expect(run(['test']).stdout.trim()).toBe('REAL bun test child=');
  });
  test('eln that cannot start (127) → the real tool runs (fail-open)', () => {
    const { r, run } = shimWorld();
    writeFileSync(join(r.dir, 'shim-rules.sh'), readFileSync(join(r.dir, 'shim-rules.sh'), 'utf8').replace(/^OFFLOAD_ELN=.*$/mu, "OFFLOAD_ELN=''/nonexistent/eln''"));
    const o = run(['test'], { ELANOUS_HOST_ROLE: 'hq' });
    expect(o.stdout.trim()).toBe('REAL bun test child=1');
    expect(o.stderr).toContain('eln did not start');
  });
});
