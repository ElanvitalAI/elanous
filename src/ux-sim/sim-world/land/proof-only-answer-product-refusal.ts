import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, readLedger, loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROOF-ONLY-ANSWER-PRODUCT-REFUSAL',
  title: 'a product-repair cell stays refused after a proof-only answer',
  async run(ctx) {
    try {
      const dir = join(ctx.universeRoot, 'product-refusal');
      mkdirSync(dir, { recursive: true });
      const id = 'LAND-REPAIR-57980', at = '2026-12-26T15:40:00.000Z';
      const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const refusal = 'proof only: CELL-1 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.';
      let writes = 0;
      const run = (suffix: string, cell: { title: string; doneCriterion: string } | null, quote: string) => {
        const batch = `b-${suffix}`;
        const g = { id, kind: 'land-repair', title: id, version: 'test', world: 'land', priority: 'P0', done: '', route: 'goal', why: '', ownPrRefused: refusal, status: 'placed', batch, host: 'spot', attempts: 0, at, triedHosts: [] };
        const b = { id: batch, at, host: 'spot', state: 'placed', goals: [id], account: null, gateway: true, executionPath: 'subagent', gatewayRepair: { pr: 57980, branch: 'fleet/example', head } };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: g }, batches: { [batch]: b }, pregates: {} }));
        const ports = { hosts: () => ['spot'], readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'nothing to ship', reply: `PROOF_ONLY_ANSWER: tests only — "${quote}"` }] }),
          repairWhy: () => refusal, proofRepairCell: () => cell, writeProofOnlyLine: () => { writes++; return true; },
          prView: () => ({ state: 'OPEN', isDraft: false, head }) } as unknown as ConductorPorts;
        const deps = { dir, now: new Date(at), policy: loadFleetConductorPolicy(), ports, runId: batch };
        nodeHarvest(deps);
        return readLedger(deps).goals[id]!;
      };
      const product = { title: 'Repair the product', doneCriterion: 'The product saves the result.' };
      const denied = run('product', product, 'The product saves the result.');
      assert.notEqual(denied.status, 'done');
      assert.equal(denied.summary, 'PROOF_ONLY_ANSWER refused: cell does not establish scenes only');
      const unread = run('unread', null, 'The product saves the result.');
      assert.notEqual(unread.status, 'done');
      assert.equal(unread.summary, 'PROOF_ONLY_ANSWER refused: cell text could not be read');
      const absent = run('absent', product, 'A sentence not in the cell.');
      assert.notEqual(absent.status, 'done');
      assert.equal(absent.summary, 'PROOF_ONLY_ANSWER refused: quoted sentence is not in the cell text');
      assert.equal(writes, 0);
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(event => event.kind === 'proof-only-answer');
      assert.deepEqual(events.map(event => [event.decision, event.why]), [
        ['refused', 'cell does not establish scenes only'],
        ['refused', 'cell text could not be read'],
        ['refused', 'quoted sentence is not in the cell text'],
      ]);
      ctx.recorder.event('proof-only.product-refusal', { events, writes });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
