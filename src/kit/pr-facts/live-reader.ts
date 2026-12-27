/** JUDGE-TICK-SIDE-WORK-OUTSIDE: the live wiring of the facts read (facts-reader.ts), for the tick and for `eln loop butler facts`. */
import { join } from 'node:path';
import { butlerHome } from '../../judge-butler/memory.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { HQ_REPO_DIR, readGreenTriageSources } from '../../release-loop/green-triage.js';
import { liveBindingContext } from '../../land-graph/pr-binding.js';
import { readWantedFacts } from './facts-reader.js';
import { liveFactsSources } from './live-sources.js';
import { collectLocalFacts, type LocalFactsDeps } from './local-batch.js';
import { loadPrFactsCachePolicy } from './sign-cache.js';
import { liveInstallProbe } from '../serve-upgrade-watch/index.js';
import { undoStoreRoot } from '../undo-records/store.js';

type Sources = Parameters<typeof liveFactsSources>;

export function liveFactsBatch(stateRoot: string, version: string, items: NonNullable<Sources[2]>, merged: Sources[3]): LocalFactsDeps {
  const { localBatchSec, localRestMax } = loadPrFactsCachePolicy();
  // It goes with `items`, which stay the same for a whole pass. Reading the trails of every cell again under each lock took a fifth of the pass (12-25).
  let binding: ReturnType<typeof liveBindingContext> | undefined;
  return { store: (require('../gate-desk/live.js') as typeof import('../gate-desk/live.js')).liveDeskStore(stateRoot), repo: HQ_REPO_DIR,
    metaFile: join(butlerHome(stateRoot), 'pr-meta.json'), open: () => liveFactsSources(stateRoot, version, items, merged, binding ??= liveBindingContext(stateRoot, items)),
    budgetMs: localBatchSec * 1000, restMax: localRestMax, undoRoot: undoStoreRoot }; // not-policy: unit conversion
}

/** The read that the last tick asked for, in a process of its own. */
export function liveFactsReader(stateRoot: string) {
  return readWantedFacts(butlerHome(stateRoot), ({ version, prs }) => collectLocalFacts(
    liveFactsBatch(stateRoot, version, listChecklist(version).items, readGreenTriageSources({ binding: () => undefined }).merged), prs),
  loadPrFactsCachePolicy().localTotalSec * 1000, liveInstallProbe()); // not-policy: unit conversion
}
