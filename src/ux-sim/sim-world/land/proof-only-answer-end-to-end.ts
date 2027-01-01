// ELAN-ASK-RUN-4CF45BB7-E910-4A2E-ABCE-8A49F89CFA23-4 — the real graph refuses an answer when headquarters cannot read the cell
// The scene enters through the graph harvest door and fakes only the host reply and unreadable cell lookup.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, readLedger, loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROOF-ONLY-ANSWER-END-TO-END',
  title: 'the real graph refuses an answer when headquarters cannot read the cell',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'unreadable-cell');
    mkdirSync(dir, { recursive: true });
    const id = 'ELAN-ASK-RUN-4CF45BB7-E910-4A2E-ABCE-8A49F89CFA23-4';
    const batch = 'batch-unreadable-cell';
    const at = '2026-12-27T13:00:00.000Z';
    const head = 'cccccccccccccccccccccccccccccccccccccccc';
    const refusal = `proof only: ${id} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    const quote = 'The cell text cannot be read by headquarters.';
    const answer = `PROOF_ONLY_ANSWER: tests only — "${quote}"`;
    const goal = {
      id,
      kind: 'land-repair',
      title: id,
      version: 'test',
      world: 'land',
      priority: 'P0',
      done: '',
      route: 'goal',
      why: '',
      ownPrRefused: refusal,
      status: 'placed',
      batch,
      host: 'spot',
      attempts: 0,
      at,
      triedHosts: [],
    };
    const batchRow = {
      id: batch,
      at,
      host: 'spot',
      state: 'placed',
      goals: [id],
      account: null,
      gateway: true,
      executionPath: 'subagent',
      gatewayRepair: { pr: 57981, branch: 'fleet/unreadable-cell', head },
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { [batch]: batchRow }, pregates: {} }));

    let writes = 0;
    const ports: ConductorPorts = {
      hosts: () => ['spot'],
      readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'nothing to ship', reply: answer }] }),
      repairWhy: () => refusal,
      proofRepairCell: () => null,
      writeProofOnlyLine: () => { writes++; return true; },
      prView: () => ({ state: 'OPEN', isDraft: false, head }),
    } as unknown as ConductorPorts;
    const deps = { dir, now: new Date(at), policy: loadFleetConductorPolicy(), ports, runId: batch };
    nodeHarvest(deps);

    const harvested = readLedger(deps).goals[id]!;
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { kind?: string; decision?: string; why?: string; answer?: string })
      .filter(event => event.kind === 'proof-only-answer');
    const actual = {
      summary: harvested.summary,
      status: harvested.status,
      event: events.map(event => [event.decision, event.why, event.answer]),
      writes,
    };
    const expected = {
      summary: 'PROOF_ONLY_ANSWER refused: cell text could not be read',
      status: 'autopsy',
      event: [['refused', 'cell text could not be read', quote]],
      writes: 0,
    };
    assert.deepEqual(actual, expected);
    ctx.recorder.event('proof-only-answer.unreadable-cell', actual);
    return { ok: true };
  },
}];
