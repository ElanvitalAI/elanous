import { isDeepStrictEqual } from 'node:util';
import { applyCanvasEdit, weaveApplyKpis, type WeaveApplyAttempt } from '../../../graph-v2/author/apply-history.js';
import { canvasGraph } from '../graph/canvas-chat-author.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-KPI-FIRST-DRAFT-APPLY',
  title: 'Weave measures first drafts, manual edits and repeated refusals',
  async run(ctx) {
    const history: WeaveApplyAttempt[] = [];
    const empty = weaveApplyKpis(history);
    if (!isDeepStrictEqual(empty, { firstDraftApplyRate: null, uneditedApplyRate: null, suggestions: [] })) {
      return simWorldFailure(`Empty history: ${JSON.stringify(empty)}`);
    }
    // Four first drafts applied, two revisions applied, four first drafts refused.
    const attempts = ['first', 'edited', 'revision', 'first', 'edited revision', 'first', 'wrong ID', 'wrong ID', 'invalid', 'wrong ID'];
    for (const [i, kind] of attempts.entries()) {
      const baseYaml = canvasGraph.replace('canvas-chat', `kpi-${ctx.seed}-${i}`);
      const draft = baseYaml.replace('Telegram links to Slack', 'New purpose');
      const nextYaml = kind === 'wrong ID' ? draft.replace('id: kpi-', 'id: other-')
        : kind === 'invalid' ? draft.replace('entry: fetch', 'entry: missing')
        : kind.startsWith('edited') ? draft.replace('New purpose', 'Manual purpose') : draft;
      const result = applyCanvasEdit({ baseYaml, nextYaml, by: 'sim', why: kind }, { root: ctx.universeRoot });
      history.push({ result, firstChatDraft: !kind.includes('revision'), manuallyEdited: kind.startsWith('edited') });
    }
    const before = weaveApplyKpis(history.slice(0, 9));
    const report = weaveApplyKpis(history);
    ctx.recorder.event('weave.apply.kpis', { attempts: history.length, before, report });
    if (before.suggestions.length || !isDeepStrictEqual(report, {
      firstDraftApplyRate: 0.5, uneditedApplyRate: 0.6666666666666666,
      suggestions: [{ reason: 'graph_id_mismatch', field: 'Target graph ID' }],
    })) return simWorldFailure(JSON.stringify({ before, report }));
    return { ok: true };
  },
}];
