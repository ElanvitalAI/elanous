import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fedKpi, formatFedKpi, withSimulationKpi } from '../../../fed-state/kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-KPI-OPS',
  title: 'Simulation KPIs distinguish missing receipts from measured results',
  async run(ctx) {
    const now = new Date('2026-12-17T12:00:00Z');
    const path = join(ctx.universeRoot, 'fed-state', 'facts.jsonl');
    const output = () => formatFedKpi(withSimulationKpi(fedKpi({ path, now }), ctx.universeRoot, join(ctx.universeRoot, 'seat-state'))).split('\n');
    const empty = output();
    ctx.recorder.event('kpi.empty', { lines: empty });
    for (const line of [
      'Policy changes passing the simulation gate (7d): 미측정',
      'Incidents caught in advance by simulation (7d): 미측정',
      'Expectation-table pass rate: 미측정',
    ]) if (!empty.includes(line)) return { ok: false, diff: `Missing ${line}` };

    for (const [pr, exit] of [[101, 0], [102, 0], [103, 1], [104, 1]] as const) {
      const dir = join(ctx.universeRoot, 'seat-state', 'RES', 'evidence', exit ? 'PREGATE-RED' : 'PREGATE-GREEN', `${pr}-abcdef123456-test`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'receipt.json');
      writeFileSync(file, JSON.stringify({ pr, steps: [{ name: 'elan-policy-scenes', exit }] }));
      utimesSync(file, now, now);
    }
    const dir = join(ctx.universeRoot, 'elan-sim');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'hq-regression.json'), JSON.stringify([
      { schema: 'elan-sim-receipt@1', verdict: 'pass', expect: [{ pass: true }, { pass: true }] },
      { schema: 'elan-sim-receipt@1', verdict: 'fail', expect: [{ pass: false }, { pass: true }] },
      { schema: 'elan-sim-receipt@1', verdict: 'unsupported', expect: [{ pass: false }] },
    ]));
    const measured = output();
    ctx.recorder.event('kpi.measured', { lines: measured });
    for (const line of [
      'Policy changes passing the simulation gate (7d): 50%',
      'Incidents caught in advance by simulation (7d): 2',
      'Expectation-table pass rate: 75%',
    ]) if (!measured.includes(line)) return { ok: false, diff: `Missing ${line}` };
    return { ok: true };
  },
}];
