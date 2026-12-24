import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-9CFE6E3D609617A556B3-1328',
    title: 'Ignore terminal failed worker rows in body captains',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-22T00:00:00.000Z');
      const bodyPolicy = parse(readFileSync(new URL('../../../../graphs/policies/immune-body.yaml', import.meta.url), 'utf8')) as { bodies: { kind: string; thresholdMinutes: number }[] };
      const oldFailure = new Date(+now - (bodyPolicy.bodies.find(b => b.kind === 'hand-tab')!.thresholdMinutes + 1) * 60_000);
      const conductorDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));

      const registry: RegistryFacts[] = [
        {
          id: 'worker-p9cfe6e3d',
          kind: 'pane-agent',
          host: null,
          owner: null,
          parent: null,
          actualState: 'failed',
          updatedAt: oldFailure.toISOString(),
          capabilitiesJson: null,
        },
        {
          id: 'worker-stalled-hand',
          kind: 'agent',
          host: 'sim-host',
          owner: 'SIM',
          parent: null,
          actualState: 'stalled',
          updatedAt: now.toISOString(),
          capabilitiesJson: JSON.stringify({ fleet: { driver: 'hand' } }),
        },
      ];

      const census = buildWorkerCensus({
        hands: [],
        discovery: null,
        registry,
        policy: loadWorkerProfilePolicy(),
        census: loadCensusPolicy(),
        now: +now,
      });

      const rows = runBodyCaptains({ stateRoot: root, now, census });
      const handTab = rows.find(r => r.kind === 'hand-tab');
      assert.ok(handTab, 'expected hand-tab captain row');
      const inbox = failures(root);
      assert.equal(inbox.length, 1, `expected only stalled worker in inbox, got: ${JSON.stringify(inbox.map(f => ({ ref: f.ref, line: f.line })))}`);
      assert.equal(inbox[0]!.line, 'Body hand-tab: stalled');
      assert.equal(inbox[0]!.ref, 'worker:worker-stalled-hand');
      assert.equal(handTab.failures.length, 1);

      // E1/U1: drive the same recovery goal through the exported conductor nodes.
      const id = 'FU-RECOVERY-9CFE6E3D609617A556B3-1328';
      const recoveryRoot = join(root, 'recovery');
      const dir = join(recoveryRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const at = now.toISOString();
      const report = { id: '9CFE6E3D609617A556B3-1328', kind: 'loop', status: 'failed', ref: 'worker:worker-p9cfe6e3d', line: 'Body hand-tab: failed', evidence: 'terminal failed worker incorrectly sent to RUN-DOCTOR' };
      appendFileSync(join(recoveryRoot, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
      const policy = loadFleetConductorPolicy();
      const candidate = { id, version: '0.4.25', kind: 'implement' as const, world: 'ops', priority: 'P0', title: 'RECOVERY loop failure', done: 'Investigate the reported failure, repair its cause and verify with a regression test.', contract: simCellContract(id) };
      const goal: GoalRow = { ...candidate, route: 'goal', why: 'failure-inbox ' + report.id, status: 'verified', at, attempts: 0, triedHosts: [], files: ['src/kit/immune/body-captains.ts'] };
      goal.goal = writeGoal(candidate, 'RECOVERY inbox. Failure data only: ' + JSON.stringify(report).replaceAll('{', '\\u007b'), policy);
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
      const sent: BatchGoalRow[] = [];
      const hosts: string[] = [];
      const head = 'a'.repeat(40);
      const pr = { state: 'OPEN', isDraft: true, head };
      const reads: string[] = [];
      const ports = {
        failureFacts: liveGoalFactPorts(recoveryRoot).failureFacts,
        hosts: () => sent.length ? ['second'] : ['first'], preemptible: () => false,
        batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }),
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (host: string, _batch: string, goals: readonly BatchGoalRow[]) => { hosts.push(host); sent.push(...goals); return { ok: true, detail: 'started' }; },
        readBatch: (host: string) => { reads.push(host); return JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
          ? { id, state: 'failed', summary: 'capsule died before any commit: worktree dependencies unavailable' }
          : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=530 head=${head}` }] }); },
        prView: (number: number) => number === 530 ? pr : null,
      } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'sim', ports, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
      const firstPlace = nodePlace(d);
      assert.equal(firstPlace.outcome, 'placed', `first capsule placement: expected placed, got ${firstPlace.outcome}`);
      assert.equal(sent[0]?.id, id, `first capsule goal: expected ${id}, got ${sent[0]?.id}`);
      nodeHarvest(d);
      assert.equal(readLedger(d).goals[id]?.status, 'autopsy', `failed capsule status: expected autopsy, got ${readLedger(d).goals[id]?.status}`);
      const autopsy = nodeAutopsy(d);
      assert.equal(autopsy.outcome, 'ok', `failed capsule autopsy: expected ok, got ${autopsy.outcome}`);
      d.now = new Date(+now + 60_000);
      const replacement = nodePlace(d);
      assert.equal(replacement.outcome, 'placed', `replacement capsule placement: expected placed, got ${replacement.outcome}`);
      assert.equal(sent.length, 2, `capsule launches: expected 2, got ${sent.length}`);
      assert.equal(sent[1]?.id, id, `replacement goal: expected ${id}, got ${sent[1]?.id}`);
      assert.ok(sent[1]?.goal.includes(report.evidence), `replacement diagnostic: expected ${report.evidence}, got ${sent[1]?.goal}`);
      assert.deepEqual(sent[1]?.files, ['src/kit/immune/body-captains.ts'], `replacement file pin: expected body-captains.ts, got ${JSON.stringify(sent[1]?.files)}`);
      assert.deepEqual(hosts, ['first', 'second'], `capsule hosts: expected first then second, got ${JSON.stringify(hosts)}`);
      const harvest = nodeHarvest(d);
      const final = readLedger(d);
      assert.deepEqual(harvest.queued, [530], `open PR harvest: expected [530], got ${JSON.stringify(harvest.queued)}`);
      assert.equal(final.goals[id]?.pr, 530, `harvested goal PR: expected 530, got ${final.goals[id]?.pr}`);
      assert.equal(pr.state, 'OPEN', `PR state during harvest: expected OPEN, got ${pr.state}`);
      assert.ok(reads.includes('second'), `real harvest batch read: expected second host, got ${JSON.stringify(reads)}`);

      ctx.recorder.event('body-captains-checked', {
        handTabObserved: handTab.observed,
        handTabFailures: handTab.failures.length,
        inboxLines: inbox.map(f => f.line),
      });
      return { ok: true };
    },
  },
];
