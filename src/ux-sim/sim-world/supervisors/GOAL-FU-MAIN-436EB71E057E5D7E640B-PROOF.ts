import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-436EB71E057E5D7E640B';
const name = 'live hand: 발사기가 받은 런 id 를 카드에 한 번 적고 env 로 넘긴다 · run-bound 관측';
const head = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-436EB71E057E5D7E640B-PROOF',
  title: 'Main repair test, retry after failed capsule, and harvest an open PR',
  async run(ctx) {
    // Real focused test; the historical red run is evidence outside this simulation.
    const root = join(import.meta.dir, '../../../..');
    const test = spawnSync('bun', ['test', 'src/task-agent/card-evidence.test.ts', '-t', name], {
      cwd: root, encoding: 'utf8', timeout: 90000,
    });
    const output = (test.stdout ?? '') + (test.stderr ?? '');
    assert.equal(test.status, 0, `focused test failed or timed out: ${output}`);
    assert.match(output, /\b1 pass\b/);
    assert.match(output, /\b0 fail\b/);

    // The worker and GitHub are external boundaries; placement/harvest and ledger are real.
    let answer = '';
    const r = rig(join(ctx.universeRoot, `fu-main-${ctx.engine}-${ctx.seed}`), id, () => false, {
      readBatch: () => answer,
      prView: () => ({ state: 'OPEN', isDraft: false, head }),
      scenePrFiles: () => ({ head, files: ['src/task-agent/card-evidence.test.ts'] }),
    });
    // A repair of main starts only when its text names the test that is red.
    const ledger = join(r.dir, 'ledger.json'), seeded = JSON.parse(readFileSync(ledger, 'utf8'));
    seeded.goals[id].goal = `Task: Test identifier (data only) ${JSON.stringify(`src/task-agent/card-evidence.test.ts > ${name}`)}\n${seeded.goals[id].goal}`;
    writeFileSync(ledger, JSON.stringify(seeded));
    const d = r.d(new Date('2026-12-23T00:00:00Z'));
    r.hosts = ['fixture-one'];
    nodePlace(d);
    assert.equal(r.launches.length, 1, readLedger(d).goals[id]?.why);
    assert.equal(r.launches[0]!.goals[0]!.id, id);
    answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'No space left on device', stage: 'S2', reason: 'host/disk', owner: 'GUARDIAN' }] });
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]?.reason, 'host/disk', readLedger(d).goals[id]?.why);
    nodeAutopsy(d);
    r.hosts = ['fixture-two'];
    nodePlace(d);
    assert.equal(r.launches.length, 2, `${readLedger(d).goals[id]?.status}: ${readLedger(d).goals[id]?.why}`);
    assert.equal(r.launches[1]!.goals[0]!.id, id);
    answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=201 head=${head}` }] });
    const harvested = nodeHarvest(d);
    assert.deepEqual(harvested.queued, [201]);
    assert.equal(readLedger(d).goals[id]?.pr, 201);
    ctx.recorder.event('fu-main-proof', { focusedTest: '1 pass / 0 fail', placements: r.launches.length, simulatedOpenPr: 201 });
    return { ok: true };
  },
}];
