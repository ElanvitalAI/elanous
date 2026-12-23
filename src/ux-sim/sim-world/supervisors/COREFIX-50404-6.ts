import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { recordFact, type Fact } from '../../../fed-state/ledger.js';
import { officeKpi, type OfficeJobReceipt } from '../../../fed-state/office-kpi.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-21T12:00:00.000Z');
const start = new Date('2026-12-21T11:00:00.000Z');
const valid: OfficeJobReceipt = {
  jobHandle: 'fixture-job-a', pcHandle: 'fixture-pc-a',
  startedAt: '2026-12-21T11:10:00.000Z', finishedAt: '2026-12-21T11:20:00.000Z',
  outcome: 'completed', humanSteps: 1, layer1Steps: 3, totalSteps: 4,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50404-6',
  title: 'officeKpi accepts only non-empty string handles and counts numeric, object, or blank handles in invalidExcluded',
  async run(ctx) {
    const factsPath = join(ctx.universeRoot, 'fed-state', 'facts.jsonl');
    const rows: Fact[] = [
      { ts: '2026-12-21T11:30:00.000Z', type: 'work', kind: 'office-job', officeJob: valid },
      { ts: '2026-12-21T11:31:00.000Z', type: 'work', kind: 'office-job', officeJob: { ...valid, jobHandle: 123 as unknown as string } },
      { ts: '2026-12-21T11:32:00.000Z', type: 'work', kind: 'office-job', officeJob: { ...valid, jobHandle: 'j2', pcHandle: { id: 'pc-x' } as unknown as string } },
      { ts: '2026-12-21T11:33:00.000Z', type: 'work', kind: 'office-job', officeJob: { ...valid, jobHandle: 'j3', pcHandle: { id: 'pc-x' } as unknown as string } },
      { ts: '2026-12-21T11:34:00.000Z', type: 'work', kind: 'office-job', officeJob: { ...valid, jobHandle: '   ' } },
    ];
    for (const row of rows) assert.equal(recordFact(row, factsPath), true);

    const direct = officeKpi(rows, start, now);
    assert.equal(direct.jobs, 1);
    assert.equal(direct.pcs, 1);
    assert.equal(direct.invalidExcluded, 4);

    const output: string[] = [];
    const deps = { now: () => now, factsPath, observeIdle: async () => null, print: (s: string) => output.push(s) };
    assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0);
    const jsonOffice = JSON.parse(output.at(-1)!).office;
    assert.equal(jsonOffice.jobs, 1);
    assert.equal(jsonOffice.pcs, 1);
    assert.equal(jsonOffice.invalidExcluded, 4);

    assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0);
    const lines = output.at(-1)!.split('\n').filter(l => l.startsWith('Office '));
    assert.equal(lines.length, 4);
    assert.ok(lines[0]!.includes('invalid excluded 4'), `expected invalid excluded 4 in ${lines[0]}`);
    ctx.recorder.event('corefix.50404-6.verified', { office: jsonOffice });
    return { ok: true };
  },
}];
