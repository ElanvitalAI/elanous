// MARKET-CORE-LOOP-TEMPLATES (0.4.9 P1): unit tests for the 3 consumer loop agent templates,
// channel chat handling, KPI cards, and fail-closed strict 4-pillar product security defaults.
import { describe, expect, test } from 'bun:test';
import {
  buildTemplateKpiCard,
  getLoopAgentTemplate,
  listLoopAgentTemplates,
  respondInTemplateChannel,
  STRICT_PRODUCT_SECURITY,
  verifyStrictSecurityFour,
} from './loop-templates.js';

describe('MARKET-CORE-LOOP-TEMPLATES (3 consumer loop agent templates)', () => {
  test('ships all 3 consumer templates with strict 4-pillar product security defaults', () => {
    const templates = listLoopAgentTemplates();
    expect(templates.map((t) => t.id)).toEqual([
      'llm-cost-guardian',
      'repo-quality-gatekeeper',
      'task-butler',
    ]);

    for (const tpl of templates) {
      expect(tpl.security).toEqual(STRICT_PRODUCT_SECURITY);
      expect(verifyStrictSecurityFour(tpl.security)).toEqual({ ok: true, missing: [] });
      expect(tpl.channels.includes('chat')).toBe(true);
      expect(tpl.actions.length).not.toBe(0);
    }
  });

  test('renders healthy and attention KPI cards and gates mutating channel prompts behind approval', () => {
    const costTpl = getLoopAgentTemplate('llm-cost-guardian')!;
    const okCard = buildTemplateKpiCard(costTpl, 12);
    expect(okCard.status).toBe('healthy');
    expect(okCard.securityBadge).toBe('strict-4/4');
    expect(okCard.summaryLine).toContain('HEALTHY');

    const alertCard = buildTemplateKpiCard(costTpl, 45);
    expect(alertCard.status).toBe('attention');
    expect(alertCard.summaryLine).toContain('ATTENTION');

    const readReply = respondInTemplateChannel({
      templateId: 'repo-quality-gatekeeper',
      channel: 'slack',
      message: 'Which pull requests have failing checks?',
      observedKpi: 0,
    });
    expect(readReply.requiresApproval).toBe(false);
    expect(readReply.kpiCard.status).toBe('healthy');

    const writeReply = respondInTemplateChannel({
      templateId: 'task-butler',
      channel: 'telegram',
      message: 'Pause reminders and snooze low-priority tasks until tomorrow.',
      observedKpi: 2,
    });
    expect(writeReply.requiresApproval).toBe(true);
    expect(writeReply.reply).toContain('Approval required');
    expect(writeReply.kpiCard.status).toBe('attention');
  });

  test('verifyStrictSecurityFour fails closed when any of the 4 security pillars is weakened', () => {
    const weakened = verifyStrictSecurityFour({
      secretRedaction: 'strict',
      egressPolicy: 'allowlist-only',
      workspaceIsolation: 'scoped-readonly-first',
    });
    expect(weakened.ok).toBe(false);
    expect(weakened.missing).toEqual(['approvalGate:destructive-and-external']);
  });
});
