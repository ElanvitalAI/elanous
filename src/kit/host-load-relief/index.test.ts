// GUARDIAN-LOAD-ACT-BODY — edges of the pure ladder: an unreadable registry reaps nothing and hands the would-be orphans to the
// card · the policy refuses recover ≥ over · a parent of another user is still a parent (PPID ≠ 1 → never an orphan).
import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { loadKillerPolicy } from '../immune/t-killer.js';
import { parseReliefPolicy, runHostLoadRelief, type ReliefPorts, type ReliefRow } from './index.js';
import { reliefPolicyPath } from './live.js';

const raw = parse(readFileSync(reliefPolicyPath(), 'utf8')) as Record<string, unknown>;
const policy = parseReliefPolicy(raw);
const { killer, treg } = loadKillerPolicy();
const T0 = Date.UTC(2026, 11, 19, 4, 0, 0);
const TABLE = ['me',
  '4101 1 4101 2-01:00:00 145.0 900000 me bun scripts/sim-world-runner.ts --world land',
  '4300 4200 4300 2-01:00:00 140.0 800000 me bun scripts/sim-world-runner.ts --world gate',
  '4200 1 4200 3-00:00:00 0.0 9000 root /usr/sbin/sshd'].join('\n');

function run(registry: () => never[] | never) {
  const rows: ReliefRow[] = []; const cards: string[] = []; const kills: number[] = [];
  const ports: ReliefPorts = {
    observe: () => TABLE, registry, drain: () => ({ ok: true, line: 'drain' }), release: () => ({ ok: true, line: 'release' }),
    kill: (_h, c) => { kills.push(...c.map(x => x.pid)); return { killed: c.map(x => x.pid), skipped: [] }; },
    card: (_k, b) => { cards.push(b); return cards.length; }, record: (r) => { rows.push(r); },
  };
  const hosts = [{ host: 'lane-a', reachable: true, load1: 320, ncpu: 32 }];
  const a = runHostLoadRelief({ hosts, state: { hosts: {} }, policy, nowMs: T0, treg, tolerance: killer.killer.tolerance_classes }, ports);
  runHostLoadRelief({ hosts, state: a.state, policy, nowMs: T0 + policy.sustainMin * 60_000, treg, tolerance: killer.killer.tolerance_classes }, ports);
  return { rows, cards, kills };
}

test('a readable registry reaps only the PPID-1 runner — a runner under a live parent of another user is kept and carded', () => {
  const r = run(() => []);
  expect(r.kills).toEqual([4101]);
  expect(r.cards.length).toBe(1);
  expect(r.cards[0]).toContain('pid 4300');
});

test('an unreadable registry reaps nothing and hands the would-be orphan to the card', () => {
  const r = run(() => { throw new Error('ssh refused'); });
  expect(r.kills).toEqual([]);
  expect(r.cards.length).toBe(1);
  expect(r.cards[0]).toContain('pid 4101');
  expect(r.rows.filter(x => x.action === 'observe-failed').map(x => x.line)[0]).toContain('registry unreadable');
});

test('the policy refuses a recover line at or above the act line', () => {
  expect(() => parseReliefPolicy({ ...raw, recover_load_per_cpu: raw.over_load_per_cpu })).toThrow('recover_load_per_cpu');
});

test('the policy refuses a malformed act line or orphan shape', () => {
  expect(() => parseReliefPolicy({ ...raw, over_load_per_cpu: 0 })).toThrow('over_load_per_cpu');
  expect(() => parseReliefPolicy({ ...raw, orphan_targets: [{ id: 'x', command: '(', max_age_min: 0, min_cpu: 0 }] })).toThrow(); // 출처: #48214 — 착지본의 거부 시험 복원(NUMGUARD)
});

// a drained host through the decision core (fake ports at the boundary · the clamp writers are live.ts) — repair off, renewal failure
function drainedWorld(drainOk: () => boolean) {
  const rows: ReliefRow[] = []; const calls: string[] = [];
  const ports: ReliefPorts = { observe: () => 'me', registry: () => [], kill: () => ({ killed: [], skipped: [] }), card: () => 1, record: (r) => { rows.push(r); },
    drain: () => { calls.push('drain'); return drainOk() ? { ok: true, line: 'drain' } : { ok: false, line: 'drain 미완' }; },
    release: () => { calls.push('release'); return { ok: true, line: 'release' }; } };
  const tol = killer.killer.tolerance_classes;
  const hot = [{ host: 'lane-a', reachable: true, load1: 320, ncpu: 32 }];
  const a = runHostLoadRelief({ hosts: hot, state: { hosts: {} }, policy, nowMs: T0, treg, tolerance: tol }, ports);
  const b = runHostLoadRelief({ hosts: hot, state: a.state, policy, nowMs: T0 + policy.sustainMin * 60_000, treg, tolerance: tol }, ports);
  return { rows, calls, tol, state: b.state, ports, at: (min: number) => T0 + (policy.sustainMin + min) * 60_000 };
}

