import type { CheckResult } from '../../land-graph/train/body.js';
export interface UnionAcceptancePorts {
  view(): Promise<{ number: number; headRefOid: string; url: string; state: string; mergeCommit?: { oid: string } | null }>;
  cheap(): Promise<CheckResult>;
  land(): Promise<{ landed: { pr: number; head: string; mergeSha?: string }[] }>;
  /** May the union start the train for this PR? No: the open PR is the result and the check lane lands it. */
  owns(pr: number): boolean;
  wait(): Promise<void>;
  now(): number;
}
/** Opening a PR is not acceptance. The normal train owns review, checks and the merge. */
export async function acceptUnion(pr: number, head: string, p: UnionAcceptancePorts, timeoutMs: number) {
  const deadline = p.now() + timeoutMs;
  while (p.now() < deadline) {
    const before = await p.view();
    if (before.number !== pr || before.headRefOid !== head || before.state !== 'OPEN') throw Error('Union PR identity changed');
    const check = await p.cheap();
    if (check.verdict === 'red') throw Error(`Union cheap checks failed: ${check.detail}`);
    if (!p.owns(pr)) return { pr, head, url: before.url, checks: `${check.verdict}: ${check.detail}`, landed: false as const };
    if (check.verdict === 'unmeasured') { await p.wait(); continue; }
    const landed = (await p.land()).landed;
    if (landed.length !== 1 || landed[0]!.pr !== pr || landed[0]!.head !== head) throw Error('Union landing not accepted; retain PR for normal recovery');
    const after = await p.view();
    if (after.number !== pr || after.headRefOid !== head || after.state !== 'MERGED' || !after.mergeCommit?.oid
        || after.mergeCommit.oid !== landed[0]!.mergeSha) throw Error('Union merge receipt mismatch');
    return { pr, head, url: after.url, mergeSha: after.mergeCommit.oid, checks: check.detail, landed: true as const };
  }
  throw Error('Union acceptance timed out; retain PR for normal recovery');
}
