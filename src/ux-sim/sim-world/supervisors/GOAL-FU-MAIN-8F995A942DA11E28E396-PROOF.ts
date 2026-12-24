// ChatInput regression and recovery placement / harvest simulation.
// Measures:
//   C1 — run the focused ChatInput regression; historical reproduction remains a separate observation.
//   E1 — FU-MAIN-8F995A942DA11E28E396 is placed again on a second host after its first capsule failed, staying pinned.
//   U1 — capsule batch read and harvest; actual PR state verification is a product gap.
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';
import { spawnSync } from 'node:child_process';

const ID = 'FU-MAIN-8F995A942DA11E28E396';
const INCIDENT = '7F873879A44F0543B483-2030';

async function verifyRecoveryPlacementAndHarvest(root: string) {
  const dir = join(root, 'conductor/loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T04:00:00Z');
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const brief = JSON.stringify({
    line: 'RECOVERY loop failure 7F873879A44F0543B483-2030',
    ref: 'apps/pwa/src/components/chat/ChatInput.test.tsx',
    evidence: 'ChatInput',
    id: INCIDENT,
    count: 1,
  });
  const goal: GoalRow = {
    id: ID,
    version: '0.4.25',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'RECOVERY loop failure ' + INCIDENT,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + INCIDENT,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Investigate the reported failure. Failure inbox row: ' + brief,
    contract: simCellContract(ID),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: [
      'apps/pwa/src/components/chat/ChatInput.test.tsx',
    ],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [ID], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [ID]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

  const sent: BatchGoalRow[] = [];
  const batchReads: { host: string; batch: string }[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected,
    boardList: () => [],
    boardSet: unexpected,
    throughput: unexpected,
    mail: unexpected,
    pregateStart: unexpected,
    pregatePoll: unexpected,
    prReady: unexpected,
    brain: async () => 'Investigate the reported failure.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: (host, batch) => {
      batchReads.push({ host, batch });
      return JSON.stringify({
        plan: { slots: { slots: 1 } },
        envelopes: [host === 'first'
          ? {
              id: ID,
              state: 'failed',
              summary: 'mission startup failed before receipt',
            }
          : { id: ID, state: 'done', summary: `CHILD_RESULT ${ID} pr=12345 head=${head}` }],
      });
    },
    prView: (pr) => pr === 12345 ? { state: 'OPEN', isDraft: false, head } : null,
  };

  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  const placedAgain = readLedger(d).goals[ID];
  assert.equal(placedAgain?.status, 'placed');
  assert.equal(placedAgain?.host, 'second');
  assert.notEqual(placedAgain?.batch, 'first');
  assert.equal(placedAgain?.why, 'failure-inbox ' + INCIDENT);
  assert.equal(sent[0]?.id, ID);

  batchReads.length = 0;
  const harvested = nodeHarvest(d);
  assert.ok(batchReads.some((read) => read.host === 'second' && read.batch === placedAgain?.batch),
    `U1 capsule harvest expected a read of second/${placedAgain?.batch}, observed ${JSON.stringify(batchReads)}`);
  assert.deepEqual(harvested.queued, [12345]);
  assert.equal(readLedger(d).goals[ID]?.status, 'done');
  assert.equal(readLedger(d).goals[ID]?.pr, 12345);
  return { host: placedAgain?.host, pr: readLedger(d).goals[ID]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-8F995A942DA11E28E396-PROOF',
    title: 'ChatInput busy regression passes and failed recovery re-places pinned and harvests its open PR',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fu-recovery-224-'));
      try {
        ctx.recorder.step('c1-chat-input-regression');
        const result = spawnSync('bun', ['test', 'apps/pwa/src/components/chat/ChatInput.test.tsx'], { encoding: 'utf8' });
        const output = result.stdout + result.stderr;
        assert.equal(result.status, 0, `focused ChatInput test failed: ${output}`);
        assert.match(output, /\(pass\) RTCU-CHAT-VOICE-SCREEN-REPAIR · ChatInput gatekeeper edges > second instruction submitted during execution shows a rejection and preserves its draft/);
        assert.match(output, /\b0 fail\b/);

        ctx.recorder.step('e1-u1-recovery-placement-and-harvest');
        const recovery = await verifyRecoveryPlacementAndHarvest(root);
        ctx.recorder.event('recovery.8f995a94', {
          ...recovery,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
