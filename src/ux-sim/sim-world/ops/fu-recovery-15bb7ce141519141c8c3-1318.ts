import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeCards, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-15BB7CE141519141C8C3-1318';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Recovery retries a failed capsule and tracks its open PR',
  async run({ universeRoot: root, recorder }) {
    const now = new Date();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    // Synthetic loop report. Keep the cell identity stable across dispatch and harvest.
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({
      id: '15BB7CE141519141C8C3-1318', kind: 'loop', line: 'Worker stopped responding',
      count: 1, submitted: +now, status: 'new',
    }) + '\n');
    const sweep = () => sweepFailures(root, +now, { brain: async () => 'P0 medium STRUCTURAL', register() {} });
    await sweep();
    const first = readLedger({ dir });
    assert.equal(first.goals[id]?.status, 'verified');
    const launches: string[] = [];
    const ports: ConductorPorts = {
      boards: () => [], boardSet: () => false, throughput: () => ({ lands: null, target: null }),
      brain: async () => null, mail: () => false, prReady: () => false, pregatePoll: () => null,
      pregateStart: () => { throw Error('Harvest should only queue the PR'); },
      hosts: (_purpose, placement) => placement?.candidates.slice().sort((a, b) => Number(a.tried) - Number(b.tried)).map(c => c.host) ?? ['hand-a', 'hand-b'],
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host) => { launches.push(host); return { ok: true, detail: 'launched' }; },
      readBatch: () => JSON.stringify({ envelopes: [{ id, state: launches.length === 1 ? 'failed' : 'done', summary: launches.length === 1 ? 'error TS2345' : 'CHILD_RESULT FU-RECOVERY-15BB7CE141519141C8C3-1318 pr=321 head=abcdef1' }] }),
      prView: () => ({ state: 'OPEN', isDraft: true, head: 'abcdef1' }), crossStatus: () => new Map(),
      boardList: () => [], mainSubjectsRead: () => [],
    };
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(), runId: 'retry' };
    nodePlace(d);
    // Two earlier completed jobs make this one failure a non-mass case (1 of 3).
    // An open mass case intentionally holds its source goal until recovery proof.
    const ledger = readLedger(d);
    ledger.batches['earlier-a'] = { id: 'earlier-a', host: 'hand-a', goals: ['earlier-a'], at: now.toISOString(), state: 'harvested', account: null };
    ledger.batches['earlier-b'] = { id: 'earlier-b', host: 'hand-b', goals: ['earlier-b'], at: now.toISOString(), state: 'harvested', account: null };
    writeJsonAtomic(join(dir, 'ledger.json'), ledger);
    nodeHarvest(d);
    const outcome = failures(root).find(f => f.ref === 'fleet:outcome');
    assert.ok(outcome);
    assert.equal(outcome.line, 'error TS2345');
    assert.equal(outcome.mass, undefined);
    nodeAutopsy(d);
    nodeCards(d);
    assert.equal(readLedger(d).goals[id]?.host, 'hand-a');
    await sweep();
    await sweep();
    assert.deepEqual(readLedger(d).goals[id]?.triedHosts, ['hand-a']);
    nodePlace(d);
    assert.deepEqual(launches, ['hand-a', 'hand-b']);
    assert.equal(readLedger(d).goals[id]?.host, 'hand-b');
    nodeHarvest(d);
    await sweep();
    const after = readLedger(d);
    assert.equal(after.goals[id]?.pr, 321);
    assert.equal(after.pregates['321']?.state, 'queued');
    assert.equal(failures(root)[0]?.status, 'fixing');
    assert.equal(failures(root)[0]?.closed, undefined);
    recorder.event('recovery-retry', { launches, pr: after.goals[id]?.pr, status: failures(root)[0]?.status });
    return { ok: true };
  },
}];
