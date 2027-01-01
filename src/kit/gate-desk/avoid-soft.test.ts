// GATE-DESK-AVOID-SOFT (OP 12-10 08:1x KST live): 9 pregate-light jobs logged «avoid-only-room» pass after pass — the lane's only
// free room sat on hosts in their avoid_hosts (a host they once failed on) while other known hosts were full. avoid_hosts is now
// a preference: after desk.avoid_soft_after_min queued the job takes the avoided room, except a host it failed on
// desk.avoid_hard_strikes times (params.avoid_log), which stays out.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, hardAvoidHosts, parseJobKinds, submit } from './index.js';

const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const min = (n: number) => n * 60_000; // not-policy: unit conversion

const world = (t0: number) => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-avoid-soft-')); dirs.push(dir);
  return fileDeskStore(dir, () => t0);
};
// spot1 has room · minim5 is known (registry) but full → the job that avoids spot1 has «avoid-only-room»
const deps = (t: number, launched: string[]) => ({
  nowMs: t, runnerHost: 'hq0', alive: () => true, kill: () => {},
  launch: (j: { host?: string }) => { launched.push(j.host ?? '?'); return 42; },
  room: (lane: string) => (lane === 'pregate' ? [{ host: 'spot1', free: 4 }, { host: 'minim5', free: 0 }] : []),
  registryHosts: () => new Set(['spot1', 'minim5']),
});

test('shipped policy: avoid is soft after 15 min · a host failed on twice stays out', () => {
  expect(kinds.desk.avoidSoftAfterMin).toBe(15);
  expect(kinds.desk.avoidHardStrikes).toBe(2);
  expect([...hardAvoidHosts('spot1,minim5,spot1', 2)]).toEqual(['spot1']);
  expect([...hardAvoidHosts('spot1', 2)]).toEqual([]);
});

test('avoid-only-room inside the soft window waits · past it the job runs on the avoided host with room', () => {
  const store = world(0);
  const sub = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '1', head: 'a'.repeat(40), avoid_hosts: 'spot1', avoid_log: 'spot1' } }, 0);
  const launched: string[] = [];
  const early = dispatchOnce(store, kinds, deps(min(5), launched));
  expect(launched).toEqual([]);
  expect(early.avoidOnlyRoom?.[0]?.key).toBe(sub.job.key);
  const late = dispatchOnce(store, kinds, deps(min(16), launched));
  expect(launched).toEqual(['spot1']);
  expect(late.avoidOnlyRoom).toBeUndefined();
  expect(store.read(sub.job.key)!.status).toBe('running');
});

test('a host the job failed on twice stays out even past the soft window (it waits for minim5)', () => {
  const store = world(0);
  submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '2', head: 'b'.repeat(40), avoid_hosts: 'spot1', avoid_log: 'spot1,spot1' } }, 0);
  const launched: string[] = [];
  dispatchOnce(store, kinds, deps(min(30), launched));
  expect(launched).toEqual([]);
});

test('the desk infra requeue logs each failing host (two failures on one host = a hard strike)', () => {
  const store = world(0);
  const sub = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '3', head: 'c'.repeat(40) } }, 0);
  const launched: string[] = [];
  dispatchOnce(store, kinds, deps(1_000, launched));
  expect(store.read(sub.job.key)!.host).toBe('spot1');
  finish(store, sub.job.key, 1, { rc: null, why: 'infra push-failed rc=128', failed: true }, 2_000);
  dispatchOnce(store, kinds, deps(3_000, launched));
  const j = store.read(sub.job.key)!;
  expect(j.params.avoid_hosts).toBe('spot1');
  expect(j.params.avoid_log).toBe('spot1');
});

test('a running landed trip owns its queued riders until it ends', () => {
  const store = world(0);
  const params = { merged: 'true', on_main: 'b'.repeat(40) };
  const leader = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { ...params, pr: '20', head: 'a'.repeat(40) } }, 0).job;
  const rider = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { ...params, pr: '21', head: 'c'.repeat(40) } }, 0).job;
  store.write({ ...leader, status: 'running', host: 'minim5', startedAt: new Date(0).toISOString(), remoteRun: { id: 'active', delta: null }, riders: [{ key: rider.key, pr: '21', head: rider.params.head! }] });
  const launched: string[] = [];
  dispatchOnce(store, kinds, deps(1_000, launched));
  dispatchOnce(store, kinds, deps(2_000, launched));
  expect(launched).toEqual([]);
  expect(store.read(rider.key)?.status).toBe('queued');
  store.write({ ...store.read(leader.key)!, status: 'failed' });
  dispatchOnce(store, kinds, deps(3_000, launched));
  expect(launched).toEqual(['spot1']);
  expect(store.read(rider.key)?.status).toBe('running');
});

