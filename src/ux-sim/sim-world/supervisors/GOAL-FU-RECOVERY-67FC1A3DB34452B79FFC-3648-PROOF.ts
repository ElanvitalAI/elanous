// Synthetic runner outcomes enter the shipped trigger launch path and are read from its registry.
import { join } from 'node:path';
import { launchWithState } from './goal-case-repair-67fc1a3d-3648-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-67FC1A3DB34452B79FFC-3648-PROOF',
  title: 'Trigger launch preserves the graph failure status and location',
  async run(ctx) {
    const cases = [
      { name: 'budget', state: { status: 'budget-exceeded', path: ['start', 'status'] }, status: 'failed', error: 'budget-exceeded: ended at status' },
      { name: 'paused', state: { status: 'paused', reason: 'approval required', path: ['start', 'review'] }, status: 'failed', error: 'paused: approval required; ended at review' },
      { name: 'pinned', state: { status: 'pinned', path: ['start', 'status'] }, status: 'failed', error: 'pinned: ended at status' },
    ];
    for (const item of cases) {
      const row = await launchWithState(join(ctx.universeRoot, item.name), item.state);
      ctx.recorder.event('trigger-launch.synthetic-result', { name: item.name, status: row?.status ?? null, error: row?.error ?? null });
      if (row?.status !== item.status || row.error !== item.error)
        return simWorldFailure(`${item.name}: ${row?.status} / ${row?.error}`, `${item.status} / ${item.error}`);
    }
    return { ok: true };
  },
}];
