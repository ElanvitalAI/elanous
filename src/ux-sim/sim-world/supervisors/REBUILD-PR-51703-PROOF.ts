// PR #51703: exercise the real ledger, landing index, supervisor and repair-cell door in a synthetic universe.
import { deepStrictEqual, match, ok } from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { mainMergedIndexPath } from '../../../land-graph/landed-local.js';
import { POST_CHECK_ACTOR } from '../../../land-graph/review-budget.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REBUILD-PR-51703-PROOF',
  title: 'A post-check core finding opens one repair cell, and its boundaries remain closed',
  async run({ universeRoot: root, seed }) {
    const previous = process.env.ELANOUS_STATE_DIR, config = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root);
    try {
      const pr = 57000 + seed, head = 'c'.repeat(40), finding = 'A write is lost when concurrent workers update the store', late = 'A restart drops the final record';
      mkdirSync(join(root, 'review-results'), { recursive: true }); mkdirSync(join(root, 'land-graph'), { recursive: true });
      const io = liveReviewIo(root)!;
      ok(requestReview(io, { pr, head, actor: POST_CHECK_ACTOR, via: 'land-graph', scope: 'core' }).ok);
      ok(recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: true, verdict: 'fail', must: [finding] }).ok);
      const resultFile = join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`);
      const save = () => writeFileSync(resultFile, JSON.stringify({ pr: String(pr), headCommit: head, reviewed: true, verdict: 'fail', mustFix: [finding], roundMusts: [late], reviewSplit: { demotions: [{ text: late, rule: 'late-non-core' }] } }));
      save();
      const land = (merged: boolean) => writeFileSync(mainMergedIndexPath(root), JSON.stringify({ v: 2, tip: 'a'.repeat(40), oldestPr: pr + 1, merges: merged ? { [pr]: { sha: 'a'.repeat(40), committedAt: '2026-01-04T00:00:00Z' } } : {} }));
      let remoteHead = head;
      const card = loadCard('review-loop'), env = { stateRoot: root, card };
      const live = liveReviewLoopDeps(env, { resultsDir: join(root, 'review-results'), landedGit: () => ({ status: 0, stdout: `${remoteHead}\trefs/pull/${pr}/head\n` }), reviewCap: () => 2, resolveRepo: () => ({ root, slug: null }) });
      const attempts: unknown[] = []; let refuse = true;
      const deps = { ...live, repairPostCheck: (r: Parameters<NonNullable<typeof live.repairPostCheck>>[0]) => { const outcome = refuse ? { why: 'synthetic board refusal' } : live.repairPostCheck!(r); attempts.push(outcome); return outcome; }, landRows: () => null, judgeRequests: () => [], trainRequests: () => [], p0GreenWaits: () => [], proactiveGreenWaits: () => [], landQueueP0: () => new Set<number>(), hostRoom: undefined, fleetRoom: undefined, production: undefined, directRounds: undefined, repairLanded: undefined, post: () => null };
      let minute = 0;
      const tick = async () => {
        const body = createReviewLoopBody(env, deps), facts: string[] = [], observe = body.observe.bind(body);
        body.observe = async (...args) => { const o = await observe(...args); facts.push(...o.facts); return o; };
        const { report } = await supervisorTick(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(Date.parse('2026-01-04T02:00:00Z') + minute++ * 120_000));
        ok(!report.error, String(report.error)); return `${facts.join('\n')}\nREPORT ${JSON.stringify(report)}`;
      };
      const cells = () => listChecklist('9.9.9', root).items.filter(x => x.id === `POST-LAND-CORE-${pr}`);
      setBoard({ to: '9.9.9', by: 'SIM', cause: 'fixture', ledgerRoot: root });
      land(false); await tick(); deepStrictEqual(cells().length, 0, 'old open PR is not a landing');
      land(true); remoteHead = 'd'.repeat(40); await tick(); deepStrictEqual(cells().length, 0, 'only the landed head counts');
      remoteHead = head; renameSync(resultFile, `${resultFile}.missing`); match(await tick(), /읽지 못한 리뷰/u); deepStrictEqual(cells().length, 0);
      save(); await tick(); deepStrictEqual(cells().length, 0, 'a refused board write is retried'); refuse = false;
      const diagnostic = await tick(); const added = cells(); deepStrictEqual(added.length, 1, `${diagnostic}\n${JSON.stringify(attempts)}`);
      deepStrictEqual([added[0]!.title, added[0]!.status, added[0]!.source], [`Repair core findings left on landed PR #${pr}`, 'yellow', `PR #${pr}`]);
      match(added[0]!.body ?? '', /concurrent workers/u); match(added[0]!.body ?? '', /restart drops/u);
      await tick(); deepStrictEqual(cells().length, 1, 'subsequent ticks never duplicate');
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
      if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config, source);
    }
  },
}];