test('receipts that travel with a running check take no place from the others', () => {
  const store = world(0);
  const ask = (pr: number, extra: Record<string, string> = {}) =>
    submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { ...extra, pr: String(pr), head: String(pr).padStart(40, 'a') } }, pr).job;
  const trip = { merged: 'true', on_main: 'b'.repeat(40) };
  const leader = ask(20, trip), riders = [21, 22, 23, 24].map(pr => ask(pr, trip)), others = [31, 32].map(pr => ask(pr, trip));
  store.write({ ...leader, status: 'running', host: 'minim5', startedAt: new Date(0).toISOString(), remoteRun: { id: 'active', delta: null },
    riders: riders.map(r => ({ key: r.key, pr: r.params.pr!, head: r.params.head! })) });
  const started: string[] = [];
  const report = dispatchOnce(store, kinds, { ...deps(1_000, []), launch: j => { started.push(j.key); return 42; },
    room: lane => lane === 'pregate' ? [{ host: 'spot1', free: 2 }] : [] });
  expect(started.sort()).toEqual(others.map(o => o.key).sort());
  expect(riders.map(r => report.waiting?.find(w => w.key === r.key)?.why)).toEqual(riders.map(() => 'travels with a running check'));
});

test('landed main second measurement never dispatches to its first host after soft avoidance expires', () => {
  const store = world(0);
  const sub = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '10', head: 'a'.repeat(40), merged: 'true', on_main: 'b'.repeat(40), avoid_hosts: 'spot1' } }, 0);
  store.write({ ...sub.job, mainMeasurements: [{ host: 'SPOT1' }] } as typeof sub.job);
  const launched: string[] = [];
  dispatchOnce(store, kinds, deps(min(30), launched));
  expect(launched).toEqual([]);
  expect(store.read(sub.job.key)?.status).toBe('queued');
  const available = { ...deps(min(30), launched), room: () => [{ host: 'spot1', free: 4 }, { host: 'minim5', free: 4 }] };
  dispatchOnce(store, kinds, available);
  expect(launched).toEqual(['minim5']);
});

test('GATE-DESK-PLATFORM-AWARE-DISPATCH-1: submit normalizes legacy params.avoid into avoid_hosts across edges and resubmit', () => {
  const store = world(0);
  const head = 'd'.repeat(40);
  const first = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '4', head, avoid: 'spot1', avoid_hosts: 'minim5' } }, 0);
  expect('avoid' in first.job.params).toBe(false);
  expect(first.job.params.avoid_hosts).toBe('minim5,spot1');

  const repeated = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '4', head, avoid: 'spot1', avoid_hosts: 'minim5' } }, 1_000);
  expect(repeated.reused).toBe(true);
  expect(repeated.job.key).toBe(first.job.key);

  const cleared = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '4', head, avoid: '', avoid_hosts: '' } }, 2_000);
  expect('avoid' in cleared.job.params).toBe(false);
  expect(cleared.job.params.avoid_hosts).toBe('');

  const updated = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '4', head, avoid: 'spot1, spot1' } }, 2_500);
  expect(updated.reused).toBe(true);
  expect('avoid' in updated.job.params).toBe(false);
  expect(updated.job.params.avoid_hosts).toBe('spot1');

  const emptyOnly = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '5', head, avoid: '' } }, 3_000);
  expect('avoid' in emptyOnly.job.params).toBe(false);
  expect('avoid_hosts' in emptyOnly.job.params).toBe(false);

  const legacyStore = world(0);
  const legacyOnly = submit(legacyStore, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '6', head, avoid: 'spot1' } }, 4_000);
  expect('avoid' in legacyOnly.job.params).toBe(false);
  expect(legacyOnly.job.params.avoid_hosts).toBe('spot1');
  const launched: string[] = [];
  const early = dispatchOnce(legacyStore, kinds, deps(4_000 + min(5), launched));
  expect(launched).toEqual([]);
  expect(early.avoidOnlyRoom?.some(j => j.key === legacyOnly.job.key)).toBe(true);
});

test('gone fault second witness never relaxes the first server exclusion', () => {
  const store = world(0);
  const sub = submit(store, kinds, { kind: 'offload-run', by: 'gone-faults', params: { snapshot: 'a'.repeat(40), cmd: '["true"]', cwd: '.', nonce: 'pair-1', gone_server: '1', avoid_hosts: 'spot1' } }, 0);
  const launched: string[] = [];
  const base = deps(min(30), launched);
  dispatchOnce(store, kinds, { ...base, room: (lane: string) => lane === 'test-run' ? [{ host: 'spot1', free: 4 }] : [], registryHosts: () => new Set(['spot1']) });
  expect(launched).toEqual([]);
  expect(store.read(sub.job.key)?.status).toBe('queued');
  dispatchOnce(store, kinds, { ...base, room: (lane: string) => lane === 'test-run' ? [{ host: 'spot1', free: 4 }, { host: 'minim5', free: 4 }] : [] });
  expect(launched).toEqual(['minim5']);
});
