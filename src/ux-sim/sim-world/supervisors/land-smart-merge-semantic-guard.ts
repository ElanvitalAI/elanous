import { join } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { classifyTarget, landExcludedDetail, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { smartRefreshSync } from '../../../kit/smart-merge/smart-refresh.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { SimWorldScenario } from '../types.js';

const id = 'LAND-SMART-MERGE-SEMANTIC-GUARD';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Two new homeostasis definitions in a text-clean merge go to the writer, who disambiguates the contract and refreshes',
  async run(ctx) {
    const path = 'graphs/loop-agents/example/agent.yaml';
    const base = 'mode: resident\ntrigger: pulse\nobserve: facts\n';
    const diagnosis = '# Diagnostic routing\nhomeostasis:\n  table: pulse\n';
    const duties = '# Shared duties\nhomeostasis:\n  duties: [probe]\n';
    const w = new GitWorld({ [path]: base });
    const fail = (diff: string) => ({ ok: false as const, diff });
    try {
      const branch = 'OP/semantic-guard-scene';
      const head = w.onBranch(branch, { [path]: diagnosis + base }, 'diagnostic contract', 'main');
      const main = w.onMain({ [path]: base + duties }, 'duty contract');
      const pr: PrInfo = {
        number: 1, head, headRef: branch, base: 'main', state: 'OPEN', draft: false,
        title: 'Add diagnostic contract', author: 'fixture-writer', files: [path], body: 'Writer: OP',
      };
      const req = { repo: w.land, pr: pr.number, head, branch, lockDir: w.lockDir };
      ctx.recorder.event('concurrent-definitions', { pr: pr.number, key: 'homeostasis' });
      w.l(['fetch', '-q', 'origin']);
      if (w.landRun(['merge-tree', '--write-tree', head, main]).status !== 0) return fail('Expected a text-clean Git merge');
      const refused = smartRefreshSync(req);
      if (refused.result !== 'conflict' || !refused.card.includes('.homeostasis') || w.remoteHead(branch) !== head) {
        return fail(`Expected semantic refusal without a push, observed ${JSON.stringify(refused)}`);
      }

      const policy = loadRepairPolicy();
      const incident = loadIncidentPolicy();
      if (!policy || !incident) return fail('Repair or incident policy is unavailable');
      const stateRoot = join(w.root, 'state');
      const now = new Date('2026-12-05T03:25:00Z');
      const row = { at: now.toISOString(), pr: pr.number, head, mode: 'live' as const };
      appendLedger(stateRoot, { ...row, event: 'refused', cls: 'merge-conflict', autoMerge: true });
      // f6c5424fa7: only a refusal recorded under this engine remains a semantic cache hit.
      appendLedger(stateRoot, { ...row, event: 'smart-merge', result: 'semantic-conflict', why: refused.card, engineHash: policy.engineHash });
      const notices: { to: string; body: string }[] = [];
      const lane = await repairRun({
        now, stateRoot, prs: [pr], policy, incident,
        behind: () => null,
        repair: () => { throw new Error('Semantic conflicts should bypass mechanical repair'); },
        classify: (target, semanticOnHead) => classifyTarget(w.landRun, { head: target.head, main, policy, semanticOnHead }),
        post: (to, body) => { notices.push({ to, body }); },
      });
      const rework = landExcludedDetail(stateRoot, [{ number: pr.number, head }], policy).get(pr.number);
      const writerNotices = notices.filter(notice => notice.to === 'OP' && notice.body.includes('.homeostasis'));
      if (lane.targets.length || lane.cases?.opened.length !== 1 || rework?.state !== 'rework' || writerNotices.length !== 1) {
        return fail(`Expected one writer rework case with the key, observed ${JSON.stringify({ lane, rework, notices })}`);
      }
      ctx.recorder.event('author-rework', { pr: pr.number, key: '.homeostasis', cases: lane.cases.opened.length, mechanicalRepairs: lane.targets.length });

      const repaired = diagnosis.replace('homeostasis:', 'diagnosis:');
      const newHead = w.onBranch(branch, { [path]: repaired + base }, 'name diagnostic contract separately');
      const refreshed = smartRefreshSync({ ...req, head: newHead });
      if (refreshed.result !== 'merged' || !refreshed.pushed || w.show(branch, path) !== (repaired + base + duties).trim()) {
        return fail(`Expected both disambiguated contracts after refresh, observed ${JSON.stringify(refreshed)}`);
      }
      if (landExcludedDetail(stateRoot, [{ number: pr.number, head: newHead }], policy).has(pr.number)) {
        return fail('The old rework case blocked the new author head');
      }
      ctx.recorder.event('author-head-refreshed', { pr: pr.number, keys: ['diagnosis', 'homeostasis'] });
      return { ok: true };
    } finally {
      w.dispose();
    }
  },
}];
