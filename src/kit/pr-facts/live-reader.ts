/** JUDGE-TICK-SIDE-WORK-OUTSIDE: the live wiring of the facts read (facts-reader.ts), for the tick and for `eln loop butler facts`. */
import { join } from 'node:path';
import { butlerHome } from '../../judge-butler/memory.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { HQ_REPO_DIR, readGreenTriageSources } from '../../release-loop/green-triage.js';
import { liveBindingContext } from '../../land-graph/pr-binding.js';
import { OTHER_BUILD, readWantedFacts } from './facts-reader.js';
import { liveFactsSources } from './live-sources.js';
import { collectLocalFacts, type LocalFactsDeps } from './local-batch.js';
import { loadPrFactsCachePolicy } from './sign-cache.js';
import { liveInstallProbe, type InstallProbe } from '../serve-upgrade-watch/index.js';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { debug } from '../../debug/log.js';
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

/** The read that the last tick asked for, in a process of its own. A round of twenty minutes starts it from the build that the round began with. When
 *  another one was installed meanwhile, the read goes on in a process of that build. Until 12-29 it ended there, and nobody read before the next round. */
export async function liveFactsReader(stateRoot: string, probe: InstallProbe | undefined = liveInstallProbe()) {
  const report = await readWantedFacts(butlerHome(stateRoot), ({ version, prs }) => collectLocalFacts(
    liveFactsBatch(stateRoot, version, listChecklist(version).items, readGreenTriageSources({ binding: () => undefined }).merged), prs),
  loadPrFactsCachePolicy().localTotalSec * 1000, probe); // not-policy: unit conversion
  if ('error' in report && report.error === OTHER_BUILD && probe?.entry) {
    spawnElanous(['loop', 'butler', 'facts'], { stateDir: stateRoot, bin: probe.entry, detached: true, stdio: 'ignore' })
      .on('error', e => debug.log('judge-butler', 'facts-reader-start-failed', { error: String(e) })).unref();
  }
  return report;
}
