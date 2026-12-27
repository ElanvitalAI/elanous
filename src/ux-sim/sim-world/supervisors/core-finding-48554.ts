// CORE-FINDING-48554 — Restrict runOne spot-host guard to child-harness code-capsule batches
// Drives runFleetBatch (shipped entry) on a spot host across seeds 1..3 (billing:spot tag, preemptible fact, spot- prefix)
// and verifies: (1) non-child-harness batches without a deliverable reach fleet.spawn with their target kind;
// (2) child-harness code capsules on a spot host are still refused before launch; (3) child-harness plain deliverables still launch.
import { isSpotHost } from '../../../kit/resource-facts/spot-host.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchBodyKinds, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const KINDS: BatchBodyKinds = { completions: ['report'], codeCompletions: [], deliverableCompletion: { memo: 'report' }, deliverables: { memo: true } };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-48554',
    title: 'Restrict runOne spot-host guard to child-harness code-capsule batches',
    async run(ctx) {
      const seed = ctx.seed;
      const spot = `sim-worker-${seed}`;
      const facts = seed === 1
        ? [{ host: spot, tags: ['billing:spot'] }]
        : seed === 2
          ? [{ host: spot, preemptible: true }]
          : [{ host: spot, preemptible: true, tags: ['billing:spot'] }];
      const spotHost = (h: string) => isSpotHost(h, facts);
      const nonTargetKind = seed === 1 ? 'subagent' : seed === 2 ? 'ta' : 'hand';
      const nonTargetGoal = seed === 2
        ? { id: 'work', goal: 'Run non-target batch', isolationTags: ['size:large'] as const }
        : { id: 'work', goal: 'Run non-target batch' };

      const runOnSpot = async (kind: string, goals: RunFleetBatchInput['goals']) => {
        const spawned: Array<{ host: string; target: string; goal: string | undefined }> = [];
        const fleet: RunFleetBatchInput['fleet'] = {
          async spawn(req) {
            spawned.push({ host: spot, target: req.target ?? '', goal: req.goal });
            return { ok: false, refused: 'fake: spawn reached', selection: null };
          },
          async collect() { throw new Error('never collected'); },
          async stop() { return { ok: true as const, detail: 'nothing live' }; },
        };
        const out = await runFleetBatch({
          goals,
          kind,
          host: { hostname: spot, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
          hqHost: 'hq-box',
          hqIdentity: 'other',
          byHost: {},
          policy: loadFleetBatchPolicy(),
          fleet,
          bodyKinds: KINDS,
          spotHost,
        });
        return { out, spawned };
      };

      // 1. Non-child-harness batch without a deliverable on a spot host must reach fleet.spawn
      const { out: nonTargetOut, spawned: nonTargetSpawned } = await runOnSpot(nonTargetKind, [nonTargetGoal]);
      ctx.recorder.event('non-target-spawn', { seed, spot, nonTargetKind, spawnedCount: nonTargetSpawned.length, state: nonTargetOut.envelopes[0]?.state });
      if (nonTargetSpawned.length !== 1 || nonTargetSpawned[0]!.host !== spot || nonTargetSpawned[0]!.target !== nonTargetKind || nonTargetSpawned[0]!.goal !== 'Run non-target batch') {
        return simWorldFailure(
          JSON.stringify({ seed, nonTargetKind, spawned: nonTargetSpawned, env: nonTargetOut.envelopes[0] }),
          `non-target kind ${nonTargetKind} without deliverable on spot ${spot} must reach fleet.spawn`,
        );
      }

      // 2. child-harness code-capsule without a deliverable on a spot host is still refused before launch
      const { out: codeOut, spawned: codeSpawned } = await runOnSpot('child-harness', [{ id: 'impl', goal: 'Implement the cell' }]);
      ctx.recorder.event('child-harness-code-refused', { seed, spot, spawnedCount: codeSpawned.length, state: codeOut.envelopes[0]?.state });
      if (codeOut.envelopes[0]?.state !== 'refused' || !codeOut.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST') || codeSpawned.length !== 0) {
        return simWorldFailure(
          JSON.stringify({ seed, spawned: codeSpawned, env: codeOut.envelopes[0] }),
          'child-harness code capsule on spot must still be refused before spawn',
        );
      }

      // 3. child-harness with a plain deliverable on a spot host still reaches fleet.spawn
      const { out: plainOut, spawned: plainSpawned } = await runOnSpot('child-harness', [{ id: 'memo', goal: 'Write the memo', deliverable: 'memo' }]);
      ctx.recorder.event('child-harness-plain-spawn', { seed, spot, spawnedCount: plainSpawned.length, state: plainOut.envelopes[0]?.state });
      if (plainSpawned.length !== 1 || plainSpawned[0]!.target !== 'child-harness' || plainSpawned[0]!.goal !== 'Write the memo') {
        return simWorldFailure(
          JSON.stringify({ seed, spawned: plainSpawned, env: plainOut.envelopes[0] }),
          'child-harness plain deliverable on spot must still reach fleet.spawn',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
