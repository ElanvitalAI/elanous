import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coverEvidence, generalReviewCoreClear, savedReviewAt } from '../../../kit/requirement-judge/contract-review.js';
import { loadSimEvidencePolicy, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { sceneCovers } from '../../../kit/review-loop/proof.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'GOAL-JUDGE-CORE-SCENE-COVERS-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'A follow-up must prove the particular fixed core on its own head',
  async run(ctx) {
    const policy = loadSimEvidencePolicy();
    const target = ctx.seed + 1;
    const pr = target + 1;
    const sha = (n: number) => createHash('sha1').update(`${ctx.engine}/${n}`).digest('hex');
    const head = sha(pr);
    const dir = join(ctx.universeRoot, 'review-results');
    mkdirSync(dir, { recursive: true });
    const save = (n: number, row: object) => writeFileSync(join(dir, `pr-${n}-${sha(n).slice(0, 12)}.json`),
      JSON.stringify({ pr: n, model: resourceFacts().review.primary, headCommit: sha(n), reviewed: true, verdict: 'pass', mustFix: [], ...row }));
    const text = 'r1 core ①: reject stale head';
    const declaration = `covers #${target} r1 core ① scene=${scene}`;
    const supplies = sceneCovers(pr, head, declaration, [scene]);
    const runId = `${pr}-${head.slice(0, 12)}-fixture`;
    const receipts = (sourceHead: string, red = false): SimSummaryIn[] => [{
      runId,
      summary: { schema: 'sim-world.summary/1', runId, sourceHead, scenarios: Array.from({ length: policy.minSeeds }, (_, seed) => policy.engines.map(engine => ({
        scenario: scene, world: 'supervisors' as const, seed, engine: engine as 'graph' | 'legacy',
        expected: 'green' as const, actual: red ? 'fail' as const : 'pass' as const, verdict: red ? 'regression' as const : 'pass' as const,
        diffFirstLine: null, observedReason: null, dir, wallMs: 0,
      }))).flat() },
    }];
    const judge = (named: boolean, runs = receipts(head), covers = supplies) => {
      save(target, { findings: [{ class: 'core', fixed: true, text, ...(named ? { scene } : {}) }] });
      const entry = savedReviewAt(ctx.universeRoot, target, sha(target));
      return !!entry && generalReviewCoreClear(entry, undefined, undefined, coverEvidence(ctx.universeRoot, covers, runs,
        h => h === head ? readFileSync(import.meta.path, 'utf8') : null));
    };
    const named = judge(true);
    const held = [judge(false), judge(true, []), judge(true, receipts(sha(target))), judge(true, receipts(head, true)),
      judge(true, receipts(head), sceneCovers(pr, head, declaration.replace('①', '②'), [scene]))];
    const delta = (finding: string, evidence: string, status: string) => {
      save(pr, { deltaOutcome: 'reviewed', deltaFindings: [{ finding, evidence, status }] });
      return judge(false);
    };
    const claim = `#${target} ${text}`;
    held.push(delta(claim, scene, 'open'), delta(claim, scene + '-other', 'fixed'), delta(claim + ' unrelated', scene, 'fixed'));
    const unnamed = delta(claim, scene, 'fixed');
    ctx.recorder.event('review.covers', { named, unnamed, held });
    return named && unnamed && !held.some(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ named, unnamed, held }) };
  },
}];
