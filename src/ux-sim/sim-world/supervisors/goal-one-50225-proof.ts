// GOAL-ONE-50225-PROOF — Close ONE-50225 brain door review findings
import { deepEqual, equal, ok } from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetBrainRequest } from '../../../kit/brain-supply/fleet.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { BrainDoor, type DoorFacts, type DoorIo } from '../../../kit/brain-door/index.js';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import { runFleetBatch, withBrainReceipt } from '../../../worker/fleet-batch.js';
import { host, POLICY } from '../../../worker/fixtures/fleet-batch-policy.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T01:30:00Z');
const END = Date.parse('2026-12-26T21:58:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50225-PROOF',
    title: 'Close ONE-50225 brain door review findings',
    async run(ctx) {
      const contract = loadSupplyContract();

      // 1. fleetBrainRequest preserves g.brains for deliverable / non-fleet goals when no single brain is named
      const docGoal = { id: 'G-doc', goal: 'Write report', deliverable: 'document', brains: ['gemini-acp-medium', 'glm'] };
      const docReq = fleetBrainRequest(docGoal, undefined, contract, () => ({ terra: 1 }));
      deepEqual(docReq, { shape: 'document', tierLadder: ['gemini-acp-medium', 'glm'] }, 'deliverable goal must keep g.brains order');
      const noFleetReq = fleetBrainRequest({ id: 'G-nf', goal: 'Edit.', brains: ['gemini-acp-medium', 'glm'] }, undefined, { ...contract, fleet: undefined }, () => ({ terra: 1 }));
      deepEqual(noFleetReq, { shape: 'code', tierLadder: ['gemini-acp-medium', 'glm'] }, 'non-fleet contract must keep g.brains order');
      const singleReq = fleetBrainRequest({ ...docGoal, brain: 'grok' }, undefined, contract);
      deepEqual(singleReq, { shape: 'document', brain: 'grok' }, 'explicit single brain overrides ladder');
      ctx.recorder.step('finding-1-fleet-brain-request');

      // 2. missionBrainFor: ready === null must NOT skip keyReady / probe check
      const root = mkdtempSync(join(tmpdir(), 'one-50225-'));
      try {
        const ledger = join(root, 'door.jsonl');
        const row = (provider: string, account: string, usedPercent: number) => ({ provider, account, usedPercent, resetsAt: END, observedAtMs: NOW, status: 'ok' });
        const facts = {
          veto: () => null,
          curvePolicy: null,
          defaultCapPct: 95,
          caps: { 'codex:team': 100, 'codex:third': 100, 'grok:default': 80 },
          usage: [row('codex', 'team', 100), row('codex', 'third', 100), row('agy', 'Gemini Models', 96), row('agy', 'Claude and GPT models', 100), row('claude', 'all models', 96), row('grok', 'default', 46)],
          pace: {},
          routerUses: {},
          routerRoutes: {},
        };
        const io: DoorIo = { ledgerPath: ledger, now: () => NOW, buildFacts: () => facts, gradeSteps: () => [], append: f => { recordBrainObservation(f, ledger); } };
        const door = new BrainDoor(io);
        let zaiProbed = false;
        const brain = missionBrainFor(door, {
          backends: [],
          hqHost: 'hq',
          ready: () => null,
          probe: (h, agent) => {
            if (agent === 'zai') { zaiProbed = true; return `no live zai key lease on ${h}`; }
            return null;
          },
          relay: () => ({ why: 'none' }),
        }, { host: 'hand-a', native: true, relay: false, capsule: true });
        ok(zaiProbed, 'probe/keyReady must run even when worker ready() returns null');
        ok(!('wait' in brain) && brain.agent === 'grok', 'unleased zai must be skipped for grok');
        ok(brain.why.includes('no live zai key lease on hand-a'), 'skip reason must name missing zai key lease');
        ctx.recorder.step('finding-2-key-ready-probe');

        // 3. nodeHarvest: relay-selected capsule batch whose envelope ran locally MUST report to host brainReport
        const conductorDir = join(root, 'conductor');
        mkdirSync(conductorDir, { recursive: true });
        const at = new Date(NOW).toISOString();
        const policy = loadFleetConductorPolicy();
        writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
          goals: { 'G-0': { id: 'G-0', title: 'G-0', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'placed', batch: 'fc-1', attempts: 0, at, triedHosts: [], goal: 'Edit.' } },
          batches: {
            'fc-1': {
              id: 'fc-1', host: 'hand-a', goals: ['G-0'], at, state: 'placed', account: null,
              executionPath: 'capsule',
              brain: { route: 'agy', payer: 'agy', model: 'hq:agy', relay: true },
            },
          },
          pregates: {},
        }));
        const reports: { host: string; route: string; payer: string; ok: boolean }[] = [];
        const never = () => { throw new Error('unexpected port'); };
        const ports: ConductorPorts = {
          boards: never, throughput: never, boardList: never, boardSet: never, brain: never,
          readBatch: () => JSON.stringify({
            plan: { slots: { slots: 1 } },
            envelopes: [{ id: 'G-0', state: 'done', summary: 'done', selectedBrain: { name: 'claude-acp' } }],
          }),
          pregateStart: never, pregatePoll: never,
          prView: () => null, prReady: never, mail: () => true,
          hosts: () => ['hand-a'],
          launch: never,
          accountPin: never,
          brainReport: (h, b, r) => { reports.push({ host: h, route: b.route, payer: b.payer, ok: r.ok }); },
        };
        nodeHarvest({ now: new Date(NOW), dir: conductorDir, policy, ports, runId: 'sim-run' }, undefined, new Set(['fc-1']));
        deepEqual(reports, [{ host: 'hand-a', route: 'claude-acp', payer: 'claude', ok: true }], 'local envelope brainRan must report to host even when batch picked relay');
        ctx.recorder.step('finding-3-relay-local-brain-report');

        // 4. Actual batch candidate failover and receipt from fleetBrainRequest tierLadder
        const ladderGoal = { id: 'G-0', goal: 'Edit.', brains: ['gemini-acp-medium', 'glm'] };
        const ladderReq = fleetBrainRequest(ladderGoal, undefined, contract, () => ({ terra: 1 }));
        const receiptRes = await brainReceiptFor(
          { ...ladderReq, who: 'sim', what: 'G-0', how_many: 1 },
          contract,
          {
            resolve: name => resolveBrain(name),
            seed: seedBrainEnv,
            now: () => NOW,
            ping: async b => b.name === 'glm' ? { ok: true, toolCalls: 1 } : { ok: false, toolCalls: 0, reason: 'quota' },
          },
          null,
        );
        ok(receiptRes.ok, 'brainReceiptFor must fail over from gemini-acp-medium to glm');
        equal(receiptRes.receipt.brain.name, 'glm');
        deepEqual(receiptRes.receipt.attempts.map(a => [a.brain, a.ok]), [['gemini-acp-medium', false], ['glm', true]]);
        const supplied = withBrainReceipt(ladderGoal, receiptRes.receipt);
        const batchOut = await runFleetBatch({
          goals: [supplied],
          kind: 'child-harness',
          host: host(16),
          policy: POLICY,
          fleet: {
            spawn: async () => ({ ok: true, workerId: 'w-1', driver: 'sim', selection: null }),
            collect: async () => ({ workerId: 'w-1', final: true, state: 'done', result: { ok: true, summary: 'ok' }, tail: null, cleanup: null }),
            stop: async () => ({ ok: true, detail: 'stopped' }),
          },
        });
        const [env] = JSON.parse(JSON.stringify(batchOut)).envelopes;
        equal(env.state, 'done');
        equal(env.brainReceipt, receiptRes.receipt.id);
        equal(env.selectedBrain.name, 'glm');
        deepEqual(env.brainAttempts.map((a: { brain: string; ok: boolean }) => [a.brain, a.ok]), [['gemini-acp-medium', false], ['glm', true]]);
        ctx.recorder.step('finding-4-batch-failover-receipt');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
      return { ok: true };
    },
  },
];
