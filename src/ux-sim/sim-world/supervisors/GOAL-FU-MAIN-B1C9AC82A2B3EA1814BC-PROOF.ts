// GOAL-FU-MAIN-B1C9AC82A2B3EA1814BC-PROOF — nodePlace keeps missions pending until readMission confirms running, pipeline-check counts placed missions, and conductor re-places and harvests FU-MAIN-B1C9AC82A2B3EA1814BC
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodeAutopsy,
  nodeHarvest,
  nodePlace,
  readLedger,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { judge, loadPipelineCheckPolicy, renderTable } from '../../../kit/pipeline-check/index.js';
import { collectFacts, type ProbePorts, type ProbeRoots } from '../../../kit/pipeline-check/probes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL_ID = 'FU-MAIN-B1C9AC82A2B3EA1814BC';
const HEAD_SHA = '6c06c3244bec7306e1a06ec1e7c0f18d6de6a527';

function makeGoal(id: string, at: Date): GoalRow {
  return {
    id,
    title: id,
    version: 'sim',
    kind: 'implement',
    world: 'ops',
    priority: 'P0',
    route: 'goal',
    done: '',
    why: '',
    status: 'verified',
    attempts: 0,
    at: at.toISOString(),
    triedHosts: [],
    goal: 'Implement',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-B1C9AC82A2B3EA1814BC-PROOF',
    title: 'nodePlace keeps missions pending until readMission confirms running and pipeline-check counts placed missions',
    async run(ctx) {
      try {
        const root = mkdtempSync(join(ctx.universeRoot, 'fu-main-'));
        const loaded = loadFleetConductorPolicy();
        const fleetPolicy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, relayMissionsMax: 1 } };
        const pipelinePolicy = loadPipelineCheckPolicy(undefined, doc => doc);
        const now = new Date('2026-12-12T02:14:00Z');
        const unexpected = () => {
          throw new Error('Unexpected conductor port during placement');
        };

        // 1. C1: nodePlace stays pending when readMission cannot confirm running, and verifies when readMission returns running.
        const c1Root = join(root, 'c1');
        const c1Dir = join(c1Root, 'loop-agents', 'fleet-conductor');
        mkdirSync(c1Dir, { recursive: true });
        writeFileSync(
          join(c1Dir, 'ledger.json'),
          JSON.stringify({ goals: { first: makeGoal('first', now), second: makeGoal('second', now) }, batches: {} }),
        );
        writeFileSync(
          join(c1Dir, 'execution.json'),
          JSON.stringify({ run: 'pipeline-placement', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }),
        );

        let missionStatus: 'running' | 'unreachable' = 'unreachable';
        const c1Ports: ConductorPorts = {
          boards: unexpected,
          throughput: unexpected,
          boardList: unexpected,
          boardSet: unexpected,
          brain: unexpected,
          readBatch: unexpected,
          pregateStart: unexpected,
          pregatePoll: unexpected,
          prReady: unexpected,
          mail: unexpected,
          prView: unexpected,
          accountPin: unexpected,
          launch: unexpected,
          hosts: () => ['host-a', 'host-b'],
          missionAvailable: host =>
            host === 'host-a' ? { door: 'relay', why: 'relay available' } : { door: 'native', why: 'native available' },
          prepareRelayMission: () => ({ ok: true, url: 'http://relay.example' }),
          launchMission: (_host, _batch, _goal, launch) => ({ ok: true, id: launch.agent }),
          readMission: (_host, batchId, missionId) =>
            missionStatus === 'unreachable'
              ? { unreachable: 'mission receipt unavailable' }
              : { status: 'running' as const, id: missionId ?? batchId },
        };

        // First placement with unreachable readMission: batch stays pending (missionVerifiedAt = null) and nodePlace returns Awaiting mission status.
        const pendingOut = nodePlace({
          dir: c1Dir,
          now,
          policy: fleetPolicy,
          ports: { ...c1Ports, hosts: () => ['host-a'] },
          runId: 'pipeline-placement',
        });
        assert.equal(pendingOut.outcome, 'none');
        assert.equal(pendingOut.why, 'Awaiting mission status');
        assert.equal((pendingOut.pending as string[] | undefined)?.length, 1);
        const pendingLedger = readLedger({ dir: c1Dir });
        const pendingBatch = Object.values(pendingLedger.batches)[0];
        assert.equal(pendingBatch?.executionPath, 'mission');
        assert.equal(pendingBatch?.missionVerifiedAt, null);

        // Second placement with running readMission: batch is verified immediately and nodePlace returns placed.
        missionStatus = 'running';
        const verifiedOut = nodePlace({
          dir: c1Dir,
          now,
          policy: fleetPolicy,
          ports: { ...c1Ports, hosts: () => ['host-b'] },
          runId: 'pipeline-placement',
        });
        assert.equal(verifiedOut.outcome, 'placed');
        assert.deepEqual((verifiedOut.pending as string[] | undefined) ?? [], []);
        const verifiedLedger = readLedger({ dir: c1Dir });
        const verifiedBatch = Object.values(verifiedLedger.batches).find(b => b.host === 'host-b');
        assert.equal(verifiedBatch?.executionPath, 'mission');
        assert.equal(verifiedBatch?.missionVerifiedAt, now.toISOString());

        const events = readFileSync(join(c1Dir, 'events.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line) as { kind?: string; host?: string; verified?: boolean });
        assert.equal(
          events.some(e => e.kind === 'mission-launch-verify' && e.host === 'host-a' && e.verified === false),
          true,
        );
        assert.equal(
          events.some(e => e.kind === 'mission-launch-verify' && e.host === 'host-b' && e.verified === true),
          true,
        );

        // Pipeline-check counts placed relay + native missions and keeps corrupt ledgers unknown.
        const probeAt = async (stateRoot: string, answer: string | null, hosts = ['host-a', 'host-b']) => {
          const roots: ProbeRoots = {
            stateRoot,
            seatState: stateRoot,
            elanousHome: stateRoot,
            gitDir: stateRoot,
            home: stateRoot,
          };
          const probePorts: ProbePorts = {
            now: () => new Date('2026-12-12T02:15:00Z'),
            hosts: () => hosts.map(host => ({ host, down: false, loadPerCpu: 0, local: false })),
            prevBranches: () => [],
            exec: async argv => (argv[0] === 'ssh' ? answer : ''),
          };
          return collectFacts(pipelinePolicy, roots, probePorts);
        };

        const c1Facts = await probeAt(c1Root, '0\n0\n');
        assert.deepEqual(
          c1Facts.hosts.map(h => [h.host, h.capsules]),
          [
            ['host-a', 1],
            ['host-b', 1],
          ],
        );
        assert.equal(c1Facts.measures.capsules, 2);

        const mixRoot = join(root, 'mix');
        const mixDir = join(mixRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(mixDir, { recursive: true });
        const mixBatches: Record<string, unknown> = {};
        for (let i = 0; i < 9; i++) {
          mixBatches[`mission-${i}`] = {
            state: 'placed',
            host: 'host-a',
            executionPath: 'mission',
            missionDoor: i % 2 ? 'native' : 'relay',
            missionId: `mission-${i}`,
          };
        }
        mixBatches.duplicate = {
          state: 'placed',
          host: 'host-a',
          executionPath: 'mission',
          missionDoor: 'relay',
          missionId: 'mission-0',
        };
        mixBatches.finished = { state: 'harvested', host: 'host-a', executionPath: 'mission', missionId: 'finished' };
        writeFileSync(join(mixDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: mixBatches }));
        const mixFacts = await probeAt(mixRoot, '1\n2\n', ['host-a']);
        const mixVerdict = judge(mixFacts, pipelinePolicy);
        assert.equal(mixFacts.measures.capsules, 11);
        assert.equal(mixVerdict.stages.find(s => s.stage === 'implement')?.checks.find(c => c.measure === 'capsules')?.value, 11);
        assert.equal(renderTable(mixFacts, mixVerdict, [], pipelinePolicy.landTargetPerHour).includes('capsules=11'), true);

        const corruptRoot = join(root, 'corrupt');
        const corruptDir = join(corruptRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(corruptDir, { recursive: true });
        writeFileSync(join(corruptDir, 'ledger.json'), '{broken');
        const corruptFacts = await probeAt(corruptRoot, '1\n2\n', ['host-a']);
        const corruptVerdict = judge(corruptFacts, pipelinePolicy);
        assert.equal(corruptFacts.measures.capsules, null);
        assert.equal(corruptVerdict.bottleneck, 'unknown');

        // 2. E1 & U1: FU-MAIN-B1C9AC82A2B3EA1814BC is placed again after its first capsule failed, then harvested with its PR open.
        const capsulePolicy = { ...loaded, yield: { ...loaded.yield, explorationShare: 1 } };
        const e1Dir = join(root, 'e1', 'loop-agents', 'fleet-conductor');
        mkdirSync(e1Dir, { recursive: true });
        const e1Goals: Record<string, GoalRow> = {
          [GOAL_ID]: {
            ...makeGoal(GOAL_ID, now),
            kind: 'main-red',
            done: 'Reproduce first at src/kit/pipeline-check/pipeline-check-count-missions.test.ts',
            goal: `Review #51619 @${HEAD_SHA} in src/kit/pipeline-check/pipeline-check-count-missions.test.ts`,
          },
        };
        for (let i = 0; i < 9; i++) {
          e1Goals[`OK-${i}`] = { ...makeGoal(`OK-${i}`, now), priority: 'P1' };
        }
        writeFileSync(join(e1Dir, 'ledger.json'), JSON.stringify({ goals: e1Goals, batches: {} }));
        writeFileSync(
          join(e1Dir, 'execution.json'),
          JSON.stringify({ run: 'e1-u1', paths: { local: { implement: 'capsule', 'main-red': 'capsule' }, spot: {} }, limited: {} }),
        );

        let batchPhase: 'failed' | 'pr-open' = 'failed';
        let activeHost = 'host-a';
        const e1Ports = {
          boards: unexpected,
          throughput: unexpected,
          boardList: unexpected,
          boardSet: unexpected,
          brain: unexpected,
          pregateStart: unexpected,
          pregatePoll: unexpected,
          prReady: unexpected,
          mail: () => true,
          accountPin: () => ({ account: null, why: 'sim' }),
          hosts: () => [activeHost],
          preemptible: () => false,
          openRepairs: () => [],
          mergedFiles: (pr: number) => (pr === 51619 ? ['src/kit/pipeline-check/pipeline-check-count-missions.test.ts'] : []),
          launch: () => ({ ok: true, detail: 'launched' }),
          readBatch: () =>
            JSON.stringify({
              plan: { slots: { slots: 10 } },
              envelopes:
                batchPhase === 'failed'
                  ? [
                      { id: GOAL_ID, state: 'failed', summary: 'stopped: goal timeout: over 40 min' },
                      ...Array.from({ length: 9 }, (_, i) => ({
                        id: `OK-${i}`,
                        state: 'done',
                        summary: `CHILD_RESULT OK-${i} pr=${51600 + i} head=${HEAD_SHA}`,
                      })),
                    ]
                  : [{ id: GOAL_ID, state: 'done', summary: `CHILD_RESULT ${GOAL_ID} pr=51619 head=${HEAD_SHA}` }],
            }),
          prView: () => ({
            state: 'OPEN',
            isDraft: false,
            head: HEAD_SHA,
            branch: 'fleet/fu-main',
            title: 'fix(pipeline-check): mission-placement test green on main',
          }),
          scenePrFiles: () => ({
            head: HEAD_SHA,
            files: [
              'src/kit/pipeline-check/pipeline-check-count-missions.test.ts',
              'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-B1C9AC82A2B3EA1814BC-PROOF.ts',
            ],
          }),
        } as unknown as ConductorPorts;

        const firstPlace = nodePlace({ dir: e1Dir, now, policy: capsulePolicy, ports: e1Ports, runId: 'e1-u1' });
        assert.equal(firstPlace.outcome, 'placed');
        nodeHarvest({ dir: e1Dir, now: new Date(now.getTime() + 60_000), policy: capsulePolicy, ports: e1Ports, runId: 'e1-u1' });
        nodeAutopsy({ dir: e1Dir, now: new Date(now.getTime() + 90_000), policy: capsulePolicy, ports: e1Ports, runId: 'e1-u1' });
        const afterFail = readLedger({ dir: e1Dir }).goals[GOAL_ID];
        assert.equal(afterFail?.status, 'verified');
        assert.equal(afterFail?.attempts, 1);

        batchPhase = 'pr-open';
        activeHost = 'host-b';
        const secondPlace = nodePlace({
          dir: e1Dir,
          now: new Date(now.getTime() + 3_600_000),
          policy: capsulePolicy,
          ports: e1Ports,
          runId: 'e1-u1',
        });
        assert.equal(secondPlace.outcome, 'placed');
        assert.equal(readLedger({ dir: e1Dir }).goals[GOAL_ID]?.status, 'placed');

        nodeHarvest({ dir: e1Dir, now: new Date(now.getTime() + 3_660_000), policy: capsulePolicy, ports: e1Ports, runId: 'e1-u1' });
        const afterPr = readLedger({ dir: e1Dir }).goals[GOAL_ID];
        assert.equal(afterPr?.status, 'done');
        assert.equal(afterPr?.pr, 51619);

        ctx.recorder.event('fu-main-proof', {
          pendingVerifiedAt: pendingBatch?.missionVerifiedAt,
          verifiedAt: verifiedBatch?.missionVerifiedAt,
          mixCapsules: mixFacts.measures.capsules,
          corruptCapsules: corruptFacts.measures.capsules,
          rePlacedOutcome: secondPlace.outcome,
          harvestStatus: afterPr?.status,
          harvestPr: afterPr?.pr,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: 4,
          hints: 0,
          calls: 4,
          costUsd: 0,
          timeMs: 1,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error).replaceAll('\n', ' '), 'GOAL-FU-MAIN-B1C9AC82A2B3EA1814BC-PROOF failed');
      }
    },
  },
];
