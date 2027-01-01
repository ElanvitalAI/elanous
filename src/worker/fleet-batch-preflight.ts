import { contractRowDevice, contractSceneNames } from '../kit/goal-contract/door-address.js';
import { simWorldNames, simWorldScenes } from '../kit/requirement-judge/sim-evidence-scenes.js';
// Shared launch admission: the conductor and worker judge the same serialized goal.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeRoot } from '../instance/cli-bin.js';
import { contractFromGoal } from '../kit/goal-contract/index.js';
import { loadRepairCellPolicy, repairCellPolicyPath } from '../land-graph/repair-cell.js';
import { testFileGap } from '../kit/goal-contract/test-file-gap.js';
import { lintStage, loadPrinciplesPolicy, principleFindingLine, principlesPolicyPath } from '../kit/principles-lint/index.js';
import { hostPlacement } from '../llm/brain-relay/body-door.js';
import { placeBatch, type BatchGoal, type BatchHost, type FleetBatchPolicy } from './fleet-batch.js';
import { decideBatchDispatch } from './fleet-batch-run-record.js';

export function preflightBatchGoal(goal: Omit<BatchGoal, 'contract'> & { contract?: unknown }, repoRoot: string, now = new Date(), policy = loadPrinciplesPolicy(), mainRef?: string) {
  // A repair works on a pull request that is open already: its tests are there, and the files its text names are where it conflicts, not
  // what its scene must import (12-24: #52312's scene was on main and imported none of the three files in conflict).
  const repairs = new RegExp(`^${loadRepairCellPolicy().cell.idPrefix}\\d+(?:-\\d+)*$`).test(goal.id ?? '');
  const parsed = contractFromGoal(goal);
  let contract = parsed;
  if ('value' in parsed) {
    try {
      const cell = goal.cellId ?? goal.id;
      const addressed = contractRowDevice(parsed.value);
      const named = cell ? contractSceneNames(addressed, cell, simWorldScenes, simWorldNames()) : addressed;
      contract = { ...parsed, value: contractRowDevice(named) };
    } catch (e) { contract = { error: e instanceof Error ? e.message : String(e) }; }
  }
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

/** GOAL-CHECKED-ONCE (12-28): the goals a check let through, each under the whole input of that check: the goal with its text, files and contract,
 *  the commit it starts from, the rules in force and the day (an exception to a rule ends on a day). The same input is not checked again for the
 *  next server. A refusal is never kept, and neither is a goal whose files are read from a folder that can change (no commit = no name). */
export function passedPreflights(rulesOf: () => string = preflightRules) {
  const passed = new Set<string>();
  const name = (goal: unknown, commit: string, now: Date): string =>
    createHash('sha256').update(JSON.stringify([goal, commit, now.toISOString().slice(0, 10), rulesOf()])).digest('hex');
  return {
    has: (goal: unknown, commit: string | undefined, now = new Date()): boolean => !!commit && passed.has(name(goal, commit, now)),
    add: (goal: unknown, commit: string | undefined, now = new Date()): void => {
      if (!commit) return;
      if (passed.size >= PASSES_KEPT) passed.clear();
      passed.add(name(goal, commit, now));
    },
  };
}
const PASSES_KEPT = 5_000; // not-policy: memory of one process; a goal that fell out is checked again
/** The words of every rule file the check reads. */
const preflightRules = (): string => [principlesPolicyPath(), join(runtimeRoot(), 'graphs/policies/goal-contract.yaml'), repairCellPolicyPath()]
  .map(path => readFileSync(path, 'utf8')).join('\0');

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
