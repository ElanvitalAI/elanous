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

/** REVIEW-AUTHORS-REST-FALLBACK: a spent GraphQL quota is not an unknown author. 12-22 14:27–14:57: `pr view` failed for every caller, so
 *  all 13 loop reviews ended before they started while the REST quota was almost untouched. REVIEW-READS-REST-FIRST: REST is asked first, so
 *  a review does not spend the shared GraphQL quota (spent again 12-24 01h). Both reads fail → null (no guess). */
export function readAuthorSource(pr: number, run: (args: string[]) => { readonly ok: boolean; readonly stdout?: unknown }): ReturnType<typeof authorSource> | null {
  const read = (args: string[]): string | null => { const r = run(args); return r.ok ? String(r.stdout ?? '') : null; };
  const pull = read(['api', `repos/{owner}/{repo}/pulls/${pr}`]);
  const commits = pull === null ? null : read(['api', `repos/{owner}/{repo}/pulls/${pr}/commits?per_page=100`]);
  if (pull !== null && commits !== null) try {
    const p = JSON.parse(pull) as { title?: string; body?: string | null; head: { ref: string; sha: string } };
    const rows = JSON.parse(commits) as Array<{ commit: { message: string } }>;
    return authorSource(JSON.stringify({ headRefName: p.head.ref, headRefOid: p.head.sha, title: p.title ?? '', body: p.body ?? '',
      commits: rows.map(c => ({ messageHeadline: c.commit.message, messageBody: '' })) }));
  } catch { return null; }
  const view = read(['pr', 'view', String(pr), '--json', authorFields]);
  if (view === null) return null;
  try { return authorSource(view); } catch { return null; }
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
