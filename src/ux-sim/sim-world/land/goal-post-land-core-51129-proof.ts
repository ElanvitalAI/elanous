// The landed repair's real entry point, exercised with a synthetic CLI in this scene's universe.
import type { SpawnSyncReturns } from 'node:child_process';
import { failedRunReason } from '../../../graph-runner/failure-reason.js';
import { runNode } from '../../../kit/homeostasis/nodes.js';
import type { SimWorldScenario } from '../types.js';

const DRILL = 'drill';
const spawn = (status: number | null, stdout: string, stderr = ''): (() => SpawnSyncReturns<string>) => () =>
  ({ pid: 1, output: [null, stdout, stderr], stdout, stderr, status, signal: null });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51129-PROOF',
  title: 'Drill failure reasons through the real entrance',
  async run(ctx) {
    const named = await runNode(['drill'], { stateRoot: ctx.universeRoot, spawnDrill: spawn(1, 'PASS S1\nFAIL E4 guardian tick frozen\n') });
    const namedReason = failedRunReason([{ nodeId: DRILL, ok: true, output: named }], 'failed');
    if (namedReason !== 'drill: FAIL E4 guardian tick frozen') return { ok: false, diff: `named failure: ${namedReason}` };

    const silent = await runNode(['drill'], { stateRoot: ctx.universeRoot, spawnDrill: spawn(2, '') });
    const silentReason = failedRunReason([{ nodeId: DRILL, ok: true, output: silent }], 'failed');
    if (silentReason !== 'drill: homeostasis drill exited 2') return { ok: false, diff: `silent failure: ${silentReason}` };

    const noWhy = failedRunReason([{ nodeId: DRILL, ok: true, output: { outcome: 'fail', lines: ['PASS S1', 'FAIL E4 guardian tick frozen'] } }], 'failed');
    if (noWhy !== 'no-reason: node drill routed to failed (outcome fail) without a reason') return { ok: false, diff: `missing why: ${noWhy}` };

    const ok = await runNode(['drill'], { stateRoot: ctx.universeRoot, spawnDrill: spawn(0, 'PASS S1\nOK homeostasis\n') });
    if (JSON.stringify(ok) !== '{"outcome":"ok","lines":["PASS S1","OK homeostasis"]}') return { ok: false, diff: `successful drill: ${JSON.stringify(ok)}` };
    const stderr = await runNode(['drill'], { stateRoot: ctx.universeRoot, spawnDrill: spawn(3, '', 'refused\n') });
    const stderrReason = failedRunReason([{ nodeId: DRILL, ok: true, output: stderr }], 'failed');
    if (stderrReason !== 'drill: refused') return { ok: false, diff: `stderr failure: ${stderrReason}` };
    return { ok: true };
  },
}];
