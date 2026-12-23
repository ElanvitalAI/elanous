import { join } from 'node:path';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { evidencePrRefs, HQ_REPO_DIR, readGreenTriageSources } from '../../release-loop/green-triage.js';
import { liveBindingContext } from '../../land-graph/pr-binding.js';
import { liveSecurityReviewState } from '../../land-graph/security-review-policy.js';
import { simSceneIndex } from '../requirement-judge/sim-evidence-scenes.js';
import { contractReviewAtLanded, reviewCarryDoor } from '../requirement-judge/contract-review.js';
import { readMeta } from './meta-batch.js';
import { loadPrFactsCachePolicy, prFactsCacheRulesHash, signingCache } from './sign-cache.js';

/** Shared source projection: the judge reads generations; the executor snapshots mutable evidence for a body. */
export function liveFactsSources(stateRoot: string, version: string, items = listChecklist(version).items,
  merged = readGreenTriageSources({ binding: () => undefined }).merged) {
  const lg = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  const landDeps = (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js')).defaultLandDeps();
  let reviewCarry: ReturnType<typeof reviewCarryDoor> | undefined;
  const binding = liveBindingContext(stateRoot, items);
  const codeRoot = join(import.meta.dir, '../../..');
  const contractPrs = new Set(items.filter(c => c.contract).flatMap(c => evidencePrRefs(c.evidence ?? '')));
  const landed = (pr: number) => lg.readLedgerIndex(stateRoot).landedHead(pr);

  const cache = signingCache(stateRoot, pr => lg.readLedgerIndex(stateRoot).generation(pr), undefined, {
    file: join(butlerHome(stateRoot), 'sign-cache.json'),
    epoch: () => prFactsCacheRulesHash(codeRoot),
    scenes: () => simSceneIndex(),
    inactiveRefreshTicks: loadPrFactsCachePolicy().inactiveRefreshTicks,
  });
  const sources: CollectorDeps = {
    signingCache: cache,
    merged, landedHead: landed, cacheDir: butlerHome(stateRoot),
    mergedHead: pr => readMeta(join(butlerHome(stateRoot), 'pr-meta.json'))[String(pr)]?.head ?? null,
    cells: items, pipelineCells: binding.pipeline!, ...(binding.trail ? { trail: binding.trail } : {}),
    prMeta: () => null,
    deferMissingMeta: true,
    receipt: (pr, head) => {
      const r = landDeps.receipt(pr, head);
      if (!r) return null;
      const f = landDeps.focused(r);
      const focused = f === 'unreadable' ? (typeof r.focusedExit === 'number' ? { exit: r.focusedExit } : null) : 'swept' in f ? { exit: f.exit } : { pass: f.pass, fail: f.fail };
      return { head: r.head, dir: r.dir, focusedFiles: r.focused.length, focused, focusedList: r.focused,
        ...(r.grade ? { grade: r.grade } : {}), focusedExit: r.focusedExit ?? null,
        ...(r.focusedBaseline ? { focusedBaseline: r.focusedBaseline } : {}), ...(r.baselineUnread ? { baselineUnread: r.baselineUnread } : {}), ...(r.reusedFrom ? { reusedFrom: r.reusedFrom } : {}) };
    },
    olderReceiptHead: (pr, head) => landDeps.olderReceiptHead(pr, head),
    security: (pr, head) => landDeps.security(pr, head),
    contractReview: (pr, head, supplies) => contractPrs.has(pr)
      ? contractReviewAtLanded(stateRoot, pr, head, {
        supplies, receipt: h => landDeps.receipt(pr, h), repo: HQ_REPO_DIR,
        carries: (oldHead, newHead) => (reviewCarry ??= reviewCarryDoor(HQ_REPO_DIR, stateRoot))(pr, oldHead, newHead),
        sceneRegistered: scene => simSceneIndex().has(scene),
      }) : { reviewCoreClear: false, securityClear: false },
    ...(landDeps.terra ? { terra: (pr: number, head: string) => landDeps.terra!(pr, head) } : {}),
    securityPostLand: () => liveSecurityReviewState(new Date()).advisory,
  };
  return { cache, sources };
}
