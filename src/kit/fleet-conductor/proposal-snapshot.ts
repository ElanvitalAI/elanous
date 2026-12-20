import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';

export type ProposalPr = Omit<OpenPrRecord, 'files'>;
export type EndedParent = Pick<ProposalPr, 'number' | 'state' | 'headRefName' | 'isCrossRepository'>;

/** Absence from the open snapshot is never a verdict. Resolve only missing
 * parents, in governed GraphQL batches, and ignore partial or reopened rows. */
export function endedParents(ids: readonly number[], batch: number, run: (args: string[]) => string | null) {
  const ended = new Map<number, EndedParent>();
  if (!Number.isSafeInteger(batch) || batch < 1) return ended;
  for (let i = 0; i < ids.length; i += batch) {
    const page = ids.slice(i, i + batch);
    const fields = page.map(n => `p${n}:pullRequest(number:${n}){number state headRefName isCrossRepository}`);
    const query = `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${fields.join(' ')}}}`;
    try {
      const raw = run(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', 'query=' + query]);
      if (!raw) break;
      const result = JSON.parse(raw);
      if (result.errors) continue;
      for (const n of page) {
        const p = result.data?.repository?.['p' + n];
        if (p?.number === n && (p.state === 'MERGED' || p.state === 'CLOSED')) ended.set(n, p);
      }
    } catch { break; }
  }
  return ended;
}
