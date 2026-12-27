// ELAN-ASK-RUN-4CF45BB7-E910-4A2E-ABCE-8A49F89CFA23-3 — a mismatched proof-only quote is refused with its cell-text reason
// The scene enters through the graph harvest door and fakes only the host reply and cell lookup.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, readLedger, loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROOF-ONLY-ANSWER-QUOTE-MISMATCH',
  title: 'a mismatched proof-only quote is refused with its cell-text reason',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'quote-mismatch');
    mkdirSync(dir, { recursive: true });
    const id = 'LAND-REPAIR-QUOTE-MISMATCH';
    const batch = 'batch-quote-mismatch';
    const at = '2026-12-27T12:00:00.000Z';
    const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const refusal = `proof only: ${id} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    const cell = {
      title: 'Wire cell-text validation into the graph harness',
      doneCriterion: 'The graph harness records the refusal reason when the quoted sentence is absent from the cell text',
    };
    const quote = 'This quoted sentence is not in the cell text.';
    const answer = `PROOF_ONLY_ANSWER: tests only — "${quote}"`;
    const goal = {
      id, kind: 'land-repair', title: id, version: 'test', world: 'land', priority: 'P0', done: '', route: 'goal', why: '',
      ownPrRefused: refusal, status: 'placed', batch, host: 'spot', attempts: 0, at, triedHosts: [],
    };
    const batchRow = {
      id: batch, at, host: 'spot', state: 'placed', goals: [id], account: null, gateway: true, executionPath: 'subagent',
      gatewayRepair: { pr: 9999, branch: 'fleet/quote-mismatch', head },
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { [batch]: batchRow }, pregates: {} }));

    let writes = 0;
    const ports: ConductorPorts = {
      hosts: () => ['spot'],
      readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'nothing to ship', reply: answer }] }),
      repairWhy: () => refusal,
      proofRepairCell: () => cell,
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
      summary: 'PROOF_ONLY_ANSWER refused: quoted sentence is not in the cell text',
      // Harvest keeps the refused goal in its terminal autopsy state; the refusal event is the proof under test.
      status: 'autopsy',
      event: [['refused', 'quoted sentence is not in the cell text', quote]],
      writes: 0,
    };
    assert.deepEqual(actual, expected);
    ctx.recorder.event('proof-only-answer.quote-mismatch', actual);
    return { ok: true };
  },
}];
