// SC-990: exercise the guardian tick with an isolated, read-only observation ledger.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostHealthTick, hostObservation, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-MOMENT-FROM-THE-TICK',
  title: 'C1 E1 U1 — one moment across the ledger and the guardian tick',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'one-moment-tick-'));
    try {
      const p = loadHostObservationPolicy();
      const base = Date.parse('2026-12-22T23:06:00.000Z');
      const n = p.downAfterConsecutiveFail, gap = p.probeTimeoutSec;
      const cases = [
        { name: 'C1 recorded', failures: [1.965, 2.139, 2.486, 2.134, 1.860], oks: [-110], expected: 'ready' },
        { name: 'E1 dead', failures: Array.from({ length: n }, (_, i) => i * 60), oks: [-110], expected: p.downHealth },
        { name: 'E1 deadInBursts', failures: Array.from({ length: n }, (_, i) => [i * 60, i * 60 + 0.3]).flat(), oks: [-110], expected: p.downHealth },
        { name: 'E1 oneShort', failures: Array.from({ length: n - 1 }, (_, i) => [i * 60, i * 60 + 0.3]).flat(), oks: [-110], expected: 'ready' },
        { name: 'E1 answered', failures: Array.from({ length: n }, (_, i) => i * 60), oks: [90], expected: 'ready' },
        { name: 'E1 atTheLimit', failures: Array.from({ length: n }, (_, i) => i * gap), oks: [-110], expected: p.downHealth },
      ];
      for (const c of cases) {
        const row = (sec: number, ok: boolean, host = 'worker') => hostObservation({ host, signal: 'probe', ok,
          source: 'guardian:lease-probe', at: new Date(base + sec * 1000).toISOString(), ...(ok ? {} : { rc: 255 }) });
        const ledger = join(dir, 'events.jsonl');
        const before = [...c.oks.map(s => row(s, true)), ...c.failures.slice(0, -1).map(s => row(s, false)),
          ...['other-a', 'other-b', 'other-c'].map(h => row(Math.max(...c.failures), true, h))];
        writeFileSync(ledger, before.map(r => JSON.stringify(r)).join('\n') + '\n');
        const fresh = row(c.failures.at(-1)!, false);
        let health = 'ready'; let probeCalls = 0; const writes: string[] = [];
        const report = hostHealthTick({
          now: new Date(base + (Math.max(...c.failures) + 5) * 1000), policy: p,
          rows: () => [{ host: 'worker', health, reason: null, hq: false }],
          events: () => readResourceLedger(ledger) as readonly { event: string }[],
          probe: () => { probeCalls++; return [fresh]; },
          record: () => {},
          write: (host, to) => { writes.push(`${host}:${to}`); health = to; return health; },
        });
        ctx.recorder.event('one.moment.tick', { case: c.name, before, fresh, probed: report.probed, probeCalls, health, writes });
        if (probeCalls !== 1 || !report.probed.includes('worker'))
          return simWorldFailure(`${c.name}: the guardian did not probe the server; expected 1 worker probe, observed ${probeCalls} (probed: ${JSON.stringify(report.probed)}).`);
        if (health !== c.expected || writes.length !== (c.expected === 'ready' ? 0 : 1))
          return simWorldFailure(`${c.name}: the server health is wrong; expected ${c.expected} with ${c.expected === 'ready' ? 0 : 1} writes, observed ${health} with ${writes.length} writes.`);
        if (report.failed.length || report.applied.length !== writes.length)
          return simWorldFailure(`${c.name}: the tick did not verify the write; expected ${writes.length} applied and 0 failed, observed ${report.applied.length} applied and ${report.failed.length} failed.`);
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`The guardian tick could not be measured; expected a completed test, observed ${String(error)}.`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
