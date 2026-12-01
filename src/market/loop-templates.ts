// MARKET-CORE-LOOP-TEMPLATES (0.4.9 P1):
// Three consumer-ready loop agent templates:
//   1. LLM Cost Guardian (`llm-cost-guardian`)
//   2. Repo Quality Gatekeeper (`repo-quality-gatekeeper`)
//   3. Task Butler (`task-butler`)
// Each template provides channel conversation handling, structured KPI cards, and strict 4-pillar
// product security defaults enforced fail-closed.

export type LoopTemplateId = 'llm-cost-guardian' | 'repo-quality-gatekeeper' | 'task-butler';

export interface StrictSecurityFour {
  /** 1. Secret & PII redaction on all logs, cards, and channel outputs. */
  readonly secretRedaction: 'strict';
  /** 2. Network egress restricted to explicit allowlisted endpoints only. */
  readonly egressPolicy: 'allowlist-only';
  /** 3. Human approval required before external sends or destructive actions. */
  readonly approvalGate: 'destructive-and-external';
  /** 4. Least-privilege workspace isolation with read-only default posture. */
  readonly workspaceIsolation: 'scoped-readonly-first';
}

export interface TemplateKpiMetric {
  readonly name: string;
  readonly label: string;
  readonly unit: string;
  readonly direction: 'at_most' | 'at_least';
  readonly target: number;
}

export interface LoopAgentTemplate {
  readonly id: LoopTemplateId;
  readonly name: string;
  readonly displayNameKo: string;
  readonly summary: string;
  readonly channels: readonly ('chat' | 'telegram' | 'slack' | 'pwa')[];
  readonly kpi: TemplateKpiMetric;
  readonly security: StrictSecurityFour;
  readonly samplePrompts: readonly string[];
  readonly actions: readonly string[];
}

export interface TemplateKpiCard {
  readonly templateId: LoopTemplateId;
  readonly title: string;
  readonly metricLabel: string;
  readonly observed: number;
  readonly target: number;
  readonly unit: string;
  readonly status: 'healthy' | 'attention';
  readonly securityBadge: 'strict-4/4';
  readonly summaryLine: string;
}

export interface ChannelChatReply {
  readonly templateId: LoopTemplateId;
  readonly channel: string;
  readonly reply: string;
  readonly requiresApproval: boolean;
  readonly kpiCard: TemplateKpiCard;
}

export const STRICT_PRODUCT_SECURITY: StrictSecurityFour = {
  secretRedaction: 'strict',
  egressPolicy: 'allowlist-only',
  approvalGate: 'destructive-and-external',
  workspaceIsolation: 'scoped-readonly-first',
};

const TEMPLATES: readonly LoopAgentTemplate[] = [
  {
    id: 'llm-cost-guardian',
    name: 'LLM Cost Guardian',
    displayNameKo: 'LLM 비용 지킴이',
    summary: 'Tracks subscription headroom and API credit usage, alerts before budget drift, and recommends subscription-first routing.',
    channels: ['chat', 'telegram', 'slack', 'pwa'],
    kpi: {
      name: 'paid_credit_ratio_pct',
      label: 'Paid credit share',
      unit: '%',
      direction: 'at_most',
      target: 20, // 출처: consumer cost-guardian template reference KPI target
    },
    security: STRICT_PRODUCT_SECURITY,
    samplePrompts: [
      'How much did I spend on API credits today?',
      'Pause paid credit routing if subscription headroom is available.',
    ],
    actions: ['report-spend', 'suggest-subscription-route', 'request-budget-pause-approval'],
  },
  {
    id: 'repo-quality-gatekeeper',
    name: 'Repo Quality Gatekeeper',
    displayNameKo: '저장소 품질 문지기',
    summary: 'Monitors pull request checks, typecheck status, and failing tests, summarizing root causes in your channel.',
    channels: ['chat', 'slack', 'pwa'],
    kpi: {
      name: 'failing_pr_checks',
      label: 'Failing PR checks',
      unit: 'checks',
      direction: 'at_most',
      target: 0,
    },
    security: STRICT_PRODUCT_SECURITY,
    samplePrompts: [
      'Which pull requests have failing checks right now?',
      'Summarize the latest typecheck failure and suggested fix.',
    ],
    actions: ['summarize-ci-failure', 'draft-fix-checklist', 'request-pr-comment-approval'],
  },
  {
    id: 'task-butler',
    name: 'Task Butler',
    displayNameKo: '할 일 집사',
    summary: 'Tracks open commitments, highlights overdue tasks, and delivers concise daily focus briefings in chat.',
    channels: ['chat', 'telegram', 'pwa'],
    kpi: {
      name: 'overdue_tasks',
      label: 'Overdue tasks',
      unit: 'tasks',
      direction: 'at_most',
      target: 0,
    },
    security: STRICT_PRODUCT_SECURITY,
    samplePrompts: [
      'What are my top 3 priorities today?',
      'Snooze low-priority tasks until tomorrow morning.',
    ],
    actions: ['daily-briefing', 'prioritize-queue', 'request-schedule-update-approval'],
  },
];