test('repair off: a drained host that recovers is observed only — no release call, no row', () => {
  const w = drainedWorld(() => true);
  expect(w.state.hosts['lane-a']!.drained).not.toBeNull();
  w.calls.length = 0;
  const r = runHostLoadRelief({ hosts: [{ host: 'lane-a', reachable: true, load1: 1, ncpu: 32 }], state: w.state, policy: { ...policy, enabled: false }, nowMs: w.at(5), treg, tolerance: w.tol }, w.ports);
  expect(w.calls).toEqual([]);
  expect(w.rows.filter(x => x.action === 'drain-release')).toEqual([]);
  expect(r.state.hosts['lane-a']!.drained).not.toBeNull();
});

test('a failed renewal of a live drain is a row · past drain_hold_min of the last good write the host is no longer reported drained', () => {
  let ok = true;
  const w = drainedWorld(() => ok);
  ok = false;
  const between = [{ host: 'lane-a', reachable: true, load1: 64, ncpu: 32 }]; // 2.0: under the act line, over the recover line
  const r1 = runHostLoadRelief({ hosts: between, state: w.state, policy, nowMs: w.at(5), treg, tolerance: w.tol }, w.ports);
  expect(w.rows.filter(x => x.action === 'drain-renew').map(x => x.ok)).toEqual([false]);
  expect(r1.hosts[0]!.drained).toBe(true);
  const r2 = runHostLoadRelief({ hosts: between, state: r1.state, policy, nowMs: w.at(policy.drainHoldMin + 1), treg, tolerance: w.tol }, w.ports);
  expect(r2.hosts[0]!.drained).toBe(false);
  expect(r2.hosts[0]!.why).toContain('lapsed');
  ok = true;
  const r3 = runHostLoadRelief({ hosts: between, state: r2.state, policy, nowMs: w.at(policy.drainHoldMin + 2), treg, tolerance: w.tol }, w.ports);
  expect(r3.hosts[0]!.drained).toBe(true);
});

test('a single-object pendingAfter (earlier draft state) still gets its «after» row and a new act is recorded beside it', () => {
  const rows: ReliefRow[] = [];
  const ports: ReliefPorts = { observe: () => 'me', registry: () => [], drain: () => ({ ok: true, line: 'drain' }), release: () => ({ ok: true, line: 'release' }),
    kill: () => ({ killed: [], skipped: [] }), card: () => 1, record: (r) => { rows.push(r); } };
  const legacy = { hosts: { 'lane-a': { overSince: new Date(T0 - 60 * 60_000).toISOString(), drained: null, pendingAfter: { act: 'drain', at: new Date(T0 - 5 * 60_000).toISOString(), load1: 300 } } } } as never;
  const r = runHostLoadRelief({ hosts: [{ host: 'lane-a', reachable: true, load1: 320, ncpu: 32 }], state: legacy, policy, nowMs: T0, treg, tolerance: killer.killer.tolerance_classes }, ports);
  expect(rows.filter(x => x.action === 'act-after').map(x => [x.before, x.after])).toEqual([[300, 320]]);
  expect(rows.filter(x => x.action === 'drain').length).toBe(1);
  expect(r.state.hosts['lane-a']!.pendingAfter!.map(p => p.act)).toEqual(['drain']);
});

test('an unmeasured gap restarts the over streak (no drain on a guess) · a drain not renewed past drain_hold_min reads lapsed while unmeasured', () => {
  const w = drainedWorld(() => true);
  const gone = [{ host: 'lane-a', reachable: false, load1: null, ncpu: null }];
  const u = runHostLoadRelief({ hosts: gone, state: w.state, policy, nowMs: w.at(policy.drainHoldMin + 1), treg, tolerance: w.tol }, w.ports);
  expect(u.hosts[0]!.drained).toBe(false);
  expect(u.hosts[0]!.why).toContain('lapsed');
  expect(u.state.hosts['lane-a']!.overSince).toBeNull();
  const fresh = { hosts: { 'lane-b': { overSince: new Date(T0).toISOString(), drained: null } } };
  const g = runHostLoadRelief({ hosts: [{ host: 'lane-b', reachable: false, load1: null, ncpu: null }], state: fresh, policy, nowMs: T0 + 60_000, treg, tolerance: w.tol }, w.ports);
  w.calls.length = 0;
  const back = runHostLoadRelief({ hosts: [{ host: 'lane-b', reachable: true, load1: 320, ncpu: 32 }], state: g.state, policy, nowMs: T0 + policy.sustainMin * 60_000, treg, tolerance: w.tol }, w.ports);
  expect(w.calls).toEqual([]);
  expect(back.hosts[0]!.status).toBe('over');
});

test('a host missing from the probe list restarts its over streak — back over after the gap is «over», not an instant drain', () => {
  const w = drainedWorld(() => true);
  const fresh = { hosts: { 'lane-c': { overSince: new Date(T0).toISOString(), drained: null } } };
  const g = runHostLoadRelief({ hosts: [], state: fresh, policy, nowMs: T0 + 60_000, treg, tolerance: w.tol }, w.ports);
  expect(g.state.hosts['lane-c']!.overSince).toBeNull();
  w.calls.length = 0;
  const back = runHostLoadRelief({ hosts: [{ host: 'lane-c', reachable: true, load1: 320, ncpu: 32 }], state: g.state, policy, nowMs: T0 + policy.sustainMin * 60_000, treg, tolerance: w.tol }, w.ports);
  expect(w.calls).toEqual([]);
  expect(back.hosts[0]!.status).toBe('over');
});
