// OFFICE-PC-JOBS-CAN-BE-STARTED-2 — Approved Office jobs reach production execution components
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import assert from 'node:assert/strict';
import { runOfficeJob, type OfficePorts } from '../../../desktop/office-job.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-PC-JOB-EXECUTION',
    title: "Approved Office jobs reach production execution components",
    async run(ctx) {
      let executions = 0;
      const ports: OfficePorts = {
        owner: 'fixture-owner',
        target: { handle: 'fixture-pc', stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} },
        layers: () => ['api'],
        guard: async () => 'unknown' as 'ready',
        execute: async () => { executions++; return { status: 'done' }; },
        receipt: () => {},
      };
      assert.deepEqual(await runOfficeJob([{ layer: 'api' }], ports), { status: 'needs-human' });
      assert.equal(executions, 0);
      ctx.recorder.event('office.unapproved', { executions });
      return simWorldFailure('production execution path not connected', 'production execution path not connected');
    },
  },
];