/** List all 3 built-in consumer loop agent templates. */
export function listLoopAgentTemplates(): readonly LoopAgentTemplate[] {
  return TEMPLATES;
}

/** Look up one template by id. */
export function getLoopAgentTemplate(id: string): LoopAgentTemplate | null {
  const normalized = id.trim().toLowerCase();
  return TEMPLATES.find((t) => t.id === normalized) ?? null;
}

/** Fail-closed verification that a template satisfies all 4 strict product security defaults. */
export function verifyStrictSecurityFour(security: Partial<StrictSecurityFour>): {
  readonly ok: boolean;
  readonly missing: readonly string[];
} {
  const missing: string[] = [];
  if (security.secretRedaction !== 'strict') missing.push('secretRedaction:strict');
  if (security.egressPolicy !== 'allowlist-only') missing.push('egressPolicy:allowlist-only');
  if (security.approvalGate !== 'destructive-and-external') missing.push('approvalGate:destructive-and-external');
  if (security.workspaceIsolation !== 'scoped-readonly-first') missing.push('workspaceIsolation:scoped-readonly-first');
  return { ok: missing.length === 0, missing };
}

/** Render a structured KPI card for a template given a live or simulated observation. */
export function buildTemplateKpiCard(template: LoopAgentTemplate, observed: number): TemplateKpiCard {
  const sec = verifyStrictSecurityFour(template.security);
  if (!sec.ok) {
    throw new Error(`template ${template.id} failed strict security defaults: ${sec.missing.join(', ')}`);
  }
  const healthy = template.kpi.direction === 'at_most'
    ? observed <= template.kpi.target
    : observed >= template.kpi.target;
  const cmp = template.kpi.direction === 'at_most' ? '<=' : '>=';
  return {
    templateId: template.id,
    title: template.name,
    metricLabel: template.kpi.label,
    observed,
    target: template.kpi.target,
    unit: template.kpi.unit,
    status: healthy ? 'healthy' : 'attention',
    securityBadge: 'strict-4/4',
    summaryLine: `${template.name} · ${template.kpi.label}: ${observed}${template.kpi.unit} (target ${cmp} ${template.kpi.target}${template.kpi.unit}) · ${healthy ? 'HEALTHY' : 'ATTENTION'} · security strict-4/4`,
  };
}

const MUTATING_INTENT_RE = /\b(?:delete|remove|pause|merge|send|post|publish|apply|change|snooze|close)\b/i;

/** Handle a user channel message for a template, enforcing approval gating on mutating/external intents. */
export function respondInTemplateChannel(input: {
  readonly templateId: LoopTemplateId;
  readonly channel: string;
  readonly message: string;
  readonly observedKpi: number;
}): ChannelChatReply {
  const template = getLoopAgentTemplate(input.templateId);
  if (!template) throw new Error(`unknown loop template: ${input.templateId}`);
  const sec = verifyStrictSecurityFour(template.security);
  if (!sec.ok) throw new Error(`security policy violation: ${sec.missing.join(', ')}`);

  const kpiCard = buildTemplateKpiCard(template, input.observedKpi);
  const requiresApproval = MUTATING_INTENT_RE.test(input.message);
  const reply = requiresApproval
    ? `[${template.name}] Approval required before applying changes (${template.security.approvalGate}). Current KPI: ${kpiCard.summaryLine}`
    : `[${template.name}] ${kpiCard.summaryLine}`;

  return {
    templateId: template.id,
    channel: input.channel,
    reply,
    requiresApproval,
    kpiCard,
  };
}
