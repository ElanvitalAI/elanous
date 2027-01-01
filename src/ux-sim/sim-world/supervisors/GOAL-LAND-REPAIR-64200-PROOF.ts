import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePull, readCheckpointState } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64200-PROOF',
  title: 'Open case and missing proof checkpoints are kept independently',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'checkpoint-holds');
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const r = rig(dir, 'case-goal', () => false, { fetchCheckpoints: () => ({ ok: true, refs: [] }) }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.goals['case-goal'].status = 'carded';
    ledger.goals['proof-goal'] = { ...ledger.goals['case-goal'], id: 'proof-goal', cls: 'missing-proof-evidence' };
    ledger.goals.other = { ...ledger.goals['case-goal'], id: 'other' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const row = (goal: string) => ({ goal, host: 'old', head: 'a'.repeat(40), ref: `refs/kept/${goal}`, base: null, reason: null, at: '2026-12-27T00:00:00.000Z' });
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { 'case-goal': row('case-goal'), 'proof-goal': row('proof-goal'), other: row('other') } }));
    const inbox = join(root, 'failure-inbox.jsonl');
    const failure = { id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['batch', 'case-goal'])] };
    writeFileSync(inbox, JSON.stringify(failure) + '\n');
    const d = r.d(new Date('2026-12-27T00:05:00Z'));
    nodePull(d);
    const kept = Object.keys(readCheckpointState(d).goals).sort();
    nodePull(d);
    const repeated = Object.keys(readCheckpointState(d).goals).sort();
    ledger.goals['proof-goal'].doctored = [{ way: 'partial' }];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodePull(d);
    const proofReleased = Object.keys(readCheckpointState(d).goals).sort();
    writeFileSync(inbox, JSON.stringify({ ...failure, status: 'closed', proof: 'merged #42' }) + '\n');
    ledger.goals['case-goal'].status = 'done';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodePull(d);
    const caseReleased = Object.keys(readCheckpointState(d).goals).sort();
    const result = { kept, repeated, proofReleased, caseReleased };
    ctx.recorder.event('checkpoint-holds', result);
    if (JSON.stringify(result) !== '{"kept":["case-goal","proof-goal"],"repeated":["case-goal","proof-goal"],"proofReleased":["case-goal"],"caseReleased":[]}')
      return simWorldFailure('Both independent holds must survive and release through checkpoint pull', JSON.stringify(result));
    return { ok: true };
  },
}];
