import { windowsPilotSteps, type PilotCase, type PilotEvent, type PilotReceipt, type PilotRun, type PilotStep } from './windows-pilot-contract.js';

const cases: readonly PilotCase[] = ['onboarding', 'installer-read', 'practice-write', 'restart'];
const outcomes: readonly PilotEvent['outcome'][] = ['complete', 'read-failed', 'write-failed', 'interrupted', 'resumed'];
const limitMs = 15 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isEvent(value: unknown): value is PilotEvent {
  return isRecord(value) && windowsPilotSteps.includes(value.step as PilotStep)
    && outcomes.includes(value.outcome as PilotEvent['outcome'])
    && isTimestamp(value.atMs) && hasText(value.evidence);
}

function isRun(value: unknown): value is PilotRun {
  return isRecord(value) && hasText(value.pcId) && value.pcId.trim() === value.pcId
    && typeof value.zeroBase === 'boolean' && typeof value.nonDeveloper === 'boolean'
    && isTimestamp(value.startedAtMs) && cases.includes(value.case as PilotCase)
    && Array.isArray(value.events) && value.events.every(isEvent);
}

function assessRun(run: PilotRun): PilotReceipt['runs'][number] {
  const events: PilotEvent[] = run.events.map(({ step, outcome, atMs, evidence }) => ({ step, outcome, atMs, evidence }));
  const { pcId, zeroBase, nonDeveloper, case: scenario, startedAtMs } = run;
  const elapsedMs = Math.max(0, (events.at(-1)?.atMs ?? startedAtMs) - startedAtMs);
  let next = 0;
  let faultSeen = false;
  let stopped = false;
  let restart: 'interrupted' | 'resumed' | undefined;
  let previous = startedAtMs;
  let issue: string | undefined;

  for (const { step, outcome, atMs } of events) {
    if (stopped || step !== windowsPilotSteps[next] || atMs < previous) {
      issue = `Unexpected ${step}/${outcome} at event time ${atMs}`;
      break;
    }
    previous = atMs;
    if (outcome === 'complete' && restart !== 'interrupted') {
      next++;
      restart = undefined;
    } else if (scenario === 'restart' && outcome === 'interrupted' && !faultSeen) {
      faultSeen = true;
      restart = 'interrupted';
    } else if (scenario === 'restart' && outcome === 'resumed' && restart === 'interrupted') {
      restart = 'resumed';
    } else if ((scenario === 'installer-read' && step === 'install' && outcome === 'read-failed')
      || (scenario === 'practice-write' && next >= 4 && outcome === 'write-failed')) {
      faultSeen = true;
      stopped = true;
    } else {
      issue = `Unexpected outcome ${outcome} at ${step}`;
      break;
    }
  }

  const complete = !issue && next === windowsPilotSteps.length;
  if (!issue && scenario !== 'onboarding' && !faultSeen) issue = `Missing ${scenario} injection`;
  if (!issue && !complete && !stopped) issue = `Incomplete at ${windowsPilotSteps[next]}`;
  if (!issue && scenario === 'onboarding') {
    if (!zeroBase || !nonDeveloper) issue = 'Requires a zero-base PC and a non-developer participant';
    else if (elapsedMs > limitMs) issue = 'Onboarding exceeded 15 minutes';
  }
  return { pcId, zeroBase, nonDeveloper, case: scenario, startedAtMs, events, elapsedMs, complete, issue };
}

export function evaluateWindowsPilot(input: unknown): PilotReceipt {
  const issues: string[] = [];
  const runs: PilotReceipt['runs'] = [];
  if (!Array.isArray(input)) issues.push('Expected a JSON array of pilot runs');
  else input.forEach((run, index) => {
    if (isRun(run)) runs.push(assessRun(run));
    else issues.push(`Malformed run at index ${index}`);
  });

  const onboarding = runs.filter(run => run.case === 'onboarding');
  const pcIds = new Set(onboarding.map(run => run.pcId.toLowerCase()));
  if (onboarding.length !== 3 || pcIds.size !== 3) issues.push('Expected three distinct onboarding PCs');
  for (const scenario of cases.slice(1)) {
    if (!runs.some(run => run.case === scenario)) issues.push(`Missing ${scenario} run`);
  }
  for (const run of runs) {
    if (!pcIds.has(run.pcId.toLowerCase())) issues.push(`${run.pcId}: PC is outside the pilot`);
    if (run.issue) issues.push(`${run.pcId}/${run.case}: ${run.issue}`);
  }

  const passed = issues.length === 0;
  return {
    decisionDate: '2026-12-26', verdict: passed ? 'PASS' : 'FAIL',
    proceedWith: passed ? 'Elanous' : 'Codex Desktop', issues, runs,
  };
}
