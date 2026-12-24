import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { listChecklist } from '../../release-loop/checklist.js';
import { checklistEvidencePrRefs } from '../../release-loop/checklist-evidence-pr-refs.js';
import { readSchedules } from '../../release-loop/feature-store.js';
import { readRoster, rosterRank } from '../work-pull/index.js';
import type { Job } from './index.js';

export interface DeskPriority {
  tier: number;
  cut: number;
  rank?: number;
  version: string;
  cell: string;
}

/** Match PR-only asks through all explicit evidence references. A later board
 * can cite the same PR, so retain the strongest live match, independent of scan order. */
export function deskPriorities(root: string, now: number, jobs: readonly Job[]): Map<string, DeskPriority> {
  const result = new Map<string, DeskPriority>();
  if (!existsSync(join(root, 'release', 'features.sqlite'))) return result;
  const ledger = readRoster(root);
  const byPr = new Map<string, Job[]>();
  const byCell = new Map<string, Job[]>();
  for (const job of jobs) {
    const { pr, cell } = job.params;
    const index = cell ? byCell : byPr;
    const key = cell || pr;
    if (key) index.set(key, [...(index.get(key) ?? []), job]);
  }
  for (const { version, cutAt } of readSchedules(root)) {
    const cut = Date.parse(cutAt);
    if (!(cut > now)) continue;
    const ranks = rosterRank(ledger, version);
    for (const item of listChecklist(version, root).items) {
      if (item.status === 'done' || item.status === 'green' || item.kind === 'postpub' || item.disposition === 'move') continue;
      const rank = ranks?.get(item.id);
      const tier = item.must?.version === version ? 3 : item.priority === 'P0' ? 2 : rank !== undefined ? 1 : 0;
      if (!tier) continue;
      const refs = checklistEvidencePrRefs(item.evidence ?? '').explicitPrRefs;
      for (const job of [...(byCell.get(item.id) ?? []), ...refs.flatMap(pr => byPr.get(pr) ?? [])]) {
        if (job.params.version && job.params.version !== version) continue;
        const prior = result.get(job.key);
        if (!prior || tier > prior.tier || (tier === prior.tier && (cut < prior.cut ||
            (cut === prior.cut && (rank ?? Infinity) < (prior.rank ?? Infinity))))) {
          result.set(job.key, { tier, cut, rank, version, cell: item.id });
        }
      }
    }
  }
  return result;
}
