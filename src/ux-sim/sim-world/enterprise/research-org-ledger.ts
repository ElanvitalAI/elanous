import { join } from 'node:path';
import { runResearchQuestionLadder } from '../../../auto-research/research-turn.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import {
  renderResearchEntityStatusTableMarkdown,
  type ResearchEntityStatusTable,
} from '../../../research/entity-status-table.js';
import type { SimWorldScenario } from '../types.js';

const sourceUrl = 'https://vendor.example.test/status';
const excerpt = 'Fixture Vendor began sampling its component.';
const questions = ([1, 2, 3, 4, 5, 6] as const).map((level) => ({
  id: `q${level}`,
  level,
  prompt: `Research question ${level}`,
  searchTerms: [`fixture ${level} source one`, `fixture ${level} source two`],
  sectionId: 'status',
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RESEARCH-ORG-LEDGER',
  title: 'Research output reads organization changes from the canonical member ledger',
  async run(ctx) {
    const ledger = createMemberStore({ path: join(ctx.universeRoot, 'members.sqlite') });
    try {
      const org = ledger.createOrg({ slug: 'fixture-vendor', displayName: 'Fixture Organization', createdBy: 'fixture' });
      const claim = {
        entity: 'Fixture Vendor',
        component: 'Fixture Component',
        milestone: 'sampling' as const,
        reportedAt: '2026-10-31',
        evidenceExcerpt: excerpt,
        evidenceAssessment: 'supports-claim' as const,
        evidence: {
          questionId: 'q1', sourceKind: 'web-search:test', source: sourceUrl,
          content: excerpt, outcome: 'complete' as const, truncated: false,
        },
      };
      const run = async () => {
        let rendered: ResearchEntityStatusTable | undefined;
        const result = await runResearchQuestionLadder('Summarize fixture vendor status.', {
          enableResearchFanout: false,
          allowOutputSkill: false,
          generateContract: async () => JSON.stringify({
            deliverable: 'A sourced vendor status memo',
            format: 'Status memo',
            sections: [{ id: 'status', title: 'Status', purpose: 'Summarize sourced claims.' }],
            completionCriteria: ['Cite the evidence supporting each claim.'],
          }),
          generate: async () => JSON.stringify({ questions }),
          invokeAxes: async (axes) => ({
            plan: [],
            axes: axes.map((axis) => ({
              questionId: axis.id,
              evidence: [sourceUrl, 'https://publication.example.test/status'].map((source) => ({
                ...claim.evidence, questionId: axis.id, source,
              })),
            })),
          }),
          researchEntityStatusTable: {
            title: 'Fixture vendor status',
            organizations: ledger,
            statusClaims: [
              { ...claim, id: 'slug', organizationIdOrSlug: ' FIXTURE-VENDOR ' },
              { ...claim, id: 'id', organizationIdOrSlug: org.id },
              { ...claim, id: 'unlinked', entity: 'Unlinked Vendor' },
            ],
            supplyChainClaims: [],
          },
          renderEntityStatusTable: (table) => {
            rendered = table;
            return renderResearchEntityStatusTableMarkdown(table);
          },
        });
        if (!result.ok || !result.output.includes(excerpt) || !rendered) {
          throw new Error(`Research turn did not render sourced status rows: ${result.error ?? 'missing output'}`);
        }
        return rendered.rows;
      };

      ctx.recorder.step('Render research claims');
      const before = await run();
      ctx.recorder.step('Suspend the organization through the member ledger');
      const updated = ledger.updateOrgStatus(org.id, 'suspended');
      ctx.recorder.event('enterprise.research.organization-updated', { status: updated?.status });
      ctx.recorder.step('Render the same research claims again');
      const after = await run();
      const statuses = (rows: typeof after) => rows.slice(0, 2).map((row) => row.organization?.status);
      ctx.recorder.event('enterprise.research.status-rendered', { before: statuses(before), after: statuses(after) });

      const linked = [...before.slice(0, 2), ...after.slice(0, 2)];
      if (linked.length !== 4 || linked.some((row) => row.organization?.id !== org.id
        || row.organization.displayName !== org.displayName || row.entity !== claim.entity
        || row.milestone !== 'sampling' || row.disposition !== 'supported')
        || statuses(before).some((status) => status !== 'active')
        || statuses(after).some((status) => status !== 'suspended')
        || updated?.status !== 'suspended'
        || after[2]?.entity !== 'Unlinked Vendor' || after[2].organization !== undefined
        || JSON.stringify(after[2]) !== JSON.stringify(before[2])) {
        return { ok: false, diff: 'Expected both organization keys to reflect the ledger update while retaining the sourced milestone and unlinked row.' };
      }
      return { ok: true };
    } finally {
      ledger.close();
    }
  },
}];
