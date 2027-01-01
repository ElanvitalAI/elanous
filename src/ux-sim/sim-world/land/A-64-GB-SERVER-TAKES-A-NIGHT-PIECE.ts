// A-64-GB-SERVER-TAKES-A-NIGHT-PIECE (1 January): the night's run of all tests and scenes finished 6 of 80 pieces. A rule let a piece
// run only on a machine with 64 GB in all; a server sold as 64 GB reports 62 to 63, so all 29 rented servers were refused. One of
// the three machines left lost every piece within three minutes of its start. 74 pieces waited nine hours and nobody was told.
// Here: (1) the floor is the policy's value: a server that reports 63 takes a piece, one that reports 31 or nothing does not;
// (2) work that is free to go and that no machine really takes for the policy's time is said once, with what the machines say.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, type RoomHost } from '../../../kit/gate-desk/index.js';
import { mainSuitePass, parseMainSuitePolicy } from '../../../kit/gate-desk/main-suite.js';
import { machineReasons, nobodyTook, type NobodyTookJob, type NobodyTookState } from '../../../kit/gate-desk/nobody-took.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-64-GB-SERVER-TAKES-A-NIGHT-PIECE',
  title: 'A server that reports 63 GB takes a night piece, and work that no machine takes is said once',
  async run(ctx) {
    const policies = resolve(import.meta.dir, '../../../../graphs/policies');
    const kinds = parseJobKinds(readFileSync(join(policies, 'job-kinds.yaml'), 'utf8'));
    const policy = { ...parseMainSuitePolicy(readFileSync(join(policies, 'main-suite.yaml'), 'utf8')), pieces: 3 };
    const now = Date.parse('2026-12-31T13:00:00.000Z');
    const ports = { main: () => 'a'.repeat(40), files: () => [], landed: () => new Set<number>(), board: () => { throw Error('unexpected board read'); }, unfinished: () => {} };
    const night = (name: string, room: RoomHost[]) => {
      const root = join(ctx.universeRoot, name), store = fileDeskStore(join(root, 'gate-desk'), () => now);
      mainSuitePass(store, kinds, policy, ports, root, now);
      const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim', alive: () => true, kill: () => {}, launch: () => 7, room: () => room, registryHosts: () => new Set(room.map(host => host.host)) });
      return { launched: report.launched.map(job => job.host).sort(), waiting: (report.waiting ?? []).filter(w => w.kind === 'main-suite') };
    };
    // (1) what the machines themselves report, as on 1 January
    const rented = (n: number): RoomHost => ({ host: `rented-${n}`, free: 1, memAvailGb: 58, memTotalGb: 63 });
    const smallMac: RoomHost = { host: 'small-mac', free: 1, memAvailGb: 30, memTotalGb: 31 }, unknown: RoomHost = { host: 'unknown-total', free: 1, memAvailGb: 100 };
    const floor = kinds.kinds.get('main-suite')?.hostTotalGbMin;
    assert.ok(typeof floor === 'number' && floor > 31 && floor <= 62, `the policy's floor (${floor}) does not lie between a 32 GB machine and what a 64 GB server reports`);
    const mixed = night('mixed', [smallMac, unknown, rented(1), rented(2), rented(3)]);
    assert.deepEqual(mixed.launched, ['rented-1', 'rented-2', 'rented-3'], `C1: a server that reports 63 GB did not take a piece, or a small or unknown one did · ${JSON.stringify(mixed)}`);
    const none = night('none', [smallMac, unknown]);
    assert.deepEqual(none.launched, [], 'C2: a machine that reports 31 GB, or whose total is unknown, took a piece');
    assert.equal(none.waiting.length, 3);
    assert.ok(none.waiting.every(w => w.why.includes('small-mac: suite host memory unknown or too small') && w.why.includes('unknown-total: suite host memory unknown or too small')), `C2: the waiting pieces do not say why · ${none.waiting[0]?.why}`);

    // (2) nobody took it: the real waiting reasons of (1), looked at over an hour
    const minutes = kinds.desk.nobodyTookMin;
    assert.ok(typeof minutes === 'number' && minutes > 0, 'the policy has no time for «nobody took it»');
    const at = (min: number) => now + min * 60_000, iso = (min: number) => new Date(at(min)).toISOString();
    let state: NobodyTookState = {};
    const told: string[] = [], ended: string[] = [];
    const look = (min: number, waiting: readonly { kind: string; why: string }[], jobs: readonly NobodyTookJob[]) => {
      const r = nobodyTook(state, waiting, jobs, at(min), minutes);
      state = r.state; told.push(...r.tell.map(t => `${min}: ${t.line}`)); ended.push(...r.over.map(kind => `${min}: ${kind}`));
    };
    // a machine that loses every piece within three minutes: a start that never outlives its start
    const dying = (min: number): NobodyTookJob => ({ kind: 'main-suite', status: 'running', startedAt: iso(min - 2) });
    for (let min = 0; min < minutes; min += 5) look(min, none.waiting, [dying(min)]);
    assert.deepEqual(told, [], `C3: said before the policy's ${minutes} minutes were over · ${told[0]}`);
    look(minutes, none.waiting, [dying(minutes)]);
    assert.equal(told.length, 1, 'C3: not said when the time was over');
    assert.match(told[0]!, /No machine has taken «main-suite» for \d+ minutes: 3 wait\. What the machines say: suite host memory unknown or too small \(2 machines\)\./u, `C3: the line does not carry the number and the machines' reason · ${told[0]}`);
    assert.match(told[0]!, /not with an acknowledgement\.$/u);
    for (let min = minutes + 5; min <= minutes + 30; min += 5) look(min, none.waiting, [dying(min)]);
    assert.equal(told.length, 1, 'C4: said a second time while nothing changed');
    // E1: a piece that outlives its start ends it; when it stops again, the clock begins anew and it is said again only after the full time
    look(minutes + 35, none.waiting, [{ kind: 'main-suite', status: 'running', startedAt: iso(minutes + 35 - minutes / 3) }]);
    assert.deepEqual(ended, [`${minutes + 35}: main-suite`], 'E1: a piece that really runs did not end it');
    look(minutes + 40, none.waiting, []);
    assert.equal(told.length, 1, 'E1: said at once after a real run, without the full time');
    // E2: a kind that only waits by design is never said; a piece that ended well in the time is progress
    state = {};
    for (let min = 0; min <= 3 * minutes; min += 10) look(min, [{ kind: 'main-suite', why: 'background: enough of its kind run' }], []);
    for (let min = 0; min <= 3 * minutes; min += 10) look(min, none.waiting, [{ kind: 'main-suite', status: 'done', endedAt: iso(min - 5) }]);
    assert.equal(told.length, 1, `E2: said for work that waits by design, or while pieces end well · ${told.slice(1).join(' | ')}`);
    // E3: the reasons are counted by machine, the largest first
    assert.equal(machineReasons(['a: overloaded, b: too small, c: too small', 'a: overloaded, b: too small, c: too small']), 'too small (2 machines) · overloaded (1 machine)');

    ctx.recorder.event('night.64gb-server', { floor, launched: mixed.launched, waitingWithoutOne: none.waiting.length, told: told.length });
    return { ok: true };
  },
}];
