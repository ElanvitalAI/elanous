import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { gitAt, mergedOnMain } from '../../land-graph/landed-local.js';
import type { LandRepo } from '../../land-graph/land-repo.js';
import { originSlug } from '../gh-proxy/local-answer.js';
import type { OpenPrFact } from './form-source.js';

/** The synchronous gh gateway checks the shared snapshot and verifies its head with git.
 * Only a claimed open head needs a committer date. Never use a different revision's date. */
export function repairPrReader(stateRoot: string, repo: LandRepo, claimed: (pr: number) => boolean,
  gh: (args: string[], opts: { cwd?: string }) => Pick<ReturnType<typeof runGhCliWithResult>, 'ok' | 'stdout' | 'stderr' | 'refused'> = runGhCliWithResult) {
  const git = repo.root && (!repo.slug || originSlug(repo.root)?.toLowerCase() === repo.slug.toLowerCase()) ? gitAt(repo.root) : null;
  const merged = git && mergedOnMain(stateRoot, git);
  const read = (args: string[]) => {
    const r = gh(args, repo.root ? { cwd: repo.root } : {});
    if (!r.ok) throw new Error(r.refused ?? r.stderr.toString('utf8').split('\n')[0]);
    return r.stdout.toString('utf8').trim();
  };
  return async (pr: number): Promise<OpenPrFact> => {
    if (merged?.(pr)) return { state: 'MERGED', isDraft: false, headRefOid: '' };
    const { state, isDraft, headRefOid } = JSON.parse(read(['pr', 'view', String(pr),
      ...(repo.slug ? ['-R', repo.slug] : []), '--json', 'state,isDraft,headRefOid']));
    if (state !== 'OPEN' || isDraft || !claimed(pr)) return { state, isDraft, headRefOid };
    if (!/^[a-f0-9]{40}$/i.test(headRefOid)) throw new Error('Invalid repair head');
    const local = git?.(['show', '-s', '--format=%cI', headRefOid]);
    const headCommittedAt = (local?.status === 0 && local.stdout?.trim()) ||
      read(['api', `repos/${repo.slug ?? '{owner}/{repo}'}/commits/${headRefOid}`, '--jq', '.commit.committer.date']);
    if (!Number.isFinite(Date.parse(headCommittedAt))) throw new Error('Unreadable repair head date');
    return { state, isDraft, headRefOid, headCommittedAt };
  };
}
