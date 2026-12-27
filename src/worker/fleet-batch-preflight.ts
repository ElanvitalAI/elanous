// Shared launch admission: the conductor and worker judge the same serialized goal.
import { contractFromGoal } from '../kit/goal-contract/index.js';
import { loadRepairCellPolicy } from '../land-graph/repair-cell.js';
import { testFileGap } from '../kit/goal-contract/test-file-gap.js';
import { lintStage, loadPrinciplesPolicy, principleFindingLine } from '../kit/principles-lint/index.js';
import { hostPlacement } from '../llm/brain-relay/body-door.js';
import { placeBatch, type BatchGoal, type BatchHost, type FleetBatchPolicy } from './fleet-batch.js';
import { decideBatchDispatch } from './fleet-batch-run-record.js';

export function preflightBatchGoal(goal: Omit<BatchGoal, 'contract'> & { contract?: unknown }, repoRoot: string, now = new Date(), policy = loadPrinciplesPolicy(), mainRef?: string) {
  // A repair works on a pull request that is open already: its tests are there, and the files its text names are where it conflicts, not
  // what its scene must import (12-24: #52312's scene was on main and imported none of the three files in conflict).
  const repairs = new RegExp(`^${loadRepairCellPolicy().cell.idPrefix}\\d+$`).test(goal.id ?? '');
  const contract = contractFromGoal(goal);
  const lint = lintStage('launch', { subject: 'goal', id: goal.id ?? '', evidenceTags: [], contract,
    goalText: goal.goal, targetPaths: repairs ? [] : goal.files, repoRoot, ...(mainRef ? { mainRef } : {}) }, policy, { now });
  const refused = lint.findings.filter(f => f.level === 'refuse');
  let error = lint.policyProblems.length ? lint.lines.join('\n') : refused.length ? refused.map(principleFindingLine).join('\n')
    : 'error' in contract ? contract.error : null;
  if (!error && !goal.deliverable && !goal.verb && !repairs) {
    const gap = testFileGap(goal.goal, goal.files ?? []);
    if (gap) error = `goal lint (test-file): ${gap}`;
  }
  const warnings = lint.findings.filter(f => f.level === 'warn').map(principleFindingLine);
  return { contract, error, warnings };
}

/** World facts describe the target, never the conductor process. Reuse the worker's dispatch and placement decisions. */
export function preflightBatchPlacement(host: BatchHost, facts: { hosts: readonly { host: string }[] }, hqs: string[],
  policy: FleetBatchPolicy, env: Readonly<Record<string, string | undefined>> = {}) {
  const where = hostPlacement(() => facts, () => hqs, () => host.hostname);
  const identity = { hqIdentity: where.onHq === null ? 'unknown' as const : where.onHq ? 'hq' as const : 'other' as const };
  const dispatch = decideBatchDispatch(identity, env);
  const placement = placeBatch({ host, hqHost: hqs[0] ?? null, hqIdentity: dispatch.identity.hqIdentity, byHost: {}, policy });
  return placement.mode === 'local' ? null : placement.reason ?? 'batch-refused';
}

/** Only use for an explicit refusal or a batch that died before producing envelopes. */
export function capsulePreflightClass(summary: string): string | null {
  if (/HQ identity unknown|refuse_local_on_hq|is the HQ host/.test(summary)) return 'hq-identity';
  if (/principles-lint|core-edge-proof/.test(summary)) return 'launch-contract-refused';
  if (/goal lint|code goal declares no/.test(summary)) return 'goal-lint';
  if (/batch-refused/.test(summary)) return 'batch-refused';
  return null;
}
