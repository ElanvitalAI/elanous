import type { SimWorldScenario } from '../types.js';
import { retirementGaps, type RetirementEvent } from '../../../pty-shell/herdr-prune-stale.js';
import { retirementPolicy } from '../../../pty-shell/occam-retirement-check.js';

export { retirementGaps, type RetirementEvidence } from '../../../pty-shell/herdr-prune-stale.js';

const { pids, sweepPid } = retirementPolicy;
const targetPids = [...pids, sweepPid];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OCCAM-STALE-PROCS-RETIRE',
  title: 'Retirement requires exact PID absence, decision-watch receipts, and healthy replacements',
  async run(ctx) {
    const events: RetirementEvent[] = [
      ...pids.map((pid): RetirementEvent => ({ kind: 'pid-probe', pid, state: 'absent' })),
      { kind: 'pid-probe', pid: sweepPid, state: 'unknown' },
      { kind: 'bootout', unit: 'decision-watch', rc: 1 },
      { kind: 'archive', unit: 'unrelated', rc: 0 },
      { kind: 'health', unit: 'auditor', healthy: true },
    ];
    const before = retirementGaps({ targetPids, events });
    ctx.recorder.event('retirement:pending', { synthetic: true, gaps: before });
    const expected = [`pid:${sweepPid}`, 'bootout', 'archive', 'health:decision-bus'];
    if (JSON.stringify(before) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'Incomplete evidence must remain pending', diff: JSON.stringify(before) };
    }

    events.push(
      { kind: 'bootout', unit: 'decision-watch', rc: 0 },
      { kind: 'archive', unit: 'decision-watch', rc: 0 },
      { kind: 'pid-probe', pid: sweepPid, state: 'absent' },
      { kind: 'health', unit: 'decision-bus', healthy: true },
    );
    const after = retirementGaps({ targetPids, events });
    ctx.recorder.event('retirement:checked', { synthetic: true, events, gaps: after });
    return after.length === 0
      ? { ok: true }
      : { ok: false, reason: 'Retirement evidence incomplete', diff: JSON.stringify(after) };
  },
}];
