/** E4 sim auto-link — a passing Gate Desk sim-scene job becomes a receipt line only for a cited, cell-bound, landed PR (kit, not supervisor TS). */
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { boundPrs } from '../../land-graph/pr-binding.js';
import { GREEN_RULES, type CellIn, type PrFacts } from '../../judge-butler/done-when.js';
import type { DeskStore, Job } from '../gate-desk/index.js';
import { assessSimEvidence, simE4Receipt } from './sim-evidence.js';

export type SimLinkPr = { readonly pr: number; readonly head: string; readonly scenes: readonly string[]; readonly diffScenes: readonly string[] };

/** The scenes the cell's CURRENT criterion needs on its cited, cell-bound, landed PRs — null when none is required or no PR qualifies. */
export function requiredSimRuns(cell: CellIn, facts: ReadonlyMap<number, PrFacts>): {
  readonly prs: SimLinkPr[]; readonly missing: Extract<ReturnType<typeof assessSimEvidence>, { need: 'missing' }>;
} | null {
  const cited = evidencePrRefs(cell.evidence ?? '').filter(pr => facts.get(pr)?.merged);
  const own = boundPrs(cell.id, cited, pr => facts.get(pr)?.binding ?? null, GREEN_RULES.prBinding).bound;
  const prs = own.flatMap(pr => {
    const f = facts.get(pr)!;
    return f.ledgerHead && f.ledgerHead === f.landedHead
      ? [{ pr, head: f.ledgerHead, scenes: f.scenes ?? [], diffScenes: f.diffScenes ?? [] }] : [];
  });
  if (!prs.length) return null;
  const missing = assessSimEvidence({ cellId: cell.id, criterion: cell.doneCriterion ?? '', e4Line: null, prs }, { summaries: [] });
  if (missing.need !== 'missing' || !missing.runs?.scenes.length) return null;
  return { prs, missing };
}

/** The passed scene runs of one version, by cell. The desk moves an ended run to its archive after a day (12-29: 1,010 passed runs of 686 cells in
 *  its first minutes), and a proof does not grow old by that: the archive is read too. A run that stands in the live list again counts as it stands there. */
export function passedSceneRuns(store: Pick<DeskStore, 'archived'>, live: readonly Job[], by: string, version: string): Map<string, Job[]> {
  const here = new Set(live.map(job => job.key)), runs = new Map<string, Job[]>();
  for (const job of [...live, ...(store.archived?.(by, 'sim-scene') ?? []).filter(job => !here.has(job.key))]) {
    const cell = job.params.cell;
    if (job.kind !== 'sim-scene' || job.by !== by || job.params.version !== version || !cell || !job.result?.simHead || job.result.rc !== 0 || job.status !== 'done') continue;
    runs.set(cell, [...(runs.get(cell) ?? []), job]);
  }
  return runs;
}

/** Only a cited, cell-bound PR with a real landing can supply a scene receipt. */
export function linkedSimEvidence(
  cell: CellIn, version: string, facts: ReadonlyMap<number, PrFacts>,
  jobs: readonly Job[], previousIds: readonly string[] = [],
): string[] {
  const req = requiredSimRuns(cell, facts);
  if (!req) return [];
  const { prs, missing } = req;
  const accepted = [cell.id, ...previousIds];
  const lines = jobs.flatMap(job => {
    if (!missing.runs!.scenes.some(s => s.world === job.params.world && s.scene === job.params.scene)) return [];
    const target = prs.find(p => String(p.pr) === job.params.pr);
    if (!target) return [];
    const receiptCell = accepted.find(id => id === job.params.cell);
    if (!receiptCell) return [];
    const line = simE4Receipt(job, { cell: receiptCell, version, pr: target.pr, head: target.head });
    return line ? [line] : [];
  });
  return [...new Set(lines)];
}
