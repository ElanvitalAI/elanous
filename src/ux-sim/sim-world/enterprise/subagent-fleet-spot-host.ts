// SUBAGENT-FLEET-SPOT-HOST — Spot hosts accept and execute subagent fleet goals with preemption requeue
import { proveSpotSubagent } from '../elan-organ/GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-FLEET-SPOT-HOST',
    title: 'Spot hosts accept and execute subagent fleet goals with preemption requeue',
    async run(ctx) {
      const liveRun = await proveSpotSubagent('run');
      const preempt = await proveSpotSubagent('preempt');
      const missingDeps = await proveSpotSubagent('missing-deps');

      ctx.recorder.event('spot-subagent.live-run', liveRun);
      ctx.recorder.event('spot-subagent.preempt', preempt);
      ctx.recorder.event('spot-subagent.missing-deps', missingDeps);

      const checks = [
        // C1: live subagent run on Spot
        liveRun.statuses.length > 0 && liveRun.statuses.every(s => s === 200),
        liveRun.leased === 1,
        liveRun.beats[0]?.slots === 1,
        liveRun.runs.length === 1 && liveRun.runs[0] === 'fixture-spot',
        liveRun.completed === true,
        // E1: preemption notice -> drain, park without burning attempts, reassign, reject stale
        preempt.statuses.length > 0 && preempt.statuses.every(s => s === 200),
        preempt.aborted === true,
        preempt.parked === true,
        preempt.moved === true,
        preempt.staleRejected === true,
        preempt.completed === true,
        preempt.runs.length === 2 && preempt.runs[0] === 'fixture-spot' && preempt.runs[1] === 'fixture-replacement',
        preempt.beats[1]?.reason === 'draining' && preempt.beats[1]?.slots === 0 && preempt.beats[1]?.lease === false,
        // E2: spot without deps -> not eligible row
        missingDeps.statuses.length > 0 && missingDeps.statuses.every(s => s === 200),
        missingDeps.leased === 0,
        missingDeps.completed === false,
        missingDeps.runs.length === 0,
        missingDeps.eligibility.slots === 0 && missingDeps.eligibility.reason === 'missing-deps',
      ];

      ctx.recorder.event('simkit.metric', {
        tasks: 3,
        completed: checks.every(Boolean) ? 3 : 0,
        hints: 0,
        calls: liveRun.statuses.length + preempt.statuses.length + missingDeps.statuses.length,
      });

      if (!checks.every(Boolean)) {
        return simWorldFailure('spot-subagent-fleet-host', JSON.stringify({ checks, liveRun, preempt, missingDeps }));
      }
      return { ok: true };
    },
  },
];
