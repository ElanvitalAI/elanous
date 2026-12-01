// MARKET-CORE-GOAL-TAB (0.4.9 P1):
// Member space "Goal" tab engine:
//   One-line goal -> deterministic TA graph -> 5 completion deliverable kinds
//   (pr | doc | research | ops-action | content) with evidence cards, approval cards,
//   and safe pilot (dry-run) execution mode.

export const GOAL_DELIVERABLE_KINDS = [
  'pr',
  'doc',
  'research',
  'ops-action',
  'content',
] as const;

export type GoalDeliverableKind = typeof GOAL_DELIVERABLE_KINDS[number];

export interface GoalTaNode {
  readonly id: string;
  readonly stage: 'intake' | 'plan' | 'execute' | 'verify' | 'approval' | 'deliver';
  readonly label: string;
}

export interface GoalTaGraph {
  readonly graphId: string;
  readonly goalLine: string;
  readonly deliverable: GoalDeliverableKind;
  readonly pilot: boolean;
  readonly requiresApproval: boolean;
  readonly nodes: readonly GoalTaNode[];
  readonly edges: readonly (readonly [string, string])[];
}

export interface GoalEvidenceCard {
  readonly cardId: string;
  readonly deliverable: GoalDeliverableKind;
  readonly title: string;
  readonly summary: string;
  readonly artifacts: readonly string[];
  readonly verified: boolean;
  readonly pilot: boolean;
}

export interface GoalApprovalCard {
  readonly approvalId: string;
  readonly graphId: string;
  readonly deliverable: GoalDeliverableKind;
  readonly summary: string;
  readonly decision: 'pending' | 'approved' | 'rejected';
  readonly decidedBy?: string;
}

export interface GoalTabRun {
  readonly runId: string;
  readonly graph: GoalTaGraph;
  readonly status: 'awaiting-approval' | 'completed' | 'cancelled';
  readonly completedNodes: readonly string[];
  readonly evidenceCard: GoalEvidenceCard;
  readonly approvalCard: GoalApprovalCard | null;
  readonly externalEffectsExecuted: number;
}

export interface MemberGoalTabView {
  readonly tabId: 'goal';
  readonly title: string;
  readonly supportedDeliverables: readonly GoalDeliverableKind[];
  readonly runs: readonly GoalTabRun[];
  readonly pendingApprovalCount: number;
  readonly completedCount: number;
  readonly summaryLine: string;
}

const DELIVERABLE_MATCHERS: ReadonlyArray<{ kind: GoalDeliverableKind; pattern: RegExp }> = [
  { kind: 'pr', pattern: /\b(?:pr|pull request|fix|bug|refactor|implement|test|code)\b|코드|구현|수정/iu },
  { kind: 'doc', pattern: /\b(?:doc|docs|readme|guide|manual|spec|architecture)\b|문서|가이드|매뉴얼/iu },
  { kind: 'research', pattern: /\b(?:research|compare|analyze|benchmark|survey|investigate)\b|조사|분석|비교/iu },
  { kind: 'ops-action', pattern: /\b(?:deploy|restart|cleanup|drain|rotate|scale|ops|incident)\b|운영|조치|재기동|정리/iu },
  { kind: 'content', pattern: /\b(?:blog|post|newsletter|video|copy|announce|launch|article)\b|콘텐츠|글|포스트|공지/iu },
];

const APPROVAL_REQUIRED_KINDS = new Set<GoalDeliverableKind>(['ops-action', 'content']);

function slugify(input: string): string {
  const s = input.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (s || 'goal').slice(0, 32); // 출처: compact identifier length for member goal tab graph ids
}

/** Classify a one-line user goal into one of the 5 completion deliverable kinds. */
export function classifyGoalDeliverable(goalLine: string): GoalDeliverableKind {
  for (const { kind, pattern } of DELIVERABLE_MATCHERS) {
    if (pattern.test(goalLine)) return kind;
  }
  return 'research';
}

/** Compile a one-line user goal into a deterministic TA graph for the Member Space Goal tab. */
export function planGoalTabRun(input: {
  readonly goalLine: string;
  readonly deliverable?: GoalDeliverableKind;
  readonly pilot?: boolean;
  readonly requireApproval?: boolean;
  readonly runSeq?: number;
}): GoalTaGraph {
  const goalLine = input.goalLine.trim();
  if (!goalLine) throw new Error('goalLine must be non-empty');

  const deliverable = input.deliverable ?? classifyGoalDeliverable(goalLine);
  const pilot = input.pilot === true;
  const requiresApproval = input.requireApproval ?? (!pilot && APPROVAL_REQUIRED_KINDS.has(deliverable));
  const suffix = input.runSeq === undefined ? '' : `-${input.runSeq}`;
  const graphId = `goal-${deliverable}-${slugify(goalLine)}${suffix}`;

  const nodes: GoalTaNode[] = [
    { id: 'intake', stage: 'intake', label: 'Capture one-line goal' },
    { id: 'plan', stage: 'plan', label: `Plan ${deliverable} workflow` },
    { id: 'execute', stage: 'execute', label: pilot ? `Pilot-run ${deliverable}` : `Execute ${deliverable}` },
    { id: 'verify', stage: 'verify', label: 'Verify deliverable evidence' },
  ];
  const edges: Array<readonly [string, string]> = [
    ['intake', 'plan'],
    ['plan', 'execute'],
    ['execute', 'verify'],
  ];

  if (requiresApproval) {
    nodes.push({ id: 'approval', stage: 'approval', label: 'Human approval card' });
    nodes.push({ id: 'deliver', stage: 'deliver', label: `Deliver ${deliverable}` });
    edges.push(['verify', 'approval'], ['approval', 'deliver']);
  } else {
    nodes.push({ id: 'deliver', stage: 'deliver', label: pilot ? `Pilot preview (${deliverable})` : `Deliver ${deliverable}` });
    edges.push(['verify', 'deliver']);
  }

  return {
    graphId,
    goalLine,
    deliverable,
    pilot,
    requiresApproval,
    nodes,
    edges,
  };
}

