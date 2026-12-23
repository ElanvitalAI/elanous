import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordFact, type Fact } from '../../../fed-state/ledger.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { OfficeJobReceipt } from '../../../fed-state/office-kpi.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-21T12:00:00.000Z');
const receipt: OfficeJobReceipt = {
  jobHandle: 'fixture-job-a', pcHandle: 'fixture-pc-a',
  startedAt: '2026-12-21T11:10:00.000Z', finishedAt: '2026-12-21T11:20:00.000Z',
  outcome: 'completed', humanSteps: 1, layer1Steps: 3, totalSteps: 4,
};
const fact = (patch: Partial<OfficeJobReceipt> = {}, ts = '2026-12-21T11:30:00.000Z'): Fact => ({
  ts, type: 'work', kind: 'office-job', officeJob: { ...receipt, ...patch },
});
const cases = [
  { id: 'GOAL-OFFICE-KPI-FED-PROOF', title: 'Office receipts reach all four CLI KPI rows',
    rows: [fact(), fact(), fact({ jobHandle: 'fixture-job-b', pcHandle: 'fixture-pc-b',
      outcome: 'needs-human', humanSteps: 3, layer1Steps: 1, totalSteps: 4 })],
    expected: { jobs: 2, completed: 1, pcs: 2, completionPct: 50, humanStepsPerJob: 2,
      layer1Pct: 50, minutesPerPc: 10, clockSkewExcluded: 0, invalidExcluded: 0 } },
  { id: 'OFFICE-KPI-FED-EMPTY-WINDOW', title: 'L2: unrelated and out-of-window receipts leave zero with a window note',
    rows: [fact({}, '2026-12-21T10:30:00.000Z'), fact({}, now.toISOString()),
      { ts: '2026-12-21T11:30:00.000Z', type: 'work', kind: 'other' } as Fact],
    expected: { jobs: 0, completed: 0, pcs: 0, completionPct: 0, humanStepsPerJob: 0,
      layer1Pct: 0, minutesPerPc: 0, clockSkewExcluded: 0, invalidExcluded: 0 } },
  { id: 'OFFICE-KPI-FED-CLOCK-SKEW', title: 'L2: reversed and future remote clocks are excluded and counted',
    rows: [fact(), fact({ jobHandle: 'fixture-reversed', finishedAt: '2026-12-21T11:00:00.000Z' }),
      fact({ jobHandle: 'fixture-future', finishedAt: '2026-12-21T12:01:00.000Z' })],
    expected: { jobs: 1, completed: 1, pcs: 1, completionPct: 100, humanStepsPerJob: 1,
      layer1Pct: 75, minutesPerPc: 10, clockSkewExcluded: 2, invalidExcluded: 0 } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id, title: scene.title,
  async run(ctx) {
    const factsPath = join(ctx.universeRoot, 'fed-state', 'facts.jsonl');
    for (const row of scene.rows) assert.equal(recordFact(row, factsPath), true);
    const before = readFileSync(factsPath, 'utf8');
    const output: string[] = [];
    const deps = { now: () => now, factsPath, observeIdle: async () => null, print: (s: string) => output.push(s) };
    assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0);
    assert.deepEqual(JSON.parse(output.at(-1)!).office, scene.expected);
    assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0);
    const lines = output.at(-1)!.split('\n').filter(s => s.startsWith('Office '));
    assert.equal(lines.length, 4);
    assert.match(lines[0]!, /window 2026-12-21T11:00:00.000Z → 2026-12-21T12:00:00.000Z/);
    assert.ok(lines[0]!.includes(`clock-skew excluded ${scene.expected.clockSkewExcluded}`));
    assert.ok(lines[0]!.includes(`completion: ${scene.expected.completionPct}%`));
    assert.equal(lines[1], `Office human steps per job: ${scene.expected.humanStepsPerJob}`);
    assert.equal(lines[2], `Office layer 1 share: ${scene.expected.layer1Pct}%`);
    assert.equal(lines[3], `Office minutes per PC: ${scene.expected.minutesPerPc} (${scene.expected.pcs} PCs)`);
    if (!scene.expected.jobs) assert.match(lines[0]!, /no office jobs in window/);
    assert.ok(!lines.join('\n').includes('fixture-'));
    assert.equal(readFileSync(factsPath, 'utf8'), before, 'KPI must not mutate job facts');
    ctx.recorder.event('desktop.office-kpi', { office: scene.expected, lines });
    return { ok: true };
  },
}));
