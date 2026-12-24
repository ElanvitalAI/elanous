// PR-READ-OVER-REST — what the conductor asks about one pull request, answered by REST first. On 12-24 its `gh pr view` took 2,117 of the 3,000
// GraphQL questions HQ may ask in an hour, and in the next hour the reads were refused. REST has an allowance of its own and answers every name asked here.
// Observation: the gh ledger (kind rest · caller fleet-conductor). Recovery: no whole answer from REST = the GraphQL question as before.

export type GhAsk = (args: string[], timeoutMs?: number) => { ok: boolean; stdout: string; stderr: string };

export const PR_VIEW_NAMES = 'state,isDraft,headRefOid,headRefName,baseRefName,title,body,labels,createdAt,updatedAt,isCrossRepository,changedFiles';

interface RestPull {
  state?: string; merged?: boolean; draft?: boolean; title?: string; body?: string | null; created_at?: string; updated_at?: string; changed_files?: number;
  labels?: { name?: string }[]; head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null }; base?: { ref?: string; repo?: { full_name?: string } };
}

/** The REST object under the names of `gh pr view --json`. null = something is missing: who owns the branch of a deleted fork is not known here, never guessed. */
export function prViewFromRest(text: string): string | null {
  let p: RestPull | null;
  try { p = JSON.parse(text) as RestPull | null; } catch { return null; }
  const from = p?.head?.repo?.full_name, to = p?.base?.repo?.full_name;
  if (!p || !from || !to || !p.head?.sha || !p.head.ref || !p.base?.ref || typeof p.merged !== 'boolean' || (p.state !== 'open' && p.state !== 'closed')
    || typeof p.draft !== 'boolean' || !Array.isArray(p.labels) || typeof p.changed_files !== 'number') return null;
  return JSON.stringify({ state: p.merged ? 'MERGED' : p.state.toUpperCase(), isDraft: p.draft, headRefOid: p.head.sha, headRefName: p.head.ref, baseRefName: p.base.ref,
    title: p.title, body: p.body ?? '', labels: p.labels, createdAt: p.created_at, updatedAt: p.updated_at, isCrossRepository: from !== to, changedFiles: p.changed_files });
}

/** One pull request as `gh pr view --json` prints it. Both questions together stay inside the caller's time. */
export function askPrView(gh: GhAsk, pr: number, timeoutMs?: number, clock: () => number = () => performance.now()): { text: string | null; fault: string | null } {
  const start = clock(), rest = gh(['api', `repos/{owner}/{repo}/pulls/${pr}`], timeoutMs), text = rest.ok ? prViewFromRest(rest.stdout) : null;
  if (text) return { text, fault: null };
  const left = timeoutMs === undefined ? undefined : Math.floor(timeoutMs - (clock() - start));
  if (left !== undefined && left <= 0) return { text: null, fault: rest.stderr || `pull ${pr}: no answer in time` };
  const r = gh(['pr', 'view', String(pr), '--json', PR_VIEW_NAMES], left);
  return r.ok ? { text: r.stdout, fault: null } : { text: null, fault: r.stderr };
}
