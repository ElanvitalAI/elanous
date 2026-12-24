import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SIM_POLICY, readSimSummaries, assessSimEvidence } from '../../../kit/requirement-judge/sim-evidence.js';
import { fail, head, wake, yellow } from './judge-binding.js';
import { declared, full, runs, side, withCriterion } from './judge-sim-receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-JUDGE-SIGNS-REST-W1',
  title: 'An unreadable scene result never completes its cell',
  async run(ctx) {
    const root = join(ctx.universeRoot, `results-${ctx.engine}-${ctx.seed}`);
    const pr = 40705, sha = head(pr), scene = 'JB-CRIT-EMPTY';
    const policy = { ...DEFAULT_SIM_POLICY, roots: [root] };
    const id = `${pr}-${sha.slice(0, 12)}-s1-${scene}`;
    // A directory in place of summary.json makes the real read fail, including when running as root.
    mkdirSync(join(root, 'sim-world', id, 'summary.json'), { recursive: true });
    const summaries = readSimSummaries(policy);
    const input = { cellId: 'SCENE-READ-FAILED', criterion: `${scene} sim world`, e4Line: null, prs: [{ pr, head: sha, scenes: [scene] }] };
    const assessment = assessSimEvidence(input, { summaries, index: new Map([[scene, 'supervisors']]), policy, injectedWhy: () => null });
    const cell = 'SCENE-READ-FAILED';
    const out = await wake(ctx, `unread-${ctx.engine}-${ctx.seed}`, ctx.engine,
      [withCriterion(yellow(cell, `#${pr}`), `${scene} sim world`)], [declared(pr, cell)], [], undefined, side(summaries),
      { ports: { simSourceAt: () => readFileSync(new URL('./judge-criterion.ts', import.meta.url), 'utf8') } });
    ctx.recorder.event('scene-result-read', { summaries: summaries.length, need: assessment.need, signed: out.signed, why: out.why, refused: out.refused });
    if (summaries.length !== 0 || assessment.need !== 'missing' || out.signed.length !== 0 || !out.refused[cell]?.includes('영수 없음')) return fail('unreadable-result', JSON.stringify({ summaries, assessment, out }));
    // A separate genuine passing receipt remains visible after the unreadable item.
    const good = runs(pr + 1, head(pr + 1), full(scene));
    for (const result of good) {
      mkdirSync(join(root, 'sim-world', result.runId), { recursive: true });
      writeFileSync(join(root, 'sim-world', result.runId, 'summary.json'), JSON.stringify(result.summary));
    }
    const after = readSimSummaries(policy);
    if (after.length !== 5 || good.some(result => !after.some(row => row.runId === result.runId))) return fail('other-result', JSON.stringify(after));
    const goodCell = 'SCENE-READ-SUCCEEDED';
    const both = await wake(ctx, `both-${ctx.engine}-${ctx.seed}`, ctx.engine,
      [withCriterion(yellow(cell, `#${pr}`), `${scene} sim world`), withCriterion(yellow(goodCell, `#${pr + 1}`), `${scene} sim world`)],
      [declared(pr, cell), declared(pr + 1, goodCell)], [], undefined, side(after),
      { ports: { simSourceAt: () => readFileSync(new URL('./judge-criterion.ts', import.meta.url), 'utf8') } });
    if (JSON.stringify(both.signed) !== JSON.stringify([goodCell]) || !both.refused[cell]?.includes('영수 없음')) return fail('sign-readable-result', JSON.stringify(both));
    return { ok: true };
  },
}];