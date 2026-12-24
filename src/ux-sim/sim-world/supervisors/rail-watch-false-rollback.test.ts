// GOAL-RAIL-WATCH-FALSE-ROLLBACK-PROOF: synthetic events at tickRailWatch, real state/ledger ports.
// Mutation: remove hostSlow's inconclusive returns / railBusy veto / use st.sha for Rx.prev → RED.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, windows, inherited-fd): n/a;
// no new process lifecycle or spawn mechanism, only the existing bounded smoke runner.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickRailWatch, readRailWatch, type RailWatchDeps } from '../../../land-graph/rail-watch.js';
import { runSmokesWith, loadRailWatchRollbackPolicy, railWatchBusy, railWatchRollback, previousSmokeBin } from '../../../cli/land-rail-watch-cli.js';
import { loadRailPolicy, openRequest, closeRequest, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const result = (detail: string) => [{ id: 'land-graph-status', ok: detail === 'exit 0', detail }];
function scene() {
  const root = mkdtempSync(join(tmpdir(), 'false-rollback-')); roots.push(root);
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'synthetic-host' };
  let sha = A, current = 'exit 0', previous = 'exit 0', time = Date.parse('2026-12-21T18:00:00Z');
  let reads = 0, controls = 0, rollbacks = 0;
  const alerts: string[] = [];
  const policy = { ...loadRailWatchRollbackPolicy()!, auto: true };
  const deps: RailWatchDeps = {
    stateRoot: root, now: () => new Date(time), installedSha: () => sha,
    runSmokes: () => { reads++; return result(current); },
    runPreviousSmokes: ids => { expect(ids).toEqual(['land-graph-status']); controls++; return result(previous); },
    railBusy: () => railWatchBusy(root, new Date(time)), rollbackPolicy: policy, installSource: () => 'rail-edge',
    landedBetween: () => [], recipients: ['synthetic-owner'], post: (_to, body) => { alerts.push(body); },
    rollback: () => railWatchRollback(io, () => { rollbacks++; sha = B; current = previous; return { ok: true, to: B }; }, sha),
  };
  expect(tickRailWatch(deps).status).toBe('baseline');
  sha = C;
  mkdirSync(join(root, 'rail'));
  writeFileSync(join(root, 'rail', 'DESIRED.json'), JSON.stringify({ sha: C, gen: 1 }));
  return { root, io, deps, alerts, tick: () => tickRailWatch(deps),
    samples: (n: string, p: string) => { current = n; previous = p; },
    later: () => { time += policy.timeoutBackoffMin! * 60_000; },
    clock: () => new Date(time), counts: () => [reads, controls, rollbacks], rows: () => projectRail(readRailRows(root)).entries };
}

test('both builds time out: no rollback/card; back-off then remeasure without losing the baseline', () => {
  const w = scene(); w.samples('exit timeout (60 s)', 'exit timeout (60 s)');
  expect(w.tick()).toMatchObject({ status: 'inconclusive', reason: 'host-load' });
  expect(w.counts()).toEqual([2, 1, 0]);
  expect(w.tick()).toMatchObject({ status: 'inconclusive', reason: 'host-load' });
  expect(w.counts()).toEqual([2, 1, 0]);
  expect(w.alerts).toEqual([]); expect(w.rows()).toEqual([]);
  expect(readRailWatch(w.root).sha).toBe(A);
  w.later(); w.samples('exit 0', 'exit 0');
  expect(w.tick().status).toBe('ok');
});

for (const failure of ['exit timeout (60 s)', 'exit 1 TypeError']) test(`new build ${failure}, old passes: ledger + one alert + actual Rx target closes`, () => {
  const w = scene(); w.samples(failure, 'exit 0');
  const r = w.tick();
  expect(r.status).toBe('rolled-back'); expect(r.rx?.prev).toBe(B); // last observed rail was A
  expect(w.rows()).toHaveLength(1);
  expect(w.rows()[0]).toMatchObject({ kind: 'rollback', outcome: 'ok', target: B });
  expect(w.rows()[0]!.detail).toContain(`desired=${C}; installed=${B}`);
  expect(w.alerts).toHaveLength(1); expect(w.alerts[0]).toContain(B.slice(0, 12));
  expect(w.tick().status).toBe('rollback-verified');
  expect(readRailWatch(w.root).rx?.[0]?.status).toBe('verified');
  expect(w.tick().status).toBe('same-rail'); expect(w.alerts).toHaveLength(1);
});

