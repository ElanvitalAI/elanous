import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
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
    Object.assign(first.goals[id]!, { status: 'failed', host: 'hand-a', triedHosts: ['hand-a'], attempts: 1 });
    writeFileSync(ledgerPath({ dir }), JSON.stringify(first));
    await sweep();
    await sweep();
    const launches: string[] = [];
    const ports: ConductorPorts = {
      boards: () => [], boardSet: () => false, throughput: () => ({ lands: null, target: null }),
      brain: async () => null, mail: () => false, prReady: () => false, pregatePoll: () => null,
      pregateStart: () => { throw Error('Harvest should only queue the PR'); },
      hosts: (_purpose, placement) => placement?.candidates.slice().sort((a, b) => Number(a.tried) - Number(b.tried)).map(c => c.host) ?? ['hand-a', 'hand-b'],
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host) => { launches.push(host); return { ok: true, detail: 'launched' }; },
      readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'CHILD_RESULT FU-RECOVERY-15BB7CE141519141C8C3-1318 pr=321 head=abcdef1' }] }),
      prView: () => ({ state: 'OPEN', isDraft: true, head: 'abcdef1' }), crossStatus: () => new Map(),
      boardList: () => [], mainSubjectsRead: () => [],
    };
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(), runId: 'retry' };
    nodePlace(d);
    assert.deepEqual(readLedger(d).goals[id]?.triedHosts, ['hand-a']);
    assert.deepEqual(launches, ['hand-b']);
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
