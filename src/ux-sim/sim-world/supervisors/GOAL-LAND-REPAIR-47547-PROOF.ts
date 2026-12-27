// GOAL-LAND-REPAIR-47547-PROOF — the landing contract scene of PR #47547 (SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE):
// runs the land scene itself (which runs the guardian scenario and the anchor checks) — the r2 core fixes
// (blank added lines excluded from the C1 multiset · guardian pack + green expectation restored) hold on the
// real refresh entrypoint at this head.
import { simWorldScenarios as land } from '../land/smart-merge-llm-no-push-on-own-change.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47547-PROOF',
  title: 'PR #47547: blank PR-added lines never block a kept LLM resolution · guardian registration green (runs land/SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE)',
  run: ctx => land[0]!.run(ctx),
}];
