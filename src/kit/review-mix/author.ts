import { cellWriterLeasePath, fileLeaseStore, foldLeases } from '../../nexus/cell-writer-lease.js';
import { brainOf, loadWorkerProfilePolicy } from '../../worker/profile.js';
import { prCellIds, evidencePrNumbers } from '../cell-busy/index.js';
import { readSupplyLedger, supplyLedgerPath } from '../supply-requisition/ledger.js';
import { authorFamilies, type ReviewMixPolicy, type Reviewer } from './index.js';

export const authorFields = 'headRefName,commits,headRefOid,title,body';

export function authorSource(stdout: string) {
  const j = JSON.parse(stdout) as { headRefName: string; headRefOid?: string; title?: string; body?: string;
    commits: Array<{ messageHeadline?: string; messageBody?: string }> };
  if (typeof j.headRefName !== 'string' || !Array.isArray(j.commits)) throw new Error('Incomplete PR author metadata');
  // Cache only the cell links, never the raw PR body.
  return { cells: [...prCellIds(j)], branch: j.headRefName, head: j.headRefOid ?? '',
    commits: j.commits.map(c => `${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`).join('\n').slice(0, 20_000) };
}

/** Closed assignments still identify authors after the worker has returned the cell.
 * Read local evidence even on a PR metadata cache hit. A null brain is not permission to guess. */
export function reviewAuthors(root: string, pr: number, src: ReturnType<typeof authorSource>, policy: ReviewMixPolicy): string[] {
  const ind = policy.independence;
  if (!ind) return [];
  const cells = new Set(src.cells);
  const leases = [...foldLeases(fileLeaseStore(cellWriterLeasePath(root)).read()).values()].filter(row =>
    cells.has(row.cell) || row.cell === `goal:mission:${src.branch}` ||
    (/^[a-f0-9]{40}$/i.test(src.head) && row.head === src.head) || evidencePrNumbers(row.lastReceipt).includes(pr));
  for (const row of leases) cells.add(row.cell);
  const receipts = cells.size ? readSupplyLedger(supplyLedgerPath(root)).filter(row =>
    row.kind === 'receipt' && row.workKind === 'implement' && cells.has(row.goalId)) : [];
  if (!leases.length && !receipts.length) return authorFamilies(src, policy);

  const profile = loadWorkerProfilePolicy();
  if (!profile) throw new Error('Worker brain policy unavailable');
  const families = new Set<string>();
  for (const brain of [...leases.map(r => r.assignment?.brain), ...receipts.map(r => r.brain)]) {
    if (!brain) continue;
    const id = brain.trim().toLowerCase().replace(/^hq:/, '');
    const worker = brainOf(id, profile)?.family;
    const family = Object.hasOwn(ind.reviewerFamily, id) ? ind.reviewerFamily[id as Reviewer]
      : ind.brainFamily?.[id] ?? (worker && (ind.brainFamily?.[worker] ?? worker));
    if (family && Object.values(ind.reviewerFamily).includes(family)) families.add(family);
  }
  return [...families].sort();
}

export function authorRatioLine(rows: readonly (readonly string[] | undefined)[]): string {
  const measured = rows.filter(row => row !== undefined);
  const unknown = measured.filter(row => !row.length).length;
  return `Author unknown ratio: ${unknown}/${measured.length} (${measured.length ? (100 * unknown / measured.length).toFixed(1) + '%' : 'unmeasured'})`;
}
