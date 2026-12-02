// MARKET-CORE-GOAL-TAB (0.4.9 P1):
// PWA typed client and view helpers for Member Space Goal tab (/v1/space/goals).
// Paths come from the shared dependency-free leaf without `.js` (R-PWA3).

import type { DaemonClient } from './daemon-client';
import { SPACE_GOALS_PATH } from '../../../../src/nexus/api/rest-route-paths';
import {
  GOAL_DELIVERABLE_KINDS,
  type GoalApprovalCard,
  type GoalDeliverableKind,
  type GoalEvidenceCard,
  type GoalTabRun,
  type GoalTaGraph,
  type GoalTaNode,
  type MemberGoalTabView,
} from '../../../../src/market/goal-tab';

export {
  GOAL_DELIVERABLE_KINDS,
  type GoalApprovalCard,
  type GoalDeliverableKind,
  type GoalEvidenceCard,
  type GoalTabRun,
  type GoalTaGraph,
  type GoalTaNode,
  type MemberGoalTabView,
};

export interface SpaceGoalsResponse {
  readonly ok: boolean;
  readonly spaceId: string;
  readonly view: MemberGoalTabView;
  readonly run?: GoalTabRun;
}

export const DELIVERABLE_LABELS: Readonly<Record<GoalDeliverableKind, string>> = {
  pr: 'Code PR',
  doc: 'Doc Artifact',
  research: 'Research Report',
  'ops-action': 'Ops Action',
  content: 'Content Draft',
};

export async function fetchSpaceGoals(client: DaemonClient, spaceId: string): Promise<MemberGoalTabView> {
  const qs = new URLSearchParams({ spaceId }).toString();
  const res = await client.fetchJson<SpaceGoalsResponse>(`${SPACE_GOALS_PATH}?${qs}`);
  return res.view;
}

export async function createSpaceGoal(
  client: DaemonClient,
  input: {
    readonly spaceId: string;
    readonly goalLine: string;
    readonly deliverable?: GoalDeliverableKind;
    readonly pilot?: boolean;
  },
): Promise<{ readonly run?: GoalTabRun; readonly view: MemberGoalTabView }> {
  const res = await client.fetchJson<SpaceGoalsResponse>(SPACE_GOALS_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return { run: res.run, view: res.view };
}

export async function decideSpaceGoalApproval(
  client: DaemonClient,
  input: {
    readonly spaceId: string;
    readonly runId: string;
    readonly decision: 'approved' | 'rejected';
    readonly by?: string;
  },
): Promise<{ readonly run?: GoalTabRun; readonly view: MemberGoalTabView }> {
  const res = await client.fetchJson<SpaceGoalsResponse>(
    `${SPACE_GOALS_PATH}/${encodeURIComponent(input.runId)}/approval`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        spaceId: input.spaceId,
        decision: input.decision,
        ...(input.by ? { by: input.by } : {}),
      }),
    },
  );
  return { run: res.run, view: res.view };
}
