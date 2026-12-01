// MARKET-CORE-GOAL-TAB (0.4.9 P1): unit tests for one-line goal -> TA graph -> 5 completion
// deliverables, evidence cards, approval cards, and pilot (dry-run) mode.
import { describe, expect, test } from 'bun:test';
import {
  buildMemberGoalTabView,
  classifyGoalDeliverable,
  executeGoalTabRun,
  GOAL_DELIVERABLE_KINDS,
  planGoalTabRun,
  resolveGoalApproval,
} from './goal-tab.js';

describe('MARKET-CORE-GOAL-TAB (Member Space Goal Tab)', () => {
  test('plans and executes all 5 completion deliverable kinds with verified evidence cards', () => {
    expect(GOAL_DELIVERABLE_KINDS).toEqual(['pr', 'doc', 'research', 'ops-action', 'content']);
    expect(classifyGoalDeliverable('Fix flaky login retry bug and open PR')).toBe('pr');
    expect(classifyGoalDeliverable('Write onboarding guide documentation')).toBe('doc');
    expect(classifyGoalDeliverable('Compare vector database pricing benchmarks')).toBe('research');
    expect(classifyGoalDeliverable('Drain worker node and rotate ops keys')).toBe('ops-action');
    expect(classifyGoalDeliverable('Draft launch blog post announcement')).toBe('content');

    const runs = GOAL_DELIVERABLE_KINDS.map((deliverable, idx) => {
      const graph = planGoalTabRun({
        goalLine: `Deliver ${deliverable} milestone`,
        deliverable,
        runSeq: idx + 1,
      });
      return executeGoalTabRun(graph);
    });

    for (const run of runs) {
      expect(run.evidenceCard.verified).toBe(true);
      expect(run.evidenceCard.artifacts.length).not.toBe(0);
    }

    const view = buildMemberGoalTabView(runs);
    expect(view.tabId).toBe('goal');
    expect(view.completedCount).toBe(3); // pr, doc, research
    expect(view.pendingApprovalCount).toBe(2); // ops-action, content
  });

  test('gates ops-action and content behind approval cards (approved -> completed, rejected -> cancelled with 0 external effects)', () => {
    const opsGraph = planGoalTabRun({ goalLine: 'Restart staging cache cluster', deliverable: 'ops-action' });
    const paused = executeGoalTabRun(opsGraph);
    expect(paused.status).toBe('awaiting-approval');
    expect(paused.approvalCard?.decision).toBe('pending');
    expect(paused.externalEffectsExecuted).toBe(0);

    const approved = resolveGoalApproval(paused, { decision: 'approved', by: 'member-1' });
    expect(approved.status).toBe('completed');
    expect(approved.approvalCard?.decision).toBe('approved');
    expect(approved.externalEffectsExecuted).toBe(1);

    const contentGraph = planGoalTabRun({ goalLine: 'Publish release announcement post', deliverable: 'content' });
    const pausedContent = executeGoalTabRun(contentGraph);
    const rejected = resolveGoalApproval(pausedContent, { decision: 'rejected', by: 'member-1' });
    expect(rejected.status).toBe('cancelled');
    expect(rejected.externalEffectsExecuted).toBe(0);
  });

  test('pilot mode completes safely with 0 external effects and pilot badge on evidence card', () => {
    const pilotGraph = planGoalTabRun({
      goalLine: 'Scale production workers (pilot run)',
      deliverable: 'ops-action',
      pilot: true,
    });
    const run = executeGoalTabRun(pilotGraph);
    expect(run.status).toBe('completed');
    expect(run.evidenceCard.pilot).toBe(true);
    expect(run.externalEffectsExecuted).toBe(0);
  });
});
