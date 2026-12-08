// ORGAN-HTML-REPORT — Installed organ pack produces a checked HTML report and shelf preview
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import type { SimWorldScenario } from '../types.js';
import { organHtmlReport } from '../elan/organ-html-report.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ORGAN-HTML-REPORT',
    title: "Installed organ pack produces a checked HTML report and shelf preview",
    async run(ctx) {
      const result = await organHtmlReport(ctx.universeRoot);
      const { observed } = result;
      const green = observed.green as Record<string, unknown> | undefined;
      const page = observed.page as Record<string, unknown> | undefined;
      const aggregate = observed.greenAggregate as Record<string, unknown> | undefined;
      const card = observed.card as { view?: Record<string, unknown> } | undefined;
      const edited = observed.edited as Record<string, unknown> | undefined;
      const claimed = observed.claimed as Record<string, unknown> | undefined;
      const checks = aggregate?.checks as { ok: boolean }[] | undefined;
      const verified = result.ok
        && observed.installed === 'sample-team-report'
        && green?.ok === true
        && (green.artifacts as string[] | undefined)?.includes('team.page')
        && page?.path === 'page.html' && page.kind === 'page'
        && aggregate?.outcome === 'package-ok'
        && checks?.length === 1 && checks[0]?.ok === true
        && card?.view?.preview === 'html' && card.view.hasFile === true
        && edited?.outcome === 'reassign'
        && claimed?.outcome === 'reassign';
      ctx.recorder.event('organ-html-report.verified', {
        installed: observed.installed, page: green?.artifacts, package: aggregate?.outcome,
        preview: card?.view?.preview, edited: edited?.outcome, claimed: claimed?.outcome,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: verified ? 3 : 0, hints: 0 });
      return verified
        ? { ok: true, reason: 'Installed pack graph produced HTML; cell read-back, shelf preview, and both negative cases passed' }
        : { ok: false, diff: JSON.stringify(observed), reason: result.reason ?? 'HTML report flow did not meet the literal checks' };
    },
  },
];
