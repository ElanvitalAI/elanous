// GUARDIAN-LOAD-DRAIN — the live drain / release through the product entry (runHostLoadReliefLive · real clamp files):
// a two-host lane whose hosts are both drained cuts the stage, and one host recovering reopens the lane → the stage cut is lifted
// while the other host stays drained · a closed lane whose stage cap is unknown is not a drain (ok false · retried) · the act and
// recover lines are judged on the exact ratio. Fakes: the ssh process table · kill · mail (boundary only).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClamps, readHostClamps, writeHostClamp } from '../res-organs/index.js';
import { loadReliefPolicy, readReliefRows, runHostLoadReliefLive, type ReliefLanes } from './live.js';
import type { ReliefHostIn } from './index.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const policy = loadReliefPolicy();
const T0 = Date.UTC(2026, 11, 19, 5, 0, 0);
const MIN = 60_000; // 출처: #48217 — 장면 시계(1분 = 60 000 ms · 하루 clamp · 두 맥박 이상) 그대로(NUMGUARD)
const ports = { observe: () => 'me', registry: () => [], kill: () => ({ killed: [], skipped: [] }) };

function world(lanes: ReliefLanes) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'relief-live-')); roots.push(stateRoot);
  const tick = (min: number, hosts: ReliefHostIn[]) => runHostLoadReliefLive({ stateRoot, resRoot: null, hosts, nowMs: T0 + min * MIN, localHost: 'hq', post: () => 1, ports, policy, lanes });
  return { stateRoot, tick };
}
const h = (host: string, load1: number): ReliefHostIn => ({ host, reachable: true, load1, ncpu: 32 });

test('two-host lane: both drained → stage at the floor · one recovers → stage cut lifted, the other host stays clamped', () => {
  const w = world({ hosts: () => ['a', 'b'], cap: () => 6, floor: () => 1 });
  w.tick(0, [h('a', 320), h('b', 320)]);
  w.tick(policy.sustainMin, [h('a', 320), h('b', 320)]);
  expect(readClamps(w.stateRoot).map(c => [c.stage, c.cap]).sort()).toEqual(policy.drainStages.map(s => [s, 1]).sort());
  w.tick(policy.sustainMin + 5, [h('a', 10), h('b', 320)]);
  expect(readClamps(w.stateRoot)).toEqual([]);
  expect([...new Set(readHostClamps(w.stateRoot).map(c => c.host))]).toEqual(['b']);
});

test('a closed lane whose stage cap is unknown is not a drain: ok false, not marked drained, retried next pulse', () => {
  const w = world({ hosts: () => ['a'], cap: () => null, floor: () => 1 });
  w.tick(0, [h('a', 320)]);
  const r = w.tick(policy.sustainMin, [h('a', 320)]);
  expect(r.hosts[0]!.drained).toBe(false);
  w.tick(policy.sustainMin + 5, [h('a', 320)]);
  const drains = readReliefRows(w.stateRoot).filter(x => x.action === 'drain');
  expect(drains.map(x => x.ok)).toEqual([false, false]);
  expect(drains[0]!.line).toContain('단계 상한을 모름');
});

test('a lane view that cannot answer (null · throws) is not a drain: ok false, not marked drained, retried next pulse', () => {
  for (const hosts of [() => null, () => { throw new Error('stage-slots unreadable'); }]) {
    const w = world({ hosts, cap: () => 6, floor: () => 1 });
    w.tick(0, [h('a', 320)]);
    const r = w.tick(policy.sustainMin, [h('a', 320)]);
    expect(r.hosts[0]!.drained).toBe(false);
    const drains = readReliefRows(w.stateRoot).filter(x => x.action === 'drain');
    expect(drains.map(x => x.ok)).toEqual([false]);
    expect(drains[0]!.line).toContain('레인 조회 실패');
  }
});

test('act and recover lines are judged on the exact ratio (3.0004 over · 1.4996 recovered)', () => {
  const w = world({ hosts: () => ['a', 'z'], cap: () => 6, floor: () => 1 });
  const over = 32 * policy.overLoadPerCpu + 0.0128; // 출처: 3.0004 × 32 — rounds to 3.000 at three digits
  w.tick(0, [h('a', over)]);
  const r = w.tick(policy.sustainMin, [h('a', over)]);
  expect(r.hosts[0]!.drained).toBe(true);
  const under = 32 * policy.recoverLoadPerCpu - 0.0128; // 출처: 1.4996 × 32 — rounds to 1.500
  const r2 = w.tick(policy.sustainMin + 5, [h('a', under)]);
  expect(r2.hosts[0]!.drained).toBe(false);
});

