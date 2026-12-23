// #51968: an externally recovered null-rc revival must not poison a later successful act.
// The shipped tick and its persisted history are real; only external doors and probes are simulated.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick, ticksPath } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-CEO-TICK-TIMEOUT-1218-REPAIR',
  title: 'A recovered skipped revival does not fail the next successful revival',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-18T06:00:00Z');
    const m = loadMandate();
    const addresses = ['RUN-DOCTOR', 'TRAIN-MANAGER'] as const;
    const mandate = { ...m, revival: { ...m.revival, roll_call: addresses }, inputs: { ...m.inputs, elan_reports: { ...m.inputs.elan_reports!, elans: Object.fromEntries(addresses.map(a => [a, m.inputs.elan_reports!.elans![a]!])) } } };
    const report = (address: typeof addresses[number], at: number) => {
      const p = join(root, 'loop-agents', mandate.inputs.elan_reports.elans[address]!);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, JSON.stringify({ at: new Date(at).toISOString() }));
      utimesSync(p, at / 1000, at / 1000);
    };
    for (const f of m.inputs.guardian_diagnosis!.files ?? []) {
      const p = join(root, f); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, '{}');
      utimesSync(p, now / 1000, now / 1000);
    }
    const acts: string[] = [];
    const tick = (nowMs: number) => runCeoTick({ root, nowMs, version: 'sim', mandate, mapAudit: {},
      ports: { loadPerCpu: () => 0, fedKpi: () => ({ landedPerHour: 50, aux: { greens: 50 } }) },
      revivalProbe: () => ({ timeoutSec: 600, cadenceMin: 5, alive: null }), door: () => ({ rc: 0, out: '' }),
      detach: (_argv, context) => { acts.push(context.address); return { rc: context.address === addresses[0] ? null : 0, out: '' }; } });
    report(addresses[0], now - 60 * MIN); report(addresses[1], now);
    const first = await tick(now);
    report(addresses[0], now + MIN); report(addresses[1], now - 60 * MIN);
    const second = await tick(now + 2 * MIN);
    const rows = readFileSync(ticksPath(root, mandate), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const firstRevival = first.reviveRows?.find(r => r.address === addresses[0]);
    const recovered = second.reviveRows?.find(r => r.address === addresses[0]);
    const next = second.reviveRows?.find(r => r.address === addresses[1]);
    const observed = { firstRc: first.rc, firstVerify: firstRevival?.verify, firstActRc: firstRevival?.rc,
      recoveredVerify: recovered?.verify, recoveredRc: recovered?.rc, nextVerify: next?.verify, nextRc: next?.rc,
      tickRc: second.rc, acts, rows: rows.length, persistedFirstRc: rows[0]?.rc, persistedSecondRc: rows[1]?.rc };
    recorder.event('revival-two-ticks', observed);
    const expected = { firstRc: null, firstVerify: 'open', firstActRc: null, recoveredVerify: 'revived', recoveredRc: null,
      nextVerify: 'open', nextRc: 0, tickRc: 0, acts: [...addresses], rows: 2, persistedFirstRc: null, persistedSecondRc: 0 };
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } :
      { ok: false, reason: 'revival tick result incorrect', diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
  },
}];
