/** E4 sim auto-link — a passing Gate Desk sim-scene job becomes a receipt line only for a cited, cell-bound, landed PR (kit, not supervisor TS). */
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { boundPrs } from '../../land-graph/pr-binding.js';
import { GREEN_RULES, type CellIn, type PrFacts } from '../../judge-butler/done-when.js';
import type { Job } from '../gate-desk/index.js';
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
