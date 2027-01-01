import assert from 'node:assert/strict';
import { runOfficeJob, type OfficePorts, type OfficeRow } from '../../../desktop/office-job.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-PC-JOB-DEVICE',
  title: 'Desktop Office job simulation uses two fake PCs',
  async run(ctx) {
    const executed: string[] = [];
    const rows: Record<string, OfficeRow[]> = { 'fake-pc-a': [], 'fake-pc-b': [] };
    let approved = false;
    const ports = (handle: string): OfficePorts => ({
      owner: 'simulation-owner',
      target: {
        handle,
        stopInputs: async () => true,
        cancelJobs: async () => true,
        onReconnect: () => () => {},
      },
      layers: () => ['api'],
      guard: async () => approved ? 'ready' : 'needs-human',
      execute: async () => { executed.push(handle); return { status: 'done' }; },
      receipt: row => { rows[handle]!.push(row); },
    });
    for (const pc of ['fake-pc-a', 'fake-pc-b']) {
      assert.deepEqual(await runOfficeJob([{ layer: 'api' }], ports(pc)), { status: 'needs-human' });
    }
    assert.deepEqual(executed, [], 'No PC is executed without approval');
    approved = true;
    for (const pc of ['fake-pc-a', 'fake-pc-b']) {
      assert.deepEqual(await runOfficeJob([{ layer: 'api' }], ports(pc)), { status: 'done' });
    }
    assert.deepEqual(executed, ['fake-pc-a', 'fake-pc-b']);
    for (const pc of ['fake-pc-a', 'fake-pc-b']) {
      assert.deepEqual(rows[pc], [
        { step: 0, layer: 'api', reason: 'input-boundary', status: 'needs-human' },
        { step: 0, layer: 'api', reason: 'planned-layer', status: 'selected' },
        { step: 0, layer: 'api', reason: 'planned-layer', status: 'done' },
      ]);
    }
    ctx.recorder.event('office.fake-pcs', { targets: executed.length, approved });
    return { ok: true };
  },
}];
