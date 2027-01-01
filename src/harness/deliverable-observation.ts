import { debug } from '../debug/log.js';
import {
  verifyDeployedPage,
  type DeployUnmeasuredCheck,
  type DeployVerifyDeps,
  type DeployVerifyFinding,
  type DeployVerifyResult,
} from './browser-verify.js';

export type DeliverableObservationTarget = {
  taskId: string;
  target: string;
  /** Stable content identity supplied by the real caller when preserving a non-URL deliverable. */
  fingerprint?: string;
};

export type DeliverableObservationDeps = {
  verify?: (target: string, deps?: Pick<DeployVerifyDeps, 'backend'>) => Promise<DeployVerifyResult>;
  backend?: DeployVerifyDeps['backend'];
};

export type UnmeasuredDeliverable =
  | {
    taskId: string;
    kind: 'deliverable-unobserved';
    reason: 'no-cdp' | 'verify-exception' | 'legacy-findings';
    error?: unknown;
  }
  | {
    taskId: string;
    kind: 'signal-unmeasured';
    reason: DeployUnmeasuredCheck;
  };

export type DeliverableObservationResult = {
  deployFindings: ReadonlyMap<string, {
    target: string;
    findings?: readonly DeployVerifyFinding[];
    fingerprint?: string;
  }>;
  unmeasured: readonly UnmeasuredDeliverable[];
};

/** The explicit parent-CASE deliverables and whether their measured observations survived a change. */
export type DeliverablePreservationResult = {
  prerequisiteDeliverables: readonly string[];
  unchanged: readonly string[];
  changed: readonly string[];
  unmeasured: readonly string[];
  preserved: boolean;
};

const findingSignature = (findings: readonly DeployVerifyFinding[] | undefined): string => JSON.stringify(
  (findings ?? []).map(({ kind, certainty, message }) => ({ kind, certainty, message })),
);

const taskIdsFor = (observation: DeliverableObservationResult): Set<string> => new Set([
  ...observation.deployFindings.keys(),
  ...observation.unmeasured.map(item => item.taskId),
]);

const isUnmeasured = (observation: DeliverableObservationResult, taskId: string): boolean =>
  observation.unmeasured.some(item => item.taskId === taskId);

/**
 * Compare two observations of the same parent CASE prerequisites.
 * Missing, newly added, changed, or unmeasured items are never reported as preserved.
 */
export function compareDeliverableObservations(
  before: DeliverableObservationResult,
  after: DeliverableObservationResult,
): DeliverablePreservationResult {
  const prerequisiteDeliverables = [...new Set([...taskIdsFor(before), ...taskIdsFor(after)])].sort();
  const unchanged: string[] = [];
  const changed: string[] = [];
  const unmeasured: string[] = [];

  for (const taskId of prerequisiteDeliverables) {
    const beforeEntry = before.deployFindings.get(taskId);
    const afterEntry = after.deployFindings.get(taskId);
    if (beforeEntry === undefined || afterEntry === undefined || isUnmeasured(before, taskId) || isUnmeasured(after, taskId)) {
      unmeasured.push(taskId);
      if (beforeEntry !== undefined && afterEntry !== undefined && !isUnmeasured(before, taskId) && !isUnmeasured(after, taskId)) changed.push(taskId);
      continue;
    }
    const same = beforeEntry.target === afterEntry.target
      && beforeEntry.fingerprint === afterEntry.fingerprint
      && findingSignature(beforeEntry.findings) === findingSignature(afterEntry.findings);
    (same ? unchanged : changed).push(taskId);
  }

  return {
    prerequisiteDeliverables,
    unchanged,
    changed,
    unmeasured,
    preserved: prerequisiteDeliverables.length > 0 && changed.length === 0 && unmeasured.length === 0,
  };
}

const observe = (event: string, data: Record<string, unknown>): void => {
  try { debug.log('harness.deliverable-observation', event, data); } catch { /* fail-soft */ }
};

export async function observeDeliverables(
  targets: readonly DeliverableObservationTarget[],
  deps: DeliverableObservationDeps = {},
): Promise<DeliverableObservationResult> {
  const verify = deps.verify ?? verifyDeployedPage;
  const deployFindings = new Map<string, { target: string; findings?: readonly DeployVerifyFinding[]; fingerprint?: string }>();
  const unmeasured: UnmeasuredDeliverable[] = [];

  for (const { taskId, target, fingerprint } of targets) {
    try {
      const result = await verify(target, { backend: deps.backend });
      if (result.skipped === 'no-cdp') {
        unmeasured.push({ taskId, kind: 'deliverable-unobserved', reason: 'no-cdp' });
        observe('unmeasured', { taskId, target, kind: 'deliverable-unobserved', reason: 'no-cdp' });
        continue;
      }
      const legacyFindingsUnmeasured = result.structuredFindings === undefined
        && (!result.ok || result.findings.length > 0);
      if (legacyFindingsUnmeasured) {
        unmeasured.push({ taskId, kind: 'deliverable-unobserved', reason: 'legacy-findings' });
        observe('unmeasured', { taskId, target, kind: 'deliverable-unobserved', reason: 'legacy-findings' });
        continue;
      }
      if (result.unmeasured?.length) {
        for (const reason of result.unmeasured) {
          unmeasured.push({ taskId, kind: 'signal-unmeasured', reason });
        }
        // Conservative: signal-unmeasured targets stay out of repair triage; src/harness/web-executor.test.ts fixes this contract.
        observe('measured', {
          taskId,
          target,
          findings: result.structuredFindings ?? [],
          unmeasured: result.unmeasured,
        });
        continue;
      }
      if (result.structuredFindings?.length) {
        deployFindings.set(taskId, { target, findings: result.structuredFindings, ...(fingerprint === undefined ? {} : { fingerprint }) });
      } else {
        deployFindings.set(taskId, { target, ...(fingerprint === undefined ? {} : { fingerprint }) });
      }
      observe('measured', {
        taskId,
        target,
        findings: result.structuredFindings ?? [],
        unmeasured: result.unmeasured ?? [],
      });
    } catch (error) {
      unmeasured.push({ taskId, kind: 'deliverable-unobserved', reason: 'verify-exception', error });
      observe('unmeasured', { taskId, target, kind: 'deliverable-unobserved', reason: 'verify-exception' });
    }
  }

  return { deployFindings, unmeasured };
}
