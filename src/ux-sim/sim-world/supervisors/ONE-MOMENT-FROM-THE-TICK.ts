// SC-997: the guardian judges the checks already in the isolated observation ledger.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refuseProductionLedgerWriteInTest } from '../../../harness/ledger-write-guard.js';
import { hostHealthTick, hostObservation, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger, type ResourceLedgerEvent } from '../../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-MOMENT-FROM-THE-TICK',
  title: 'C1 E1 U1 — the guardian reads failures already in the ledger',
  async run(ctx) {
    // SimKit's TMPDIR can itself sit inside the operational root; the ledger guard correctly refuses it.
    const tempRoot = refuseProductionLedgerWriteInTest(tmpdir(), 'resource-ledger') ? '/tmp' : tmpdir();
    const dir = mkdtempSync(join(tempRoot, 'one-moment-tick-'));
    try {
      const policy = loadHostObservationPolicy();
      const base = Date.parse('2026-12-22T23:06:00.000Z');
      const n = policy.downAfterConsecutiveFail, gap = policy.probeTimeoutSec;
      // The self-probe fixture alone shortens the silent interval: production's 30m
      // silent interval is longer than the 10s moment we need to exercise here.
      const cases = [
        { name: 'C1 incident', failures: [1.860, 1.965, 2.134, 2.139, 2.486], oks: [-110], now: 7.486, expected: 'ready', self: false },
        { name: 'U1 silent self-probe joins ledger moment', failures: [0, 0.1, 0.2, 0.3], oks: [-110], now: 2, expected: 'ready', self: true },
        { name: 'E1 consecutive', failures: Array.from({ length: n }, (_, i) => i * (gap + 1)), oks: [-110], now: (n - 1) * (gap + 1) + 1, expected: policy.downHealth, self: false },
        { name: 'E1 deadInBursts', failures: Array.from({ length: n }, (_, i) => [i * (gap + 1), i * (gap + 1) + 0.3]).flat(), oks: [-110], now: (n - 1) * (gap + 1) + 1, expected: policy.downHealth, self: false },
        { name: 'E1 one fewer', failures: Array.from({ length: n - 1 }, (_, i) => i * (gap + 1)), oks: [-110], now: Math.max(0, n - 2) * (gap + 1) + 1, expected: 'ready', self: false },
        { name: 'E1 answer between', failures: Array.from({ length: n }, (_, i) => i * (gap + 1)), oks: [-110, (gap + 1) / 2], now: (n - 1) * (gap + 1) + 1, expected: 'ready', self: false },
        { name: 'E1 exactly the limit', failures: Array.from({ length: n }, (_, i) => i * gap), oks: [-110], now: (n - 1) * gap + 1, expected: policy.downHealth, self: false },
      ];
      for (const [index, c] of cases.entries()) {
        const ledger = join(dir, `events-${index}.jsonl`);
        const observation = (sec: number, ok: boolean, source: string, host = 'worker'): WorldHostObservationEvent => hostObservation({
          host, signal: 'probe', ok, source, at: new Date(base + sec * 1000).toISOString(), ...(ok ? {} : { rc: 255 }),
        });
        const before = [
          ...c.oks.map((s, i) => observation(s, true, `check:answer-${i}`)),
          ...c.failures.map((s, i) => observation(s, false, `check:failure-${i}`)),
          ...['other-a', 'other-b', 'other-c'].map(h => observation(c.now, true, 'check:answer', h)),
        ];
        if (!recordHostObservations(before, ledger))
          return simWorldFailure(`${c.name}: the checks could not write their observations; expected ${before.length} rows recorded, observed a recording failure.`);
        // Observation rows are validated and read from the ledger, but excluded from its fold-oriented union.
        const stored = readResourceLedger(ledger) as readonly (ResourceLedgerEvent | WorldHostObservationEvent)[];
        const workerRows = stored.filter((e): e is WorldHostObservationEvent => e.event === 'world-host-observation' && e.host === 'worker');
        const expectedRows = before.filter(e => e.host === 'worker').map(e => [e.at, e.ok, e.source]);
        const observedRows = workerRows.map(e => [e.at, e.ok, e.source]);
        if (JSON.stringify(observedRows) !== JSON.stringify(expectedRows))
          return simWorldFailure(`${c.name}: the worker observations in the ledger are wrong; expected ${expectedRows.length} matching rows, observed ${observedRows.length} rows.\nExpected: ${JSON.stringify(expectedRows)}\nObserved: ${JSON.stringify(observedRows)}`);
        const fresh = observation(c.now, false, 'guardian:self-probe');
        let health = 'ready', probeCalls = 0, recordFailed = false;
        const writes: string[] = [];
        const report = hostHealthTick({
          now: new Date(base + c.now * 1000),
          policy: c.self ? { ...policy, selfProbeWhenSilentMin: 1 / 60 } : policy,
          rows: () => [{ host: 'worker', health, reason: null, hq: false }],
          events: () => readResourceLedger(ledger),
          probe: () => { probeCalls++; return [fresh]; },
          record: rows => { if (!recordHostObservations(rows as WorldHostObservationEvent[], ledger)) recordFailed = true; },
          write: (host, to) => { writes.push(`${host}:${to}`); health = to; return health; },
        });
        const expectedProbes = c.self ? ['worker'] : [];
        if (probeCalls !== expectedProbes.length || JSON.stringify(report.probed) !== JSON.stringify(expectedProbes))
          return simWorldFailure(`${c.name}: the tick probed the wrong servers; expected ${JSON.stringify(expectedProbes)} and ${expectedProbes.length} calls, observed ${JSON.stringify(report.probed)} and ${probeCalls} calls.`);
        const expectedWrites = c.expected === 'ready' ? [] : [`worker:${policy.downHealth}`];
        if (health !== c.expected || JSON.stringify(writes) !== JSON.stringify(expectedWrites))
          return simWorldFailure(`${c.name}: the tick chose the wrong server health; expected ${c.expected} and writes ${JSON.stringify(expectedWrites)}, observed ${health} and writes ${JSON.stringify(writes)}.`);
        const applied = report.applied.map(t => `${t.host}:${t.to}`);
        if (JSON.stringify(applied) !== JSON.stringify(expectedWrites) || report.failed.length !== 0 || recordFailed)
          return simWorldFailure(`${c.name}: the tick did not verify and record its decision; expected applied ${JSON.stringify(expectedWrites)}, 0 failed and successful recording, observed applied ${JSON.stringify(applied)}, ${report.failed.length} failed and recordFailed=${recordFailed}.`);
        const after = readResourceLedger(ledger) as readonly (ResourceLedgerEvent | WorldHostObservationEvent)[];
        const acted = after.filter(e => e.event === 'world-host-cognition' && e.host === 'worker' && e.result === 'acted').length;
        if (acted !== expectedWrites.length)
          return simWorldFailure(`${c.name}: the tick recorded the wrong number of changes; expected ${expectedWrites.length}, observed ${acted}.`);
        if (c.self) {
          const freshRows = after.filter(e => e.event === 'world-host-observation' && e.host === 'worker' && e.source === 'guardian:self-probe');
          if (freshRows.length !== 1)
            return simWorldFailure(`${c.name}: the tick did not record its own failure; expected 1 self-probe observation, observed ${freshRows.length}.`);
        }
        ctx.recorder.event('one.moment.tick', { case: c.name, before, probed: report.probed, health, writes, applied });
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`The guardian tick could not be measured; expected a completed test, observed ${String(error)}.`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
