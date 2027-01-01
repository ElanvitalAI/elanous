// ONE-HEAD-ONE-PR — S: HQ ships a mission's branch as `capsule/<mission>` and opens its PR. C: a mission may already have pushed its own
// branch and opened the PR; on 12-23 six commits stood in two PRs each. Q: which PR does HQ use? A: the open PR whose branch stands at
// the same commit. Observed: the receipt names that PR. Judged by: the remote's own branch list. Recovery: an unreadable answer refuses the
// shipment, and the caller tries again; it is never read as «no PR». An answer that was cut is unreadable too: each line must be a whole
// branch line, the last one must be closed, and a remote whose base HQ just fetched has at least one.

interface Said { readonly status: number | null; readonly stdout: unknown; readonly stderr: unknown; readonly error?: Error; /** HQ just fetched a branch of this remote, so an empty list is a cut one. */ readonly mustHaveBranch: boolean }
interface GhSaid { readonly ok: boolean; readonly stdout: Buffer; readonly stderr?: unknown }

const BRANCH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?\trefs\/heads\/\S+$/;

export function openPrOfHead(head: string, refs: Said, gh: (args: string[]) => GhSaid,
  numberOf: (ok: boolean, stdout: string, stderr: string) => number | null | { error: string }): { pr?: number; url?: string; branch?: string; error?: string } {
  if (refs.status !== 0) return { error: `ls-remote: ${(String(refs.stderr ?? '').trim() || String(refs.error ?? 'no answer')).slice(0, 200)}` };
  const lines = String(refs.stdout ?? '').split('\n');
  if (lines.pop() !== '' || (lines.length === 0 && refs.mustHaveBranch) || lines.some(l => !BRANCH.test(l))) return { error: `ls-remote: unreadable branch list (${lines.length} lines)` };
  for (const line of lines) {
    const [sha, ref] = line.split('\t') as [string, string];
    if (sha !== head) continue;
    const open = gh(['pr', 'list', '--head', ref.slice('refs/heads/'.length), '--state', 'open', '--json', 'number,url', '--limit', '1']);
    const text = open.stdout.toString('utf8');
    const found = numberOf(open.ok, text, String(open.stderr ?? ''));
    if (found !== null && typeof found === 'object') return found;
    if (found !== null) return { pr: found, url: (JSON.parse(text) as Array<{ url?: string }>)[0]?.url, branch: ref.slice('refs/heads/'.length) };
  }
  return {};
}

/** COREFIX-50954: HQ opened the PR of this branch, its answer was lost, and more happened to the PR before HQ was asked again. `held` = the
 *  PR already has this commit (its own head, or under commits somebody put on top), whatever its state: that PR is the receipt and nothing
 *  is to be pushed. An open PR without the commit is the one to push to. An ended PR without it is not an answer: the branch name was used
 *  again for other work. An answer that is not a whole PR list, or a PR head that cannot be read, is an error, never «no PR». */
export function prOfBranch(head: string, branch: string, gh: (args: string[]) => GhSaid, holds: (pr: number, prHead: string) => boolean | null): { pr?: number; url?: string; held?: boolean; error?: string } {
  const said = gh(['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,url,state,headRefOid']);
  if (!said.ok) return { error: `gh pr list: ${String(said.stderr ?? '').trim().slice(-160) || 'failed'}` };
  let rows: Array<{ number?: unknown; url?: unknown; state?: unknown; headRefOid?: unknown } | null>;
  try { rows = JSON.parse(said.stdout.toString('utf8')); } catch { return { error: 'gh pr list: answer is not JSON' }; }
  if (!Array.isArray(rows)) return { error: 'gh pr list: answer is not a PR list' };
  if (rows.some(r => !Number.isSafeInteger(r?.number) || typeof r?.state !== 'string' || typeof r.headRefOid !== 'string')) return { error: 'gh pr list: a PR row without a number, a state or a head' };
  const prs = rows as Array<{ number: number; url?: unknown; state: string; headRefOid: string }>;
  const say = (r: typeof prs[number], held: boolean) => ({ pr: r.number, url: typeof r.url === 'string' ? r.url : undefined, held });
  const open = prs.find(r => r.state === 'OPEN');
  if (open) {
    const held = open.headRefOid === head || holds(open.number, open.headRefOid);
    return held === null ? { error: `gh pr list: the head of PR #${open.number} could not be read` } : say(open, held);
  }
  const same = prs.find(r => r.headRefOid === head);
  if (same) return say(same, true);
  for (const r of prs) {
    const held = holds(r.number, r.headRefOid);
    if (held === null) return { error: `gh pr list: the head of ended PR #${r.number} could not be read` };
    if (held) return say(r, true);
  }
  return {};
}
