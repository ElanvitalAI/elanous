import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export function harvestBrainProof(root: string): string[] {
  const failures: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  };
  const receipt = (id: string, brain: string, state = 'done', summary = 'finished') => ({ id, state, summary, selectedBrain: { name: brain } });
  const setup = (name: string, ids: string[]) => {
    const dir = join(root, name); mkdirSync(dir, { recursive: true });
    let envelopes: ReturnType<typeof receipt>[] = [];
    const policy = loadFleetConductorPolicy();
    const ports = { hosts: () => ['worker'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 3 } }, envelopes }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'brain-proof' };
    if (!registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: ids.map(id => ({ id, title: id })) })) throw new Error('registration failed');
    return { d, set: (es: typeof envelopes) => { envelopes = es; }, edit: (fn: (l: ReturnType<typeof readLedger>) => void) => { const l = readLedger(d); fn(l); writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); },
      observed: () => { const row = readLedger(d).batches.b!; const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); return [row.brainRan ?? null, events.filter(e => e.kind === 'batch-harvested').at(-1)?.brainRan ?? null]; } };
  };
  const partial = setup('partial', ['A', 'B', 'C']);
  partial.set([receipt('A', 'alpha')]); nodeHarvest(partial.d, 'worker');
  nodeHarvest(partial.d, 'worker'); // a repeated notice must not harvest A twice
  partial.set([receipt('A', 'stale'), receipt('B', 'beta')]); nodeHarvest(partial.d, 'worker');
  partial.set([receipt('C', 'gamma')]); nodeHarvest(partial.d);
  check('partial row and event', partial.observed(), ['alpha, beta, gamma', 'alpha, beta, gamma']);

  const gateway = setup('gateway', ['A']);
  gateway.edit(l => { l.batches.b!.gateway = true; l.batches.b!.executionPath = 'mission'; });
  gateway.set([receipt('A', 'gateway-brain')]); nodeHarvest(gateway.d);
  check('gateway row and event', gateway.observed(), ['gateway-brain', 'gateway-brain']);

  const refused = setup('refused', ['A']);
  refused.set([receipt('A', 'refusal-brain', 'refused', 'goal lint refused')]); nodeHarvest(refused.d);
  check('preflight row and event', refused.observed(), ['refusal-brain', 'refusal-brain']);

  const eligible = setup('eligible', ['A', 'B']);
  eligible.edit(l => { l.goals.B!.batch = 'another-batch'; });
  eligible.set([receipt('OTHER', 'foreign'), receipt('B', 'wrong-batch'), receipt('A', 'real'), receipt('A', 'duplicate')]); nodeHarvest(eligible.d);
  check('only eligible receipts', eligible.observed(), ['real', 'real']);

  const empty = setup('empty', ['A']);
  empty.set([{ id: 'A', state: 'done', summary: 'finished', selectedBrain: { name: '' } }]); nodeHarvest(empty.d);
  check('no reported brain', empty.observed(), [null, null]);
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51331-PROOF', title: 'Harvest actual brains across receipts',
  async run(ctx) {
    const failures = harvestBrainProof(join(ctx.universeRoot, 'harvest-brains'));
    ctx.recorder.event('harvest-brains', { failures });
    return failures.length ? { ok: false, diff: failures.join('; ') } : { ok: true };
  },
}];
