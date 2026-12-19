// Exercise the actual child-harness process and its collected failure receipt; no live service is called.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-FAILURE-RECEIPT',
  title: 'failed child graph yields a truthful failure receipt',
  async run(ctx) {
    ctx.recorder.step('spawn-failed-child-and-collect');
    const repo = join(ctx.universeRoot, 'failure-repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'fixture');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['sh', '-c', `echo '{"stage":"error","ok":false,"runId":"receipt-run","detail":"fixture gate failed"}'; exit 1`, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'sim' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const driver = createChildHarnessFleetDriver(realChildHarnessHost, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: {}, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: {}, graphNodeKinds: {}, salvagePushPolicy: null, afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null,
    });
    const child = await driver.spawn({ goal: 'simulate a failed gate', owner: 'sim', params: { repo } }, policy, () => {});
    await driver.cleanup!(child.ref, policy);
    const receipt = (await driver.collect(child.ref, policy, 'failed')).result;
    ctx.recorder.event('child-harness.failure-receipt', { receipt });
    const ok = receipt?.ok === false && receipt.summary.includes('incomplete blocked') && receipt.summary.includes('fixture gate failed') && receipt.summary.includes('receipt-run') && !receipt.outputPr;
    return ok ? { ok: true } : { ok: false, diff: `unexpected failure receipt: ${JSON.stringify(receipt)}`, reason: 'failure receipt lost the failure or claimed success' };
  },
}];
