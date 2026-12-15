import type { HerdrRunResult, HerdrRunner } from './herdr-agent-report.js';

const PRUNE_TIMEOUT_MS = 300;

/** Best-effort removal of a prior custom agent left behind in this pane. */
export function pruneStaleHerdrAgent(
  paneId: string,
  seq: string,
  run: HerdrRunner,
): HerdrRunResult {
  const result = run([
    'pane', 'release-agent', paneId,
    '--source', 'custom:elanous', '--agent', 'elanous', '--seq', seq,
  ], { sync: true, timeoutMs: PRUNE_TIMEOUT_MS });
  if (result instanceof Promise) throw new Error('startup prune requires a synchronous herdr runner');
  return result;
}

export type RetirementEvent =
  | { kind: 'pid-probe'; pid: number; state: 'absent' | 'present' | 'unknown' }
  | { kind: 'bootout' | 'archive'; unit: string; rc: number }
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
      case 'bootout':
      case 'archive':
        if (event.unit === 'decision-watch') receipts.set(event.kind, event.rc);
        break;
    }
  }

  return [
    ...targetPids.filter((pid) => probes.get(pid) !== 'absent').map((pid) => `pid:${pid}`),
    ...['bootout', 'archive'].filter((kind) => receipts.get(kind) !== 0),
    ...['auditor', 'decision-bus'].filter((unit) => health.get(unit) !== true)
      .map((unit) => `health:${unit}`),
  ];
}
