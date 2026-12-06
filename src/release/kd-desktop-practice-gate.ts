import type {
  Evidence, PracticeGateEvidence, PracticeGateVerdict, PracticeRun, PracticeRunStatus, PracticeStep,
} from './kd-desktop-practice-contract.js';

const steps: readonly PracticeStep[] = ['install', 'sign-in', 'deliver'];
const classDay = Date.parse('2027-01-04T00:00:00+09:00');
const nextDay = Date.parse('2027-01-05T00:00:00+09:00');

function hasAttachment(evidence: Evidence): boolean {
  return Number.isFinite(evidence.at) && evidence.attachment.trim().length > 0;
}

function runStatus(run: PracticeRun): PracticeRunStatus {
  let previousTime = run.startedAt;
  if (!Number.isFinite(previousTime)) return 'incomplete';
  for (const [index, event] of run.events.entries()) {
    if (event.step !== steps[index] || !hasAttachment(event) || event.at < previousTime) return 'incomplete';
    if (event.outcome !== 'complete') {
      if (index !== run.events.length - 1) return 'incomplete';
      if (event.outcome === 'read-failure') return 'installation-failed';
      if (event.outcome === 'write-failure') return 'delivery-failed';
      return 'incomplete';
    }
    previousTime = event.at;
  }
  return run.events.length === steps.length ? 'delivered' : 'incomplete';
}

/** Evaluate a packet whose defect roster and attachment references were verified by the evidence collector. */
export function evaluatePracticeGate(input: PracticeGateEvidence): PracticeGateVerdict {
  const runs = input.runs.map(run => ({ pcId: run.pcId, status: runStatus(run) }));
  const problems: string[] = [];
  const firstRun = Math.min(...input.runs.map(run => run.startedAt));
  const defectIds = new Set(input.requiredDefectIds.map(id => id.trim()));
  if (defectIds.size !== 8 || defectIds.has('') ||
      ![...defectIds].every(id => input.greenDefects.some(record =>
        record.defectId === id && hasAttachment(record) && record.at < firstRun))) {
    problems.push('defects');
  }

  const shipment = input.shipment;
  if (!shipment || !hasAttachment(shipment) || !shipment.guide.trim() ||
      shipment.installer !== input.publishedInstaller ||
      !(classDay <= input.classStartsAt && input.classStartsAt < nextDay && shipment.at < input.classStartsAt)) {
    problems.push('shipment');
  }

  if (runs.length !== 3 || new Set(runs.map(run => run.pcId.trim())).size !== 3 ||
      !input.publishedInstaller.trim() || input.runs.some((run, index) =>
        !run.pcId.trim() || !run.blankWindows11 || !run.nonStaff || run.helpReceived ||
        run.installer !== input.publishedInstaller || runs[index]?.status !== 'delivered')) {
    problems.push('pcs');
  }

  return { ok: problems.length === 0, runs, problems };
}