test('a tab wave that is still running, or died without an end row, does not keep the watch off; a real install does', () => {
  const w = scene();
  const wave = openRequest(w.io, { kind: 'update-all', door: 'graph els-update-all', actor: { actor: 'test', basis: 'scene' }, target: C }, w.clock());
  expect(wave.ok).toBe(true); w.samples('exit 0', 'exit 0');
  expect(w.tick().status).toBe('ok'); expect(readRailWatch(w.root).sha).toBe(C);
  const req = openRequest(w.io, { kind: 'rail', door: 'rail run', actor: { actor: 'test', basis: 'scene' }, target: B }, w.clock());
  expect(req.ok).toBe(true); expect(w.tick().status).toBe('rail-busy');
});

test('rail lock and open request each veto smokes, including pending Rx verification', () => {
  const w = scene();
  const lock = join(w.root, 'rail', '.rail-now.lock'); writeFileSync(lock, 'held');
  expect(w.tick().status).toBe('rail-busy'); expect(w.counts()).toEqual([1, 0, 0]);
  rmSync(lock);
  const req = openRequest(w.io, { kind: 'rollback', door: 'synthetic-rail', actor: { actor: 'test', basis: 'scene' } }, w.clock());
  expect(req.ok).toBe(true); expect(w.tick().status).toBe('rail-busy');
  expect(w.counts()).toEqual([1, 0, 0]);
  closeRequest(w.io, { id: req.id, kind: 'rollback', door: 'synthetic-rail', actor: 'test' }, { rc: 0 });
  w.samples('exit 1', 'exit 0'); expect(w.tick().status).toBe('rolled-back');
  const before = w.counts(); writeFileSync(lock, 'held');
  expect(w.tick().status).toBe('rail-busy'); expect(w.counts()).toEqual(before);
  rmSync(lock); expect(w.tick().status).toBe('rollback-verified');
});

// 12-22: 73 requests without an end row (the oldest from 11-30) kept every tick at rail-busy, so no install was checked for 12 hours.
test('an install request that never ended does not switch the check off', () => {
  const w = scene();
  const open = (min: number) => openRequest(w.io, { kind: 'rail', door: 'rail run', actor: { actor: 'test', basis: 'scene' } }, new Date(+w.clock() - min * 60_000));
  open(121); open(22 * 1440);
  w.samples('exit 0', 'exit 0');
  expect(w.tick().status).toBe('ok');
  open(119);
  expect(w.tick().status).toBe('rail-busy');
});

test('as shipped, a confirmed regression only raises the card', () => {
  const w = scene(); w.deps.rollbackPolicy = loadRailWatchRollbackPolicy()!; // as shipped
  w.samples('exit 1', 'exit 0');
  expect(w.tick()).toMatchObject({ status: 'regressed', rollbackSkipped: 'automatic rollback is off (rail-watch.yaml rollback.auto)' });
  expect(w.counts()[2]).toBe(0); expect(w.alerts).toHaveLength(1);
});

test('previous smoke resolves install.json previous without changing current', () => {
  const w = scene();
  const bin = join(w.root, 'versions', 'old-build', 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  mkdirSync(join(bin, '..'), { recursive: true }); writeFileSync(bin, '');
  writeFileSync(join(w.root, 'install.json'), JSON.stringify({ previous: 'versions/old-build', commit: C }));
  expect(previousSmokeBin(w.root)).toBe(bin);
  writeFileSync(join(w.root, 'install.json'), JSON.stringify({ previous: 'versions/../../escape' }));
  expect(previousSmokeBin(w.root)).toBeNull();
});

test('live smoke runner checks the rail veto before launching each command', () => {
  const w = scene();
  const results = runSmokesWith(join(w.root, 'must-not-launch.mjs'), undefined, undefined, () => true);
  expect(results.every(r => !r.ok && r.detail === 'rail-busy')).toBe(true);
});
