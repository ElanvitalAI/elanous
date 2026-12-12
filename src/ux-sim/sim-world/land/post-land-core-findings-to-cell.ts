import { join } from 'node:path';
import { readTerraReview, repairCellDeps } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { appendLedger, readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-FINDINGS-TO-CELL',
  title: 'Post-land functional findings open one cell on the PR owner board',
  async run({ universeRoot, seed, recorder }) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(universeRoot, 'flag');
    try {
      const version = '0.4.13';
      setBoard({ to: version, by: 'OP', cause: 'sim' });
      const io = liveReviewIo(universeRoot);
      if (!io) throw new Error('review policy unavailable');
      const policy = loadSecurityReviewPolicy();
      const model = resourceFacts().review.primary;
      const now = new Date('2026-12-12T00:00:00Z');
      const prs = new Map<number, PrInfo>();
      const corePr = 45000 + seed % 100;
      const edgePr = corePr + 100;
      const ordinaryReview = seed === 2;
      let ownerAvailable = seed !== 3;
      for (const pr of [corePr, edgePr]) {
        const head = pr.toString(16).padStart(40, '0');
        prs.set(pr, { number: pr, head, state: 'MERGED', base: 'main', draft: false, author: 'TC', files: [], title: 'Synthetic review' });
        const request = requestReview(io, { pr, head, actor: 'LAND-GRAPH', via: 'land-graph', ...(ordinaryReview ? {} : { scope: policy.postLand.scope }) });
        if (!request.ok) throw new Error(request.reason);
        const result = recordReviewResult(io, {
          pr, head, actor: 'LAND-GRAPH', via: 'land-graph', reviewer: model, model,
          reviewed: true, verdict: pr === corePr ? 'fail' : 'warn', securityFindings: [],
          ...(pr === edgePr ? { findings: [{ class: 'edge' as const, text: 'Clarify the example wording' }] }
            : ordinaryReview ? { must: ['A retry drops previously saved data', 'The returned total is incorrect'] }
            : { findings: [{ class: 'core' as const, text: 'A retry drops previously saved data' }, { class: 'core' as const, text: 'The returned total is incorrect' }] }),
        });
        if (!result.ok) throw new Error(result.reason);
        appendLedger(universeRoot, { at: now.toISOString(), mode: 'live', pr, head,
          ...(ordinaryReview ? { event: 'post-land-review-recovered', why: policy.receiptLine }
            : { event: 'post-land-review', why: `queued ${request.id}` }) });
      }
      const reviewDir = join(universeRoot, 'review-results');
      const deps: LandDeps = {
        stateRoot: universeRoot, now: () => now, mode: 'live', slots: 1,
        listPrs: async () => [],
        prNow: async pr => ownerAvailable || pr !== corePr ? prs.get(pr) ?? null : null,
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 0, fail: 0 }), security: () => [],
        postLandReadback: (pr, head) => readTerraReview(reviewDir, pr, head, true),
        postLandPolicy: { ...policy.postLand, receiptLine: policy.receiptLine },
        postLandWindow: () => ordinaryReview, post: () => {}, record: () => {},
        land: async () => { throw new Error('cannot land in this scene'); },
        ...repairCellDeps(),
      };
      await tickLand(deps);
      if (!ownerAvailable) {
        const prematurelyClosed = readLedger(universeRoot).some(row => row.pr === corePr && row.event === 'post-land-reviewed');
        if (prematurelyClosed || listChecklist(version).items.length) return { ok: false, diff: 'Core review closed while its owner was unavailable' };
        ownerAvailable = true;
        await tickLand(deps);
      }
      await tickLand(deps);
      const items = listChecklist(version).items;
      const reviewed = readLedger(universeRoot).filter(row => row.event === 'post-land-reviewed');
      const core = items.filter(item => item.source === `PR #${corePr}`);
      const edge = reviewed.filter(row => row.pr === edgePr);
      const observation = { total: items.length, core: core.length, owner: core[0]?.owner, status: core[0]?.status, reviewed: reviewed.map(row => row.why) };
      recorder.event('land.post-land-core-findings', observation);
      const ok = items.length === 1 && core.length === 1 && core[0]?.owner === 'TC' && core[0]?.status === 'yellow'
        && core[0]?.body?.includes('previously saved data') && core[0]?.body?.includes('total is incorrect')
        && reviewed.length === 2 && edge.length === 1 && edge[0]?.why?.startsWith('clear');
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observation) };
    } finally {
      if (previous) setElanousConfigDir(previous, previousSource);
      else resetElanousConfigDir();
    }
  },
}];
