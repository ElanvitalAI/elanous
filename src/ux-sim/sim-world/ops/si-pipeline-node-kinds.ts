import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { driveSiPipeline } from '../../../self-implement/stages/si-engine.js';
import type { SimWorldScenario } from '../types.js';

export async function runGateFailure(universeRoot: string, failAt: 'rework' | 'regate', detail?: string) {
  let failures = 0;
  const failure = { ok: false, stage: 'gate-failed', node: failAt, outcome: 'abandoned', detail } as const;
  const unexpected = async () => { throw new Error('Landing must stop before PR creation'); };
  const result = await driveSiPipeline({
    runId: failAt,
    graphStateRoot: universeRoot,
    hasMainSync: () => true,
    implementStep: async () => 'gate',
    gateStep: async () => {
      if (failAt === 'regate') return 'land';
      failures++;
      return 'rework';
    },
    reviewStep: unexpected,
    reworkStep: async () => failures < 2 ? 'implement' : 'gate-failed',
    getIterationResult: () => failures === 2 ? failure : undefined,
    enterLandPhase: () => ({
      mainSyncStep: async () => 'regate',
      regateStep: async () => { failures++; return 'gate-failed'; },
      openPrStep: unexpected,
      mergeStep: unexpected,
      getLandResult: () => failures === 1 ? failure : undefined,
    }),
  });
  const ledger = JSON.parse(await readFile(
    join(universeRoot, 'graph-runs', 'si-pipeline', `${result.graphRunId}.json`), 'utf8',
  )) as {
    status: string;
    path: string[];
    unitCalls?: Array<{ node: string }>;
    nodes: Array<{ nodeId: string; output: string }>;
  };
  const outputs = (nodeId: string) => ledger.nodes
    .filter(node => node.nodeId === nodeId && node.output)
    .map(node => JSON.parse(node.output));
  const output = (nodeId: string) => outputs(nodeId).at(-1);
  return {
    failures,
    stage: result.stage,
    detail: result.detail,
    status: ledger.status,
    path: ledger.path,
    classification: output(ledger.unitCalls?.[0]?.node ?? 'autopsy')?.result,
    verified: output('verify')?.evidence?.valid,
    choices: outputs('decide-recovery').map(decision => decision.choice),
    handoff: output('ask-for-help')?.result,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SI-PIPELINE-NODE-KINDS',
  title: 'Choose recovery from a self-implement gate failure',
  async run(ctx) {
    const abort = await runGateFailure(ctx.universeRoot, 'rework', 'Tests failed');
    const ask = await runGateFailure(ctx.universeRoot, 'regate');
    const observed = { abort, ask };
    ctx.recorder.event('si-pipeline.gate-autopsy', observed);
    const expected = {
      abort: {
        failures: 2, stage: 'gate-failed', detail: 'Tests failed', status: 'done',
        path: ['implement', 'gate', 'decide-recovery', 'rework', 'implement', 'gate', 'decide-recovery', 'rework', 'gate-stop', 'autopsy', 'verify', 'decide-recovery', 'gate-failed'],
        classification: { route: 're-author', kind: 'unconverged', action: 'rework' },
        verified: true, choices: ['rework', 'rework', 'abort'],
      },
      ask: {
        failures: 1, stage: 'gate-failed', detail: 'Human input required. Autopsy did not identify a recovery action.', status: 'done',
        path: ['implement', 'gate', 'main-sync', 'regate', 'gate-stop', 'autopsy', 'verify', 'decide-recovery', 'ask-for-help', 'gate-failed'],
        classification: { route: 'needs-human', reason: 'no-failure-evidence' },
        verified: true, choices: ['ask'],
        handoff: { ask: 'Review the gate failure and provide a recovery action.', reason: 'Autopsy did not identify a recovery action.' },
      },
    };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
  },
}];
