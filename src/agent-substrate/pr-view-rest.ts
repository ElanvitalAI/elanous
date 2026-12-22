import { GOVERNOR_EXIT } from '../kit/gh-governor/index.js';

type Gh = (args: string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string };
interface RestPull {
  title?: string; body?: string | null; state?: string; merged?: boolean; merge_commit_sha?: string | null; html_url?: string;
  head?: { sha?: string; ref?: string; repo?: { name?: string; full_name?: string; owner?: { login?: string } } | null };
  base?: { sha?: string; ref?: string; repo?: { full_name?: string } };
}

/** `gh pr view --json` names answered by one REST pull object. A name that is not here is never guessed. */
const FROM_REST: Record<string, (p: RestPull) => unknown> = {
  title: p => p.title, body: p => p.body ?? '', url: p => p.html_url,
  state: p => p.merged ? 'MERGED' : p.state?.toUpperCase(),
  mergeCommit: p => p.merged && p.merge_commit_sha ? { oid: p.merge_commit_sha } : null,
  headRefOid: p => p.head?.sha, headRefName: p => p.head?.ref,
  baseRefOid: p => p.base?.sha, baseRefName: p => p.base?.ref,
  // The fork of a merged or open PR may be gone (repo null): who owns the head is then unknown, not «ours».
  isCrossRepository: p => p.head?.repo?.full_name && p.base?.repo?.full_name ? p.head.repo.full_name !== p.base.repo.full_name : undefined,
  headRepository: p => p.head?.repo?.name ? { name: p.head.repo.name } : undefined,
  headRepositoryOwner: p => p.head?.repo?.owner?.login ? { login: p.head.repo.owner.login } : undefined,
};

const refusals = new WeakMap<Gh, string>();
/** Why the last PR read through `gh` was refused by our own GitHub budget; undefined when it was answered or failed another way. */
export const budgetRefusal = (gh: Gh): string | undefined => refusals.get(gh);

/** REVIEW-PR-FACTS-REST (12-22 16:54 KST): every review from one pane died as «PR and source branch disagree» because `gh pr view` spends
 *  the GraphQL budget that all agents of the pane share. The governor's refusal is answered by one REST read of the same PR; each call
 *  reads again, so a head that moves between two reads is still seen. When REST fails for another reason (502, 404), that failure is the
 *  answer; only a refusal of both reads is a spent budget. */
export function prViewOverRest(gh: Gh, log: (event: string, data: Record<string, unknown>) => void): Gh {
  const read: Gh = (args, timeoutMs) => {
    const first = gh(args, timeoutMs);
    const [noun, verb, pr, flag, list] = args;
    refusals.delete(read);
    if (first.status !== GOVERNOR_EXIT || noun !== 'pr' || verb !== 'view' || args.length !== 5 || flag !== '--json' || !/^\d+$/.test(pr ?? '')) return first;
    refusals.set(read, first.stderr.trim());
    const fields = (list ?? '').split(',');
    if (!fields.every(name => Object.hasOwn(FROM_REST, name))) return first;
    const rest = gh(['api', `repos/{owner}/{repo}/pulls/${pr}`], timeoutMs);
    let pull: RestPull | undefined;
    try { if (rest.status === 0) pull = JSON.parse(rest.stdout) as RestPull; } catch { /* an unreadable answer is no answer */ }
    log('review.pr-view-rest', { pr, fields, ok: !!pull });
    if (rest.status === GOVERNOR_EXIT) return first;
    refusals.delete(read);
    return pull ? { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.map(name => [name, FROM_REST[name]!(pull!)]))), stderr: '' }
      : { status: rest.status || 1, stdout: '', stderr: rest.stderr.trim() || `pull ${pr} over REST: no readable answer` };
  };
  return read;
}
