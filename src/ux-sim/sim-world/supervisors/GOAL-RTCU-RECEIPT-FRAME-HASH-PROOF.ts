import { join } from 'node:path';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { readSupervisorLedger } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-RECEIPT-FRAME-HASH-PROOF',
  title: 'A computer-use run persists one frame receipt with step evidence',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'receipt');
    const { host } = fakeBrain();
    host.supervisor = { stateRoot };
    const result = await createComputerUseProvider(host)({
      graphId: ctx.scenarioId, nodeId: ctx.engine, runId: String(ctx.seed), outputs: {},
      input: { goal: 'Preview', target_app: 'FixtureApp' },
    });
    const receipts = readSupervisorLedger(stateRoot).filter(row => row.type === 'computer-use.receipt');
    const row = receipts[0];
    ctx.recorder.event('rtcu.receipt', { receipts, outcome: result.outcome });
    // Fixed SHA-256 of the synthetic image bytes "abc", not computed by the writer under test.
    return result.outcome === 'done' && receipts.length === 1 && row?.schema === 1
      && row.runId === String(ctx.seed) && row.nodeId === ctx.engine && row.graphId === ctx.scenarioId
      && row.outcome === 'done'
      && JSON.stringify(row.frames) === JSON.stringify([{ seq: 1, sha256: hash }])
      && JSON.stringify(row.steps) === JSON.stringify([{ step: 1, frameSha256: hash }])
      && !JSON.stringify(row).includes('click 12 34')
      ? { ok: true } : { ok: false, reason: 'Run receipt missing or frame/step evidence differs', diff: JSON.stringify(receipts) };
  },
}];
