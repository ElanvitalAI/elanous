// SUBAGENT-FLEET-SPOT-HOST — heartbeat, queue, and synthetic preemption.
import { proveSpotSubagent } from '../elan-organ/GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-SPOT-HOST',
  title: 'Spot hosts accept and execute subagent fleet goals with preemption requeue',
  async run(ctx) {
    const liveRun = await proveSpotSubagent('run', true);
    const preempt = await proveSpotSubagent('preempt', true);
    const missingDeps = await proveSpotSubagent('missing-deps', true);
    ctx.recorder.event('spot-subagent.live-run', liveRun);
    ctx.recorder.event('spot-subagent.preempt', preempt);
    ctx.recorder.event('spot-subagent.missing-deps', missingDeps);

    const sealedFailures = (() => {
      const cases = [
        { part: 'C1.1', event: liveRun, expected: 'fixture-spot ready with exactly 1 slot', expect: (v: typeof liveRun) => v.beats[0]?.host === 'fixture-spot' && v.beats[0]?.slots === 1 && v.beats[0]?.reason === 'ready' },
        { part: 'C1.2', event: liveRun, expected: 'one successful lease and completion by fixture-spot', expect: (v: typeof liveRun) => v.statuses.length > 0 && v.statuses.every(s => s === 200) && v.leased === 1 && v.runs.length === 1 && v.runs[0] === 'fixture-spot' && v.completed === true },
        { part: 'C1.3', event: preempt, expected: 'preempted job parked and moved without changing its envelope', expect: (v: typeof preempt) => v.parked === true && v.moved === true },
        { part: 'E1.1', event: preempt, expected: 'notice drains fixture-spot and requeues the job for replacement', expect: (v: typeof preempt) => v.statuses.length > 0 && v.statuses.every(s => s === 200) && v.aborted === true && v.parked === true && v.moved === true && v.staleRejected === true && v.completed === true && v.runs.length === 2 && v.runs[0] === 'fixture-spot' && v.runs[1] === 'fixture-replacement' && v.beats[1]?.reason === 'draining' && v.beats[1]?.slots === 0 && v.beats[1]?.lease === false },
        { part: 'E2.1', event: missingDeps, expected: 'missing-deps with zero slots and zero leases or runs', expect: (v: typeof missingDeps) => v.statuses.length > 0 && v.statuses.every(s => s === 200) && v.leased === 0 && v.completed === false && v.runs.length === 0 && v.eligibility.slots === 0 && v.eligibility.reason === 'missing-deps' },
        { part: 'U1.1', event: preempt, expected: 'synthetic preemption parks and moves the unchanged job', expect: (v: typeof preempt) => v.parked === true && v.moved === true },
      ];
      const checks = cases.map(row => row.expect(row.event));
      const failures = cases.flatMap((row, i) => checks[i] ? [] : [`${row.part}: expected ${row.expected}, observed ${JSON.stringify(row.event)}.`]);
      return failures;
    })();

    const cases = [
      { part: 'C1.1 heartbeat capacity', event: liveRun.beats[0]?.slots, expect: 1 },
      { part: 'C1.2 lease', event: liveRun.leased, expect: 1 },
      { part: 'C1.3 execution host', event: liveRun.runs, expect: ['fixture-spot'] },
      { part: 'C1.4 completed', event: liveRun.completed, expect: true },
      { part: 'C1.5 status', event: liveRun.statuses.length > 0 && liveRun.statuses.every(s => s === 200), expect: true },
      { part: 'E1.1 aborted', event: preempt.aborted, expect: true },
      { part: 'E1.2 parked', event: preempt.parked, expect: true },
      { part: 'E1.3 moved', event: preempt.moved, expect: true },
      { part: 'E1.4 stale rejected', event: preempt.staleRejected, expect: true },
      { part: 'E1.5 completed', event: preempt.completed, expect: true },
      { part: 'E1.6 execution hosts', event: preempt.runs, expect: ['fixture-spot', 'fixture-replacement'] },
      { part: 'E1.7 draining', event: { reason: preempt.beats[1]?.reason, slots: preempt.beats[1]?.slots, lease: preempt.beats[1]?.lease }, expect: { reason: 'draining', slots: 0, lease: false } },
      { part: 'E1.8 status', event: preempt.statuses.length > 0 && preempt.statuses.every(s => s === 200), expect: true },
      { part: 'E2.1 leased', event: missingDeps.leased, expect: 0 },
      { part: 'E2.2 completed', event: missingDeps.completed, expect: false },
      { part: 'E2.3 runs', event: missingDeps.runs, expect: [] },
      { part: 'E2.4 eligibility', event: { slots: missingDeps.eligibility.slots, reason: missingDeps.eligibility.reason }, expect: { slots: 0, reason: 'missing-deps' } },
      { part: 'E2.5 status', event: missingDeps.statuses.length > 0 && missingDeps.statuses.every(s => s === 200), expect: true },
    ];
    const failures = cases.filter(c => JSON.stringify(c.event) !== JSON.stringify(c.expect));
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length || sealedFailures.length ? 0 : 3, hints: 0,
      calls: liveRun.statuses.length + preempt.statuses.length + missingDeps.statuses.length });
    // U+2028 is a line separator preserved by SimKit's LF-only summary extraction.
    if (failures.length && sealedFailures.length) return simWorldFailure([...sealedFailures, ...failures.map(c => `${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.event)}`)].join('\u2028'));
    if (failures.length) return simWorldFailure(failures.map(c => `${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.event)}`).join('\u2028'));
    if (sealedFailures.length) return simWorldFailure(sealedFailures.join('\u2028'));
    return { ok: true };
  },
}];