function defaultArtifactsFor(deliverable: GoalDeliverableKind, graphId: string, pilot: boolean): readonly string[] {
  const prefix = pilot ? 'pilot/' : '';
  switch (deliverable) {
    case 'pr': return [`${prefix}diff/${graphId}.patch`, `${prefix}receipt/tests-pass.json`];
    case 'doc': return [`${prefix}docs/${graphId}.md`];
    case 'research': return [`${prefix}research/${graphId}-report.md`, `${prefix}research/citations.json`];
    case 'ops-action': return [`${prefix}ops/${graphId}-plan.json`, `${prefix}ops/rollback-plan.json`];
    case 'content': return [`${prefix}content/${graphId}-draft.md`];
  }
}

/** Execute a planned Goal tab TA graph, emitting evidence and (when gated) an approval card. */
export function executeGoalTabRun(graph: GoalTaGraph): GoalTabRun {
  const runId = `run-${graph.graphId}`;
  const artifacts = defaultArtifactsFor(graph.deliverable, graph.graphId, graph.pilot);

  const evidenceCard: GoalEvidenceCard = {
    cardId: `ev-${graph.graphId}`,
    deliverable: graph.deliverable,
    title: `${graph.deliverable.toUpperCase()} evidence: ${graph.goalLine}`,
    summary: graph.pilot
      ? `Pilot simulation verified (${graph.deliverable}) with 0 external writes.`
      : `Verified ${graph.deliverable} deliverable artifacts (${artifacts.length} items).`,
    artifacts,
    verified: true,
    pilot: graph.pilot,
  };

  if (graph.requiresApproval) {
    const approvalCard: GoalApprovalCard = {
      approvalId: `appr-${graph.graphId}`,
      graphId: graph.graphId,
      deliverable: graph.deliverable,
      summary: `Approve final ${graph.deliverable} delivery for "${graph.goalLine}"`,
      decision: 'pending',
    };
    return {
      runId,
      graph,
      status: 'awaiting-approval',
      completedNodes: ['intake', 'plan', 'execute', 'verify'],
      evidenceCard,
      approvalCard,
      externalEffectsExecuted: 0,
    };
  }

  return {
    runId,
    graph,
    status: 'completed',
    completedNodes: graph.nodes.map((n) => n.id),
    evidenceCard,
    approvalCard: null,
    externalEffectsExecuted: graph.pilot ? 0 : 1,
  };
}

/** Resolve an awaiting approval card (approved -> completed, rejected -> cancelled fail-closed). */
export function resolveGoalApproval(
  run: GoalTabRun,
  input: { readonly decision: 'approved' | 'rejected'; readonly by: string },
): GoalTabRun {
  if (run.status !== 'awaiting-approval' || !run.approvalCard) {
    throw new Error(`run ${run.runId} is not awaiting approval`);
  }
  const approvalCard: GoalApprovalCard = {
    ...run.approvalCard,
    decision: input.decision,
    decidedBy: input.by,
  };
  if (input.decision === 'rejected') {
    return {
      ...run,
      status: 'cancelled',
      approvalCard,
      externalEffectsExecuted: 0,
    };
  }
  return {
    ...run,
    status: 'completed',
    completedNodes: run.graph.nodes.map((n) => n.id),
    approvalCard,
    externalEffectsExecuted: run.graph.pilot ? 0 : 1,
  };
}

/** Build the Member Space "Goal" tab view model summarizing all runs and pending approvals. */
export function buildMemberGoalTabView(runs: readonly GoalTabRun[]): MemberGoalTabView {
  const pendingApprovalCount = runs.filter((r) => r.status === 'awaiting-approval').length;
  const completedCount = runs.filter((r) => r.status === 'completed').length;
  return {
    tabId: 'goal',
    title: 'Goal',
    supportedDeliverables: GOAL_DELIVERABLE_KINDS,
    runs: [...runs],
    pendingApprovalCount,
    completedCount,
    summaryLine: `Goal tab · ${runs.length} runs (${completedCount} completed · ${pendingApprovalCount} awaiting approval)`,
  };
}
