import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordFact, type Fact } from '../../../fed-state/ledger.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { OfficeJobReceipt } from '../../../fed-state/office-kpi.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-21T12:00:00.000Z');
const baseReceipt: OfficeJobReceipt = {
  jobHandle: 'fixture-job-a',
  pcHandle: 'fixture-pc-a',
  startedAt: '2026-12-21T11:10:00.000Z',
  finishedAt: '2026-12-21T11:20:00.000Z',
  outcome: 'completed',
  humanSteps: 1,
  layer1Steps: 3,
  totalSteps: 4,
};

const makeFact = (patch: Partial<OfficeJobReceipt> = {}, ts = '2026-12-21T11:30:00.000Z'): Fact => ({
  ts,
  type: 'work',
  kind: 'office-job',
  officeJob: { ...baseReceipt, ...patch },
});

interface OfficeCase {
  label: string;
  rows: Fact[];
  expected: {
    jobs: number;
    completed: number;
    pcs: number;
    completionPct: number;
    humanStepsPerJob: number;
    layer1Pct: number;
    minutesPerPc: number;
    clockSkewExcluded: number;
    invalidExcluded: number;
  };
}

const cases: OfficeCase[] = [
  {
    label: 'C1: four office KPI rows',
    rows: [
      makeFact(),
      makeFact(),
      makeFact({
        jobHandle: 'fixture-job-b',
        pcHandle: 'fixture-pc-b',
        outcome: 'needs-human',
        humanSteps: 3,
        layer1Steps: 1,
        totalSteps: 4,
      }),
    ],
    expected: {
      jobs: 2,
      completed: 1,
      pcs: 2,
      completionPct: 50,
      humanStepsPerJob: 2,
      layer1Pct: 50,
      minutesPerPc: 10,
      clockSkewExcluded: 0,
      invalidExcluded: 0,
    },
  },
  {
    label: 'E1: no office jobs in window',
    rows: [
      makeFact({}, '2026-12-21T10:30:00.000Z'),
      makeFact({}, now.toISOString()),
      { ts: '2026-12-21T11:30:00.000Z', type: 'work', kind: 'other' } as Fact,
    ],
    expected: {
      jobs: 0,
      completed: 0,
      pcs: 0,
      completionPct: 0,
      humanStepsPerJob: 0,
      layer1Pct: 0,
      minutesPerPc: 0,
      clockSkewExcluded: 0,
      invalidExcluded: 0,
    },
  },
  {
    label: 'E2: clock skew rows excluded with count',
    rows: [
      makeFact(),
      makeFact({ jobHandle: 'fixture-reversed', finishedAt: '2026-12-21T11:00:00.000Z' }),
      makeFact({ jobHandle: 'fixture-future', finishedAt: '2026-12-21T12:01:00.000Z' }),
    ],
    expected: {
      jobs: 1,
      completed: 1,
      pcs: 1,
      completionPct: 100,
      humanStepsPerJob: 1,
      layer1Pct: 75,
      minutesPerPc: 10,
      clockSkewExcluded: 2,
      invalidExcluded: 0,
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-KPI-FED',
    title: 'eln fed kpi shows 4 office KPI rows, empty-window note, and clock-skew exclusion count',
    async run(ctx) {
      const results: Array<{ label: string; lines: string[] }> = [];
      for (const [idx, c] of cases.entries()) {
        const factsPath = join(ctx.universeRoot, `case-${idx}`, 'fed-state', 'facts.jsonl');
        for (const row of c.rows) assert.equal(recordFact(row, factsPath), true);
        const before = readFileSync(factsPath, 'utf8');
        const output: string[] = [];
        const deps = {
          now: () => now,
          factsPath,
          observeIdle: async () => null,
          print: (s: string) => output.push(s),
        };
        assert.equal(await runFedKpiCli({ window: '1h', json: true }, deps), 0, c.label);
        assert.deepEqual(JSON.parse(output.at(-1)!).office, c.expected, c.label);
        assert.equal(await runFedKpiCli({ window: '1h' }, deps), 0, c.label);
        const lines = output.at(-1)!.split('\n').filter(s => s.startsWith('Office '));
        assert.equal(lines.length, 4, `${c.label}: expected 4 Office rows`);
        assert.match(lines[0]!, /window 2026-12-21T11:00:00\.000Z → 2026-12-21T12:00:00\.000Z/, c.label);
        assert.ok(lines[0]!.includes(`clock-skew excluded ${c.expected.clockSkewExcluded}`), c.label);
        assert.ok(lines[0]!.includes(`completion: ${c.expected.completionPct}%`), c.label);
        assert.equal(lines[1], `Office human steps per job: ${c.expected.humanStepsPerJob}`, c.label);
        assert.equal(lines[2], `Office layer 1 share: ${c.expected.layer1Pct}%`, c.label);
        assert.equal(lines[3], `Office minutes per PC: ${c.expected.minutesPerPc} (${c.expected.pcs} PCs)`, c.label);
        if (c.expected.jobs === 0) assert.match(lines[0]!, /no office jobs in window/, c.label);
        assert.ok(!lines.join('\n').includes('fixture-'), c.label);
        assert.equal(readFileSync(factsPath, 'utf8'), before, 'KPI must not mutate job facts');
        results.push({ label: c.label, lines });
      }
      ctx.recorder.event('desktop.office-kpi-fed', { cases: results });
      return { ok: true };
    },
  },
];
