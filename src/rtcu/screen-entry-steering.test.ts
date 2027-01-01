import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

test('targeted stop is authorized and leaves the other hand running', async () => {
  for (const target of ['windows', 'mac'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'screen-steer-'));
    let start!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { start = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const steps: string[] = [];
    const service = createScreenEntryService({ stateRoot: () => root, platform: () => 'darwin',
      twoComputerRun: async (_parts, _ctx, plan) => {
        steps.push('windows first', 'mac first'); start(); await gate;
        if (!plan.computerSignals.windows.aborted) steps.push('windows second');
        if (!plan.computerSignals.mac.aborted) steps.push('mac second');
        return { ok: true, windows: plan.computerSignals.windows.aborted ? 'stopped' : 'done', mac: plan.computerSignals.mac.aborted ? 'stopped' : 'done' };
      },
    });
    const ctx = { sessionId: 'owner', isLocalDesktop: true, isOperator: true };
    const request = { app: 'Notes', say: 'Independently: Windows make a table; Mac write a note' };
    try {
      const approval = await service.prepare(ctx, request);
      if (!approval.ok) throw Error(approval.message);
      const running = service.run(ctx, { ...request, approvalId: approval.approvalId, planHash: approval.planHash });
      await ready;
      expect(await service.steer({ ...ctx, isOperator: false }, { run: approval.run, say: `stop ${target}` })).toMatchObject({ ok: false, reason: 'unauthorized' });
      expect(await service.steer({ ...ctx, sessionId: 'other' }, { run: approval.run, say: `stop ${target}` })).toMatchObject({ ok: false, reason: 'run_not_found' });
      expect(await service.steer(ctx, { run: approval.run, say: `stop ${target}` })).toMatchObject({ ok: true, target });
      expect(await service.steer(ctx, { run: approval.run, say: `stop ${target}` })).toMatchObject({ ok: true, target });
      release();
      expect(await running).toEqual({ ok: true, windows: target === 'windows' ? 'stopped' : 'done', mac: target === 'mac' ? 'stopped' : 'done' });
      expect(steps).toEqual(target === 'windows' ? ['windows first', 'mac first', 'mac second'] : ['windows first', 'mac first', 'windows second']);
    } finally { release(); rmSync(root, { recursive: true, force: true }); }
  }
});
