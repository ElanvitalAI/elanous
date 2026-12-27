import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GOVERNOR_EXIT, graphqlOwnLimit } from '../kit/gh-governor/index.js';
import { loadInterRoundPolicy } from '../kit/review-loop/inter-round.js';

type Gh = (args: string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string };
interface RestPull {
  number?: number;
  title?: string; body?: string | null; state?: string; merged?: boolean; merge_commit_sha?: string | null; html_url?: string;
  head?: { sha?: string; ref?: string; repo?: { name?: string; full_name?: string; owner?: { login?: string } } | null };
  base?: { sha?: string; ref?: string; repo?: { full_name?: string } };
}

/** `gh pr view --json` names answered by one REST pull object. A name that is not here is never guessed. */
const FROM_REST: Record<string, (p: RestPull) => unknown> = {
  number: p => p.number, title: p => p.title, body: p => p.body ?? '', url: p => p.html_url,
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
 *  the GraphQL budget that all callers share. REVIEW-READS-REST-FIRST (12-24 01h: spent again, 331 of its calls were reviews reading facts
 *  that one REST read holds): REST is asked first and GraphQL only when REST does not answer. Each call reads again, so a head that moves
 *  between two reads is still seen. Only a refusal of both reads is a spent budget; REST failing another way (502, 404) is named as that. */
export function prViewOverRest(gh: Gh, log: (event: string, data: Record<string, unknown>) => void, once?: PrViewOnce, placed = false): Gh {
  const ask: Gh = (args, timeoutMs) => {
    const [noun, verb, pr, flag, list] = args, fields = (list ?? '').split(',');
    refusals.delete(read);
    if (noun !== 'pr' || verb !== 'view' || args.length !== 5 || flag !== '--json' || !/^\d+$/.test(pr ?? '') || !fields.every(name => Object.hasOwn(FROM_REST, name))) return gh(args, timeoutMs);
    const rest = gh(['api', `repos/{owner}/{repo}/pulls/${pr}`], timeoutMs);
    let pull: RestPull | undefined;
    try { if (rest.status === 0) pull = JSON.parse(rest.stdout) as RestPull; } catch { /* an unreadable answer is no answer */ }
    if (typeof pull?.head?.sha === 'string') return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.map(name => [name, FROM_REST[name]!(pull!)]))), stderr: '' };
    if (placed) {
      log('review.pr-view-rest-unavailable', { pr, reason: rest.stderr.trim() || 'no readable answer' });
      return { status: rest.status || 1, stdout: '', stderr: rest.stderr.trim() || `pull ${pr} over REST: no readable answer` };
    }
    const view = gh(args, timeoutMs);
    // GitHub's refusal of GraphQL itself says as little about REST as our own (12-23 10:03: a review on every server died on the first refused call).
    if (view.status !== GOVERNOR_EXIT && !(view.status !== 0 && graphqlOwnLimit(view.stderr.trim()))) return view;
    // GitHub's hourly REST limit, met before our governor knows of it, is a spent budget too (12-23 13:54: a server has no pause of its own).
    if (rest.status === GOVERNOR_EXIT || (rest.status !== 0 && /API rate limit (?:already )?exceeded/i.test(rest.stderr))) { refusals.set(read, view.stderr.trim()); return view; }
    return { status: rest.status || 1, stdout: '', stderr: rest.stderr.trim() || `pull ${pr} over REST: no readable answer` };
  };
  const read: Gh = once ? onePrView(ask, once, log, placed) : (args, timeoutMs) => ask(args, timeoutMs);
  return read;
}

/** `pr view` fields that one question brings home: everything REST can answer too. */
export const PR_VIEW_FIELDS: readonly string[] = Object.keys(FROM_REST);
export interface PrViewOnce {
  /** What the machine that sent this review already read about the PR; undefined = nothing usable. */
  readonly handed?: (pr: string) => Record<string, unknown> | undefined;
}

/** REVIEW-PR-FACTS-ONCE (12-23 13:54 KST: every review on a server died as «PR head could not be read»): one review asked GitHub about the
 *  same PR five times with five field lists, and all machines share one hourly allowance. The first question asks for every field and the
 *  others read that answer. Local head questions read GitHub again. Placed reviews keep the complete handed answer and independently
 *  compare its head against the live source branch; a moved branch must not turn into a verdict for the old head. */
function onePrView(ask: Gh, once: PrViewOnce, log: (event: string, data: Record<string, unknown>) => void, placed: boolean): Gh {
  const known = new Map<string, Record<string, unknown>>();
  return (args, timeoutMs) => {
    const [noun, verb, pr = '', flag, list = ''] = args, fields = list.split(',');
    if (noun !== 'pr' || verb !== 'view' || args.length !== 5 || flag !== '--json' || !/^\d+$/.test(pr) || !fields.every(f => PR_VIEW_FIELDS.includes(f))) return ask(args, timeoutMs);
    const say = (view: Record<string, unknown>) => ({ status: 0, stderr: '', stdout: JSON.stringify(Object.fromEntries(fields.map(f => [f, view[f]]))) });
    const had = known.get(pr);
    if (had && (placed || !fields.includes('headRefOid'))) return say(had);
    const handed = had ? undefined : once.handed?.(pr);
    if (handed) { log('review.pr-view-handed', { pr }); known.set(pr, handed); return say(handed); }
    if (placed && !had) log('review.pr-view-handed-unavailable', { pr, reason: 'missing, unreadable, stale or incomplete PR facts' });
    const r = ask(['pr', 'view', pr, '--json', PR_VIEW_FIELDS.join(',')], timeoutMs);
    if (r.status !== 0) return r;
    try { const view = JSON.parse(r.stdout) as Record<string, unknown>; known.set(pr, view); return say(view); } catch { return r; }
  };
}

/** The file one machine hands to another with a review: `<outbox>/pr-view/<pr>.json`. */
export const prViewFile = (outbox: string, pr: string | number): string => join(outbox, 'pr-view', `${pr}.json`);
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
/** A partial or malformed handoff is no answer: never mix stale and freshly read PR fields. */
function completeView(view: Record<string, unknown> | undefined): boolean {
  if (!view || typeof view.title !== 'string' || typeof view.body !== 'string' ||
      typeof view.headRefOid !== 'string' || !OID.test(view.headRefOid) ||
      typeof view.baseRefOid !== 'string' || !OID.test(view.baseRefOid) ||
      typeof view.headRefName !== 'string' || !view.headRefName ||
      typeof view.baseRefName !== 'string' || !view.baseRefName ||
      !['OPEN', 'CLOSED', 'MERGED'].includes(String(view.state)) ||
      typeof view.isCrossRepository !== 'boolean' ||
      typeof (view.headRepository as { name?: unknown } | null)?.name !== 'string' || !(view.headRepository as { name: string }).name ||
      typeof (view.headRepositoryOwner as { login?: unknown } | null)?.login !== 'string' || !(view.headRepositoryOwner as { login: string }).login ||
      typeof view.url !== 'string') return false;
  try { return new URL(view.url).protocol === 'https:'; } catch { return false; }
}
export function handedPrView(outbox: string | null, now: () => number = Date.now): NonNullable<PrViewOnce['handed']> {
  return pr => {
    if (!outbox) return undefined;
    try {
      const { at, view } = JSON.parse(readFileSync(prViewFile(outbox, pr), 'utf8')) as { at: number; view: Record<string, unknown> };
      return Math.abs(now() - at) <= loadInterRoundPolicy(process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY || undefined).handedViewMaxAgeMs && completeView(view) ? view : undefined;
    } catch { return undefined; }
  };
}
