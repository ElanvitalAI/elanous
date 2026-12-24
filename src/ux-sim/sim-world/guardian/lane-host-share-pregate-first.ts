import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { dispatchClaim, dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../../../kit/gate-desk/index.js';
import { deskKindsShifted, deskRoot, laneRoomByHost, loadJobKinds, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { stageSignals } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANE-HOST-SHARE-PREGATE-FIRST',
  title: 'Shared host slots go to pregate before test offload',
  async run(ctx) {
    const kinds = loadJobKinds();
    const now = Date.UTC(2026, 11, 17);
    const host = `worker-${ctx.engine}`;
    let prescriptions: unknown[] = [];
    const pass = (name: string, gates: number, tests: number, load1 = 1) => {
      const root = join(ctx.universeRoot, ctx.engine, name);
      const store = fileDeskStore(deskRoot(root), () => now);
      let key = '';
      for (let i = 0; i < tests; i++) {
        key = submit(store, kinds, { kind: 'offload-run', by: 'caller',
          params: { snapshot: 'a'.repeat(40), cmd: '["bun","test"]', cwd: '.', nonce: String(i) } }, now - 23 * 60_000).job.key;
      }
      for (let i = 1; i <= gates; i++) submit(store, kinds, { kind: 'pregate-light', by: 'author',
        params: { pr: String(i), head: 'b'.repeat(40), p0: '1' } }, now - 1).job;
      const deps: DeskDeps = {
        nowMs: now, runnerHost: ctx.engine, alive: () => true, kill: () => {}, launch: () => 123,
        registryHosts: () => new Set([host]),
        room: lane => laneRoomByHost([{ host, ok: true, why: '', capacity: 4, active: 0, ncpu: 8, load1 }],
          1, 1, () => 4, () => ({ guardian: { capacity: { load_line: 0.5 } } }), lane === 'pregate' ? store : undefined),
      };
      if (name === 'shift') {
        const shifted = deskKindsShifted(kinds, { prio_shift_offload_run: -1 });
        return dispatchClaim(store, shifted, deps, key).launched[0]?.kind;
      }
      const claim = name === 'replay' ? dispatchClaim(store, kinds, deps, key).launched.length : 0;
      const report = dispatchOnce(store, kinds, deps);
      const order = report.launched.map(j => j.kind).join(',');
      ctx.recorder.event('desk.dispatch', { name, gates, tests, claim, order, room: report.room });
      if (name === 'hot') {
        const rows = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const reason = rows.find(row => row.ev === 'host-overload');
        deps.room('pregate');
        deps.room('pregate');
        const rxPath = join(root, 'coord-homeostasis', 'prescriptions.jsonl');
        prescriptions = existsSync(rxPath) ? readFileSync(rxPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.host === host && row.sign === 'load' && row.state === 'open' && row.restorer === 'GUARDIAN') : [];
        recordTestStageSignal(store, report, root, now, null);
        const signal = stageSignals(readStageSignals(stageSignalsPath(root)), 'test').at(-1);
        ctx.recorder.event('guardian.overload', { reason, signal });
        return report.room.pregate === 0 && !order && reason?.host === host && reason.load_line === 0.5 &&
          reason.why === 'load per CPU exceeds load_line' &&
          // GUARDIAN-SLOT-STALE-GH-BUDGET: the hot host's room 0 is the overload answer — its STATE event is never a test loss
          signal?.refused['host-overload'] === undefined;
      }
      return claim === 0 && order;
    };
    // Two distinct host limits share the same debit across lane views in the shipped dispatch pass.
    const twoHostRoot = join(ctx.universeRoot, ctx.engine, 'two-host-split');
    const twoHostStore = fileDeskStore(deskRoot(twoHostRoot), () => now);
    for (let i = 0; i < 5; i++) submit(twoHostStore, kinds, { kind: 'offload-run', by: 'caller',
      params: { snapshot: 'a'.repeat(40), cmd: '["bun","test"]', cwd: '.', nonce: String(i) } }, now - 23 * 60_000);
    for (let i = 1; i <= 3; i++) submit(twoHostStore, kinds, { kind: 'pregate-light', by: 'author',
      params: { pr: String(i), head: 'b'.repeat(40), p0: '1' } }, now - 1);
    const hosts = [`${host}-small`, `${host}-large`];
    const twoHostReport = dispatchOnce(twoHostStore, kinds, {
      nowMs: now, runnerHost: ctx.engine, alive: () => true, kill: () => {}, launch: () => 123,
      registryHosts: () => new Set(hosts),
      room: lane => laneRoomByHost(hosts.map((h, i) => ({ host: h, ok: true, why: '', capacity: i ? 3 : 1,
        active: 0, ncpu: 8, load1: 1 })), 1, 1, h => h === hosts[0] ? 1 : 3,
        () => ({ guardian: { capacity: { load_line: 0.5 } } }), lane === 'pregate' ? twoHostStore : undefined),
    });
    const splitKinds = twoHostReport.launched.map(j => j.kind);
    const byHost = hosts.map(h => twoHostReport.launched.filter(j => j.host === h).length);
    const expectedSplit = ['pregate-light', 'pregate-light', 'pregate-light', 'offload-run'];
    if (JSON.stringify(splitKinds) !== JSON.stringify(expectedSplit) || JSON.stringify(byHost) !== JSON.stringify([1, 3]))
      return simWorldFailure(`two-host split expected kinds ${JSON.stringify(expectedSplit)} and host counts [1,3], observed kinds ${JSON.stringify(splitKinds)} and counts ${JSON.stringify(byHost)}`, 'two hosts share one room across both lanes');
    const actual = [pass('replay', 30, 75), pass('split', 3, 5), pass('idle', 0, 5), pass('hot', 1, 0, 5), pass('shift', 4, 1)];
    const expected = ['pregate-light,pregate-light,pregate-light,pregate-light',
      'pregate-light,pregate-light,pregate-light,offload-run',
      'offload-run,offload-run,offload-run,offload-run', true, 'offload-run'];
    const labels = ['replay priority', '3:1 split', 'empty first lane', 'overloaded host', 'shifted priority'];
    for (let i = 0; i < expected.length; i++) {
      if (actual[i] !== expected[i])
        return simWorldFailure(`${labels[i]} expected ${JSON.stringify(expected[i])}, observed ${JSON.stringify(actual[i])}`, 'shared host allocation or guardian overload signal');
    }
    if (prescriptions.length !== 1)
      return simWorldFailure(`overloaded host expected 1 guardian load prescription across three room reads, observed ${prescriptions.length}`, 'overload prescription');

    // C1 and U1: drive both populated lanes through the exported dispatch entry point with one hot and one cool host.
    const mixedRoot = join(ctx.universeRoot, ctx.engine, 'two-host-hot');
    const mixedStore = fileDeskStore(deskRoot(mixedRoot), () => now);
    for (let i = 1; i <= 2; i++) {
      submit(mixedStore, kinds, { kind: 'pregate-light', by: 'author', params: { pr: String(i), head: 'b'.repeat(40), p0: '1' } }, now - 1);
      submit(mixedStore, kinds, { kind: 'offload-run', by: 'caller', params: { snapshot: 'a'.repeat(40), cmd: '["bun","test"]', cwd: '.', nonce: String(i) } }, now - 23 * 60_000);
    }
    const [cool, hot] = hosts as [string, string];
    let hotLoad = 5;
    const mixedDeps: DeskDeps = {
      nowMs: now, runnerHost: ctx.engine, alive: () => true, kill: () => {}, launch: () => 123,
      registryHosts: () => new Set(hosts),
      room: lane => laneRoomByHost([{ host: cool, ok: true, why: '', capacity: 1, active: 0, ncpu: 8, load1: 1 },
        { host: hot, ok: true, why: '', capacity: 3, active: 0, ncpu: 8, load1: hotLoad }], 1, 1,
        h => h === cool ? 1 : 3, () => ({ guardian: { capacity: { load_line: 0.5 } } }), lane === 'pregate' ? mixedStore : undefined),
    };
    const mixed = dispatchOnce(mixedStore, kinds, mixedDeps);
    const placements = mixed.launched.map(j => [j.kind, j.host]);
    if (JSON.stringify(placements) !== JSON.stringify([['pregate-light', cool]]))
      return simWorldFailure(`two populated lanes expected only pregate-light on ${cool} with no room on ${hot}, observed ${JSON.stringify(placements)}`, 'overloaded host room');
    const eventPath = join(deskRoot(mixedRoot), 'events.jsonl');
    const reasons = readFileSync(eventPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.ev === 'host-overload' && row.host === hot);
    const observedReason = reasons.map(row => [row.host, row.lane, row.room, row.load1, row.ncpu, row.load_line, row.why]);
    const expectedReason = [[hot, 'pregate', 0, 5, 8, 0.5, 'load per CPU exceeds load_line']];
    if (JSON.stringify(observedReason) !== JSON.stringify(expectedReason))
      return simWorldFailure(`overload reason expected ${JSON.stringify(expectedReason)}, observed ${JSON.stringify(observedReason)}`, 'overload reason row');
    mixedDeps.room('pregate'); mixedDeps.room('pregate');
    const mixedRxPath = join(mixedRoot, 'coord-homeostasis', 'prescriptions.jsonl');
    const readRx = () => existsSync(mixedRxPath) ? readFileSync(mixedRxPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const openRx = readRx();
    const rxSummary = openRx.map(row => [row.host, row.sign, row.action, row.restorer, row.state]);
    const expectedRx = [[hot, 'load', 'move-heavy-work', 'GUARDIAN', 'open']];
    if (JSON.stringify(rxSummary) !== JSON.stringify(expectedRx))
      return simWorldFailure(`overload prescription expected ${JSON.stringify(expectedRx)} once across three reads, observed ${JSON.stringify(rxSummary)}`, 'overload prescription');
    hotLoad = 1; mixedDeps.room('pregate');
    const closed = readRx();
    if (closed.length !== 2 || closed[1]?.finding !== closed[0]?.finding || closed[1]?.state !== 'self-healed')
      return simWorldFailure(`cooled host expected the same prescription self-healed after its open row, observed ${JSON.stringify(closed)}`, 'overload prescription recovery');
    hotLoad = 5; mixedDeps.room('pregate');
    const reopened = readRx();
    if (reopened.length !== 3 || reopened[2]?.state !== 'open' || reopened[2]?.finding === reopened[0]?.finding)
      return simWorldFailure(`overloaded again expected a new open prescription after recovery, observed ${JSON.stringify(reopened)}`, 'overload prescription recurrence');

    // The note stands on the way of every placement: whatever is wrong with it, every host keeps the room that was measured.
    const roomOf = (name: string, spoil: (root: string, ledger: string) => void) => {
      const root = join(ctx.universeRoot, ctx.engine, name), store = fileDeskStore(deskRoot(root), () => now);
      const ledger = join(root, 'coord-homeostasis', 'prescriptions.jsonl');
      mkdirSync(join(root, 'coord-homeostasis'), { recursive: true });
      const room = (load1: number, noted = true) => laneRoomByHost([{ host: cool, ok: true, why: '', capacity: 1, active: 0, ncpu: 8, load1: 1 },
        { host: hot, ok: true, why: '', capacity: 3, active: 0, ncpu: 8, load1 }], 1, 1, h => h === cool ? 1 : 3,
      () => ({ guardian: { capacity: { load_line: 0.5 } } }), noted ? store : undefined);
      const want = JSON.stringify([room(5, false), room(1, false)]);
      spoil(root, ledger);
      let got: string;
      try { got = JSON.stringify([room(5), room(1)]); } catch (error) { got = `the measurement of all hosts failed: ${String(error)}`; }
      const rows = existsSync(ledger) && statSync(ledger).isFile() ? readFileSync(ledger, 'utf8').split('\n').filter(l => { try { return JSON.parse(l).host === hot; } catch { return false; } }).map(l => JSON.parse(l)) : [];
      const failed = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('overload-prescription-failed')).length;
      return { want, got, rows, failed, room, ledger };
    };
    const marks = (root: string) => join(deskRoot(root), 'overload-prescriptions');
    const markOf = (root: string) => join(marks(root), `${createHash('sha256').update(hot).digest('hex')}.json`);
    const brokenRow = roomOf('broken-row', (_, ledger) => writeFileSync(ledger, `{"v":1,"key":"gate-desk:${hot}:load","sta\n{"key":"gate-desk:${hot}:load","state":"op`));
    if (brokenRow.got !== brokenRow.want) return simWorldFailure(`half-written rows in the shared ledger must not change the room of any host: expected ${brokenRow.want}, observed ${brokenRow.got}`, 'broken ledger row');
    if (JSON.stringify(brokenRow.rows.map(r => r.state)) !== '["open","self-healed"]') return simWorldFailure(`the prescription must stand readable after the half-written rows: expected open then self-healed, observed ${JSON.stringify(brokenRow.rows)}`, 'broken ledger row');
    const noDisk = roomOf('no-write', (root, ledger) => { mkdirSync(ledger); });
    if (noDisk.got !== noDisk.want) return simWorldFailure(`a ledger that cannot be written must not change the room of any host: expected ${noDisk.want}, observed ${noDisk.got}`, 'ledger write failure');
    if (noDisk.failed < 1) return simWorldFailure(`a failed prescription must leave an event row: expected at least 1, observed ${noDisk.failed}`, 'ledger write failure');
    let free: (() => void) | null = null;
    const started = performance.now();
    const busy = roomOf('held-lock', root => { free = tryAdvisoryFileLock(`${markOf(root)}.lock`); });
    const waited = performance.now() - started;
    if (!free) return simWorldFailure('the scene could not take the lock that it wants to hold: expected a lock, observed none', 'held lock');
    (free as () => void)();
    if (busy.got !== busy.want || busy.rows.length) return simWorldFailure(`a held lock must be passed by with the room unchanged and no row: expected ${busy.want} and 0 rows, observed ${busy.got} and ${busy.rows.length}`, 'held lock');
    if (waited > 1000) return simWorldFailure(`a held lock must not be waited for: expected under 1000 ms, observed ${Math.round(waited)} ms`, 'held lock');
    // Somebody else closes the prescription while the host is still hot: the next look opens a new one, and only one.
    const closedBy = roomOf('closed-by-other', () => {});
    closedBy.room(5);
    const states = () => readFileSync(closedBy.ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => r.state);
    const lastRow = JSON.parse(readFileSync(closedBy.ledger, 'utf8').trim().split('\n').at(-1)!);
    appendFileSync(closedBy.ledger, `${JSON.stringify({ ...lastRow, state: 'restored' })}\n`);
    closedBy.room(5); closedBy.room(5);
    if (JSON.stringify(states()) !== '["open","self-healed","open","restored","open"]') return simWorldFailure(`a prescription that another closed while the host is hot must be opened once more: expected open, self-healed, open, restored, open, observed ${states().join(', ')}`, 'closed by another');
    return { ok: true };
  },
}];
