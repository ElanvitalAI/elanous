// Who made a repair, from the mission records alone. A person who asks for a proof can type any conversation; the record of the mission
// that was given the repair's own branch cannot be typed. A repair without such a record (another machine, a hand without a mission) has no
// known maker conversation, and then only a reader of another company counts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface HeadBranch { readonly repo: string; readonly branch: string }
export interface RepairMaker { readonly mission: string; readonly conversation: string; readonly brain: string }
type Saved = { missionId?: string; agent?: string; answeredModel?: string; session?: { id?: string }; pushScope?: { repo?: string; branch?: string } };

/** Every mission that was given this branch. Null when there is none, or when one of them kept no conversation: then nobody is known for sure. */
export function repairMakers(stateRoot: string, head: HeadBranch | null): readonly RepairMaker[] | null {
  if (!head?.branch || !head.repo) return null;
  const dir = join(stateRoot, 'agent-missions'), makers: RepairMaker[] = [];
  let names: string[];
  try { names = readdirSync(dir); } catch { return null; }
  for (const name of names.filter((file) => /^[^.]+\.json$/u.test(file))) {
    let saved: Saved;
    // A record that cannot be read may be the maker's own.
    try { saved = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Saved; } catch { return null; }
    if (saved.pushScope?.branch !== head.branch || saved.pushScope.repo !== head.repo) continue;
    const conversation = saved.session?.id?.trim(), brain = saved.answeredModel?.trim() || saved.agent?.trim();
    if (!conversation || !brain) return null;
    makers.push({ mission: saved.missionId ?? name.slice(0, -5), conversation, brain });
  }
  return makers.length ? makers : null;
}

/** The branch a pull request was made from; null for a fork or when GitHub does not answer. */
export function headBranchOf(gh: (args: string[]) => { status: number | null; stdout: string }, pr: number): HeadBranch | null {
  const read = gh(['api', `repos/{owner}/{repo}/pulls/${pr}`]);
  if (read.status !== 0) return null;
  try {
    const { head, base } = JSON.parse(read.stdout) as { head?: { ref?: string; repo?: { full_name?: string } | null }; base?: { repo?: { full_name?: string } } };
    const repo = head?.repo?.full_name;
    return head?.ref && repo && repo === base?.repo?.full_name ? { repo, branch: head.ref } : null;
  } catch { return null; }
}
