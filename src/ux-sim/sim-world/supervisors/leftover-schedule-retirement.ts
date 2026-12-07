import { loadRetirementTargets, verifyLeftoverScheduleRetirement, type ApprovedRetirementCoverage, type RetirementEvidence, type ScheduleEvidenceRow } from '../../../loops/leftover-schedule-retirement.js';
import type { SimWorldScenario } from '../types.js';

const launchd = loadRetirementTargets().filter(target => target.source === 'launchd');
const rows: ScheduleEvidenceRow[] = [
  { scope: 'sim-desktop-a', source: 'launchd', id: `org.example.${launchd[0]!.id}` },
  { scope: 'sim-desktop-b', source: 'launchd', id: `org.example.${launchd[1]!.id}` },
  ...Array.from({ length: 4 }, (_, index): ScheduleEvidenceRow =>
    ({ scope: 'sim-cron', source: 'crontab', id: `cron-${index}`, command: 'demo-live-smoke-qr.sh' })),
  { scope: 'sim-cron', source: 'crontab', id: 'collector', command: 'fed-chatlog-collect-1126.sh' },
  { scope: 'sim-reservations', source: 'reservation', id: 'res.claude-parent-a196' },
];

export function approvedRetirementCoverage(): ApprovedRetirementCoverage {
  const scopes = [rows[0]!, rows[1]!, rows[2]!, rows[7]!].map(({ scope, source }) => ({ scope, source }));
  scopes.push({ scope: 'sim-trigger-registry', source: 'trigger' });
  return { decisionRef: 'sim-decision', scopes };
}

export function retirementEvidence(): RetirementEvidence {
  const { decisionRef, scopes: coverage } = approvedRetirementCoverage();
  return {
    approval: { approvedBy: 'OP', decisionRef, at: '2026-12-07T00:01:00Z' },
    before: { at: '2026-12-07T00:00:00Z', coverage, rows },
    receipts: rows.map(({ scope, source, id }) =>
      ({ scope, source, id, decisionRef, at: '2026-12-07T00:02:00Z', rc: 0 })),
    after: { at: '2026-12-07T00:03:00Z', coverage, rows: [] },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHED-LEFTOVER-RETIRE-1129',
  title: 'Approved retirement receipts followed by zero leftover schedules in the time map',
  async run({ recorder }) {
    const evidence = retirementEvidence();
    const scopes = approvedRetirementCoverage();
    const pending = verifyLeftoverScheduleRetirement({ ...evidence, approval: undefined, receipts: [] }, scopes);
    const incomplete = verifyLeftoverScheduleRetirement({
      ...evidence,
      receipts: evidence.receipts.map((receipt, index) => index === 0 ? { ...receipt, rc: 1 } : receipt),
      after: { ...evidence.after, rows: evidence.before.rows.slice(0, 1) },
    }, scopes);
    const incompleteCoverage = evidence.before.coverage.filter(scope => scope.source !== 'trigger');
    const unmeasured = verifyLeftoverScheduleRetirement({
      ...evidence,
      before: { ...evidence.before, coverage: incompleteCoverage },
      after: { ...evidence.after, coverage: incompleteCoverage },
    }, scopes);
    recorder.event('retirement-approved', evidence.approval);
    for (const receipt of evidence.receipts) recorder.event('schedule-removal-receipt', receipt);
    const verified = verifyLeftoverScheduleRetirement(evidence, scopes);
    recorder.event('schedule-time-map-remeasured', { ...verified, at: evidence.after.at });
    if (!pending.ok && !incomplete.ok && incomplete.remaining.length === 1 && !unmeasured.ok && verified.ok) return { ok: true };
    return { ok: false, diff: JSON.stringify({ pending, incomplete, unmeasured, verified }) };
  },
}];
