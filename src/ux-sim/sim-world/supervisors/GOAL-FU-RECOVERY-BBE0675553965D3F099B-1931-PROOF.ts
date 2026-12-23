// FU-RECOVERY-BBE0675553965D3F099B-1931 — homeostasis-drill failed every run as
// «no-reason: node drill routed to failed (outcome fail) without a reason».
// This scene drives the real runNode(['drill']) entry point with only CLI spawn mocked in an isolated directory,
// and feeds its returned record into failedRunReason to prove both last-line and silent-exit reasons.
import type { SpawnSyncReturns } from 'node:child_process';
import { failedRunReason } from '../../../graph-runner/failure-reason.js';
import { runNode } from '../../../kit/homeostasis/nodes.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'FAIL E4 guardian tick frozen';
const DRILL = 'drill';

const fakeSpawn = (status: number | null, stdout: string, stderr = ''): (() => SpawnSyncReturns<string>) => () =>
  ({ pid: 1, output: [null, stdout, stderr], stdout, stderr, status, signal: null });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-BBE0675553965D3F099B-1931-PROOF',
  title: 'A failed homeostasis drill names its last line',
  async run(ctx) {
    const namedOutput = await runNode([DRILL], {
      stateRoot: ctx.universeRoot,
      spawnDrill: fakeSpawn(1, `PASS S1\n${SCENE}\n`),
    });
    const namedReason = failedRunReason([{ nodeId: DRILL, ok: true, output: namedOutput }], 'failed');
    if (!namedReason.includes(SCENE) || namedReason.includes('no-reason')) {
      return { ok: false, diff: `named reason was «${namedReason}», expected «${SCENE}» without no-reason` };
    }

    const silentOutput = await runNode([DRILL], {
      stateRoot: ctx.universeRoot,
      spawnDrill: fakeSpawn(2, ''),
    });
    const silentReason = failedRunReason([{ nodeId: DRILL, ok: true, output: silentOutput }], 'failed');
    if (!silentReason.includes('homeostasis drill exited 2') || silentReason.includes('no-reason')) {
      return { ok: false, diff: `silent reason was «${silentReason}», expected exit status without no-reason` };
    }

    const blankOutput = await runNode([DRILL], {
      stateRoot: ctx.universeRoot,
      spawnDrill: fakeSpawn(null, '  '),
    });
    const blankReason = failedRunReason([{ nodeId: DRILL, ok: true, output: blankOutput }], 'failed');
    if (!blankReason.includes('homeostasis drill exited null') || blankReason.includes('no-reason')) {
      return { ok: false, diff: `blank reason was «${blankReason}», expected exit null without no-reason` };
    }

    return { ok: true };
  },
}];
