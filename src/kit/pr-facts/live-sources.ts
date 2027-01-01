import { gitAt } from '../../git-fs/smart-run.js';
import { join } from 'node:path';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { evidencePrRefs, HQ_REPO_DIR, readGreenTriageSources } from '../../release-loop/green-triage.js';
import { liveBindingContext } from '../../land-graph/pr-binding.js';
import { liveSecurityReviewState } from '../../land-graph/security-review-policy.js';
import { simSceneIndex, unreadSceneWorlds } from '../requirement-judge/sim-evidence-scenes.js';
import { contractReviewAtLanded, reviewCarryDoor } from '../requirement-judge/contract-review.js';
import { landingFilesReader, readMetaPr } from './meta-batch.js';
import { judgeMirror } from './judge-mirror.js';
import { loadPrFactsCachePolicy, receiptFoldersMark, signingCache } from './sign-cache.js';
import { unreadPrReporter } from './unread-report.js';
import { judgeReceipt } from '../../land-graph/judge-receipt.js';

/** Shared source projection: the judge reads generations; the executor snapshots mutable evidence for a body. */
export function liveFactsSources(stateRoot: string, version: string, items = listChecklist(version).items,
  merged = readGreenTriageSources({ binding: () => undefined }).merged, binding = liveBindingContext(stateRoot, items)) {
  const lg = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  const landDeps = (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js')).defaultLandDeps();
  let reviewCarry: ReturnType<typeof reviewCarryDoor> | undefined;
  const codeRoot = join(import.meta.dir, '../../..');
  const contractPrs = new Set(items.filter(c => c.contract).flatMap(c => evidencePrRefs(c.evidence ?? '')));
  const landed = (pr: number) => lg.readLedgerIndex(stateRoot).landedHead(pr);

  const cache = signingCache(stateRoot, pr => lg.readLedgerIndex(stateRoot).generation(pr), undefined, {
    file: join(butlerHome(stateRoot), 'sign-cache.json'),
    rulesRoot: codeRoot,
    scenes: () => simSceneIndex(),
    unreadWorlds: () => unreadSceneWorlds(),
    inactiveRefreshTicks: loadPrFactsCachePolicy().inactiveRefreshTicks,
    sceneMigrationsPerRound: loadPrFactsCachePolicy().sceneMigrationsPerRound,
  });
  const mainReceiptGit = gitAt(HQ_REPO_DIR, { timeoutMs: 30_000 });
  const factsMirror = judgeMirror(HQ_REPO_DIR, []);
  const sources: CollectorDeps = {
    signingCache: cache,
    onSourceError: unreadPrReporter(stateRoot),
    ownChangeMain: () => factsMirror.main?.() ?? null,
    ownChangeSettled: (then, landing) => !!factsMirror.settled?.(then, landing),
    mainReceiptGit,
    landingFiles: landingFilesReader(mainReceiptGit, function* () {
      for (const c of items) for (const pr of evidencePrRefs(c.evidence ?? '')) { const commit = merged.get(pr); if (commit) yield commit; }
    }),
    merged, landedHead: landed, cacheDir: butlerHome(stateRoot),
    mergedHead: pr => readMetaPr(join(butlerHome(stateRoot), 'pr-meta.json'), pr)?.head ?? null,
    cells: items, pipelineCells: binding.pipeline!, ...(binding.trail ? { trail: binding.trail } : {}),
    prMeta: () => null,
    deferMissingMeta: true,
    receipt: (pr, head) => {
      const r = landDeps.receipt(pr, head);
      if (!r) return null;
      return judgeReceipt(pr, r, landDeps.focused(r));
    },
    ...(landDeps.receiptFolders ? { receiptMark: (pr: number) => receiptFoldersMark(landDeps.receiptFolders!(pr)) } : {}),
    olderReceiptHead: (pr, head) => landDeps.olderReceiptHead(pr, head),
    security: (pr, head) => landDeps.security(pr, head),
    contractReview: (pr, head, supplies, cellScope) => contractPrs.has(pr)
      ? contractReviewAtLanded(stateRoot, pr, head, {
        supplies, cellScope, receipt: h => landDeps.receipt(pr, h), repo: HQ_REPO_DIR,
        carries: (oldHead, newHead) => (reviewCarry ??= reviewCarryDoor(HQ_REPO_DIR, stateRoot))(pr, oldHead, newHead),
        sceneRegistered: scene => simSceneIndex().has(scene),
      }) : { reviewCoreClear: false, securityClear: false },
    ...(landDeps.terra ? { terra: (pr: number, head: string) => landDeps.terra!(pr, head) } : {}),
    securityPostLand: () => liveSecurityReviewState(new Date()).advisory,
  };
  const took: Record<string, { asked: number; ms: number }> = {};
  for (const name of ['receipt', 'olderReceiptHead', 'contractReview', 'security'] as const) {
    const ask = sources[name] as ((...args: unknown[]) => unknown) | undefined;
    if (ask) took[name] = { asked: 0, ms: 0 };
    if (ask) Object.assign(sources, { [name]: (...args: unknown[]) => {
      const start = performance.now(), row = took[name]!;
      try { return ask(...args); } finally { row.asked++; row.ms = Math.round(row.ms + performance.now() - start); }
    } });
  }
  return { cache, sources, took };
}
