// Trigger launch persists the actual graph state, including a reason when one exists.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { runGraph } from '../../../graph-runner/runner.js';
import { claimLaunch, listLaunches, runLaunchChild } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function launchWithState(root: string, state: { status: string; reason?: string; path: string[] }) {
  mkdirSync(root, { recursive: true });
  const graphPath = join(root, 'graph.yaml');
  const graphId = `sim-${state.status}`;
  writeFileSync(graphPath, `graph_id: ${graphId}\nnodes: []\n`);
  const db = openTriggerRegistry(join(root, 'state'));
  try {
    claimLaunch(db, { runId: 'run-status', graphId, window: '2026-12-21T08:00:00.000Z', attempt: 1,
      launchKey: 'sim-status@window#1', graphPath, startedAt: '2026-12-21T08:00:01.000Z', timeoutSec: 60, inputJson: '{}' });
    const runner = (async () => state as Awaited<ReturnType<typeof runGraph>>) as typeof runGraph;
    await runLaunchChild(db, 'run-status', join(root, 'state'), undefined, undefined, undefined, runner);
    return listLaunches(db)[0];
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-67FC1A3D-3648-1-PROOF',
  title: 'Trigger errors retain graph status reason and location',
  async run(ctx) {
    const budget = await launchWithState(join(ctx.universeRoot, 'budget'), { status: 'budget-exceeded', path: ['start', 'status'] });
    if (budget?.status !== 'failed' || budget.error !== 'budget-exceeded: ended at status')
      return simWorldFailure(`budget launch error: ${budget?.error}`, 'expected budget-exceeded: ended at status');
    const reason = await launchWithState(join(ctx.universeRoot, 'reason'), { status: 'paused', reason: 'approval required', path: ['start', 'review'] });
    if (reason?.status !== 'failed' || reason.error !== 'paused: approval required; ended at review')
      return simWorldFailure(`reason launch error: ${reason?.error}`, 'expected paused: approval required; ended at review');
    return { ok: true };
  },
}];