test('one host recovers while the lane cannot be read: the release is not a success (stage cut kept) and the next pulse finishes it', () => {
  let laneDown = false;
  const w = world({ hosts: () => { if (laneDown) throw new Error('stage-slots unreadable'); return ['a', 'b']; }, cap: () => 6, floor: () => 1 });
  w.tick(0, [h('a', 320), h('b', 320)]);
  w.tick(policy.sustainMin, [h('a', 320), h('b', 320)]);
  laneDown = true;
  const r = w.tick(policy.sustainMin + 5, [h('a', 10), h('b', 320)]);
  expect(r.hosts.find(x => x.host === 'a')!.drained).toBe(true);
  expect(readReliefRows(w.stateRoot).filter(x => x.action === 'drain-release').map(x => x.ok)).toEqual([false]);
  expect(readClamps(w.stateRoot).length).toBe(policy.drainStages.length);
  laneDown = false;
  const r2 = w.tick(policy.sustainMin + 10, [h('a', 10), h('b', 320)]);
  expect(r2.hosts.find(x => x.host === 'a')!.drained).toBe(false);
  expect(readReliefRows(w.stateRoot).filter(x => x.action === 'drain-release').map(x => x.ok)).toEqual([false, true]);
  expect(readClamps(w.stateRoot)).toEqual([]);
});

test('another host recovering never lifts this organ\'s stage cut of a lane it is not on (closed by another writer\'s host clamp)', () => {
  const lanesOf = (s: string) => (s === policy.drainStages[0] ? ['y'] : ['y', 'z']);
  const w = world({ hosts: lanesOf, cap: () => 6, floor: () => 1 });
  for (const stage of policy.drainStages) writeHostClamp(w.stateRoot, { stage, host: 'y', untilMs: T0 + 1440 * MIN, why: 'GATE-DESK runner-loss hold', at: new Date(T0).toISOString() }, T0); // 출처: #48217 — 다른 작성자 하루 clamp
  w.tick(0, [h('y', 320), h('z', 320)]);
  w.tick(policy.sustainMin, [h('y', 320), h('z', 320)]);
  const cutBefore = readClamps(w.stateRoot).map(c => c.stage).sort();
  w.tick(policy.sustainMin + 5, [h('y', 320), h('z', 10)]);
  expect(readClamps(w.stateRoot).map(c => c.stage)).toContain(policy.drainStages[0]);
  expect(cutBefore).toContain(policy.drainStages[0]);
});

test('the lane changed since the cut: a recovering host no longer on it still lifts the cut of a lane that is now open', () => {
  let lane = ['a', 'b'];
  const w = world({ hosts: () => lane, cap: () => 6, floor: () => 1 });
  w.tick(0, [h('a', 320), h('b', 320)]);
  w.tick(policy.sustainMin, [h('a', 320), h('b', 320)]);
  expect(readClamps(w.stateRoot).length).toBe(policy.drainStages.length);
  lane = ['b', 'c'];
  w.tick(policy.sustainMin + 5, [h('a', 10), h('b', 320)]);
  expect(readClamps(w.stateRoot)).toEqual([]);
});

test('the lane grows an open host while its hosts stay over: the next pulse lifts this organ\'s stage cut and keeps the host clamps', () => {
  let lane = ['a', 'b'];
  const w = world({ hosts: () => lane, cap: () => 6, floor: () => 1 });
  w.tick(0, [h('a', 320), h('b', 320)]);
  w.tick(policy.sustainMin, [h('a', 320), h('b', 320)]);
  expect(readClamps(w.stateRoot).length).toBe(policy.drainStages.length);
  lane = ['a', 'b', 'c'];
  w.tick(policy.sustainMin + 5, [h('a', 320), h('b', 320)]);
  expect(readClamps(w.stateRoot)).toEqual([]);
  expect([...new Set(readHostClamps(w.stateRoot).map(c => c.host))].sort()).toEqual(['a', 'b']);
});
