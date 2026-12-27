import { isDeepStrictEqual } from 'node:util';
import { runOfficeJob, type OfficePorts, type OfficeRow, type OfficeStep } from '../../../desktop/office-job.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const prefix = 'GOAL-OFFICE-LAYER1-FIRST-POLICY-ROW';
type Case = {
  id: string; plan: OfficeStep[]; status: string; calls: string[]; rows: OfficeRow[];
  execute?: OfficePorts['execute']; guard?: OfficePorts['guard'];
};
const cases: Case[] = [
  { id: `${prefix}-PROOF`, plan: [{ layer: 'api' }, { layer: 'pixel', reason: 'explicit-screen-required' }],
    status: 'done', calls: ['0:api', '1:pixel'], rows: [
      { step: 0, layer: 'api', reason: 'planned-layer', status: 'selected' },
      { step: 0, layer: 'api', reason: 'planned-layer', status: 'done' },
      { step: 1, layer: 'pixel', reason: 'explicit-screen-required', status: 'selected' },
      { step: 1, layer: 'pixel', reason: 'explicit-screen-required', status: 'done' },
    ] },
  { id: `${prefix}-MISSING-REASON`, plan: [{ layer: 'api' }, { layer: 'pixel' }],
    status: 'lint-red', calls: [], rows: [
      { step: 1, layer: 'pixel', reason: 'screen-reason-required', status: 'lint-red' },
    ] },
  { id: `${prefix}-UNIT-FAILURE`, plan: [{ layer: 'api' }], status: 'done', calls: ['0:api', '0:dom'],
    execute: async (_, layer) => layer === 'api' ? { status: 'failed', noEffects: true } : { status: 'done' }, rows: [
      { step: 0, layer: 'api', reason: 'planned-layer', status: 'selected' },
      { step: 0, layer: 'api', reason: 'planned-layer', status: 'failed' },
      { step: 0, layer: 'dom', reason: 'previous-layer-failed-without-effects', status: 'selected' },
      { step: 0, layer: 'dom', reason: 'previous-layer-failed-without-effects', status: 'done' },
    ] },
  { id: `${prefix}-SECURE-DESKTOP`, plan: [{ layer: 'api' }], status: 'needs-human', calls: [],
    guard: async () => 'needs-human', rows: [
      { step: 0, layer: 'api', reason: 'input-boundary', status: 'needs-human' },
    ] },
];
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(c => ({
  id: c.id, title: `Office job layer policy: ${c.id}`,
  async run(ctx) {
    const rows: OfficeRow[] = [], calls: string[] = [];
    const result = await runOfficeJob(c.plan, {
      owner: 'fixture', target: { handle: 'fixture', stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} },
      layers: () => ['api', 'dom', 'ax', 'pixel'], guard: c.guard ?? (async () => 'ready'),
      async execute(step, layer) {
        calls.push(`${step}:${layer}`);
        return c.execute ? c.execute(step, layer) : { status: 'done' };
      },
      receipt(row) { rows.push(row); ctx.recorder.event('office.layer', { ...row }); },
    });
    return result.status === c.status && isDeepStrictEqual(rows, c.rows) && isDeepStrictEqual(calls, c.calls)
      ? { ok: true } : simWorldFailure(JSON.stringify({ result, rows, calls }), 'Office layer contract violated');
  },
}));
