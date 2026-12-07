import type { SimWorldScenario } from '../types.js';

export type RetirementEvent =
  | { kind: 'pid-probe'; pid: number; state: 'absent' | 'present' | 'unknown' }
  | { kind: 'bootout' | 'archive'; unit: 'decision-watch'; rc: number }
  | { kind: 'health'; unit: 'auditor' | 'decision-bus'; healthy: boolean };

export interface RetirementEvidence {
  targetPids: readonly number[];
  events: readonly RetirementEvent[];
}

export function retirementGaps({ targetPids, events }: RetirementEvidence): string[] {
  const probes = new Map<number, string>();
  const receipts = new Map<string, number>();
  const health = new Map<string, boolean>();
  for (const event of events) {
    switch (event.kind) {
      case 'pid-probe':
        probes.set(event.pid, event.state);
        break;
      case 'health':
        health.set(event.unit, event.healthy);
        break;
      default:
        receipts.set(event.kind, event.rc);
    }
  }

  return [
    ...targetPids.filter((pid) => probes.get(pid) !== 'absent').map((pid) => `pid:${pid}`),
    ...['bootout', 'archive'].filter((kind) => receipts.get(kind) !== 0),
    ...['auditor', 'decision-bus'].filter((unit) => health.get(unit) !== true)
      .map((unit) => `health:${unit}`),
  ];
}

// The cell's PID roster is fixture data. Every observation below is synthetic.
const targetPids = [63580, 63576, 94188, 12891, 6682, 41245] as const;
const sweepPid = targetPids[5];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OCCAM-STALE-PROCS-RETIRE',
  title: 'Retirement requires exact PID absence, decision-watch receipts, and healthy replacements',
  async run(ctx) {
    const events: RetirementEvent[] = [
      ...targetPids.slice(0, 5).map((pid): RetirementEvent => ({ kind: 'pid-probe', pid, state: 'absent' })),
      { kind: 'pid-probe', pid: sweepPid, state: 'unknown' },
      { kind: 'bootout', unit: 'decision-watch', rc: 1 },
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
