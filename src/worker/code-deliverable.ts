import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CodeDeliverable {
  kind: 'CODE'; branch: string; base: string; head: string; files: string[];
  tests: { head: string; command: string; exitCode: number; receipt: string };
}
export type CodeGit = (args: readonly string[]) => string;
export const CODE_RECEIPT = 'code-deliverable.json';
export const CODE_INSTRUCTION = `Return CODE, not a member PR. Commit your work on the branch you are on (a new branch when HEAD is detached). Do not push it: the push check can take longer than one command may, so the fleet pushes your commit after you end your turn. Write ${CODE_RECEIPT} in ELANOUS_ELAN_ARTIFACTS as JSON: {kind:"CODE",branch,base,head,files,tests:{head,command,exitCode:0,receipt}}. base/head are full commit SHAs; files are the exact changed paths; tests record the command and output at head. Never rewrite a remote branch.`;

/** The receipt, the commit range, the exact file inventory and the test receipt at that head. */
function checkSlice(raw: unknown, base: string, git: CodeGit, published?: (d: CodeDeliverable) => void): CodeDeliverable {
  const d = raw as CodeDeliverable;
  const sha = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
  if (d?.kind === 'CODE' && sha(d.base) && d.base !== base) throw new Error(`CODE is on the wrong base: delivered ${d.base}, this member started at ${base}. Put only your own changes on ${base} and push them to a new branch name`);
  if (!d || d.kind !== 'CODE' || typeof d.branch !== 'string' || d.branch.startsWith('-') || !sha(d.base) || !sha(d.head)
      || d.base !== base || d.head === base || !Array.isArray(d.files) || !d.files.length || !d.files.every(f => typeof f === 'string')
      || !d.tests || d.tests.head !== d.head || d.tests.exitCode !== 0 || typeof d.tests.command !== 'string' || !d.tests.command.trim()
      || typeof d.tests.receipt !== 'string' || !d.tests.receipt.trim()) throw new Error('Invalid CODE range, files or test receipt');
  git(['check-ref-format', `refs/heads/${d.branch}`]);
  published?.(d);
  git(['merge-base', '--is-ancestor', base, d.head]);
  if (Number(git(['rev-list', '--count', `${base}..${d.head}`]).trim()) < 1) throw new Error('CODE has no commits');
  const files = git(['diff', '--name-only', '-z', base, d.head]).split('\0').filter(Boolean).sort();
  const listed = [...new Set(d.files)].sort();
  if (JSON.stringify(files) !== JSON.stringify(listed)) {
    const extra = files.filter(f => !listed.includes(f)), missing = listed.filter(f => !files.includes(f));
    throw new Error(`CODE touched files do not match commits since ${base}: ${extra.length} not listed (${extra.slice(0, 5).join(', ') || 'none'}), ${missing.length} listed but unchanged (${missing.slice(0, 5).join(', ') || 'none'}). Files you did not change mean the branch left its base commit`);
  }
  return d;
}

/** The same checks, and the branch on origin is at that head. */
export const validateCodeDeliverable = (raw: unknown, base: string, git: CodeGit): CodeDeliverable => checkSlice(raw, base, git, d => {
  const remote = git(['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${d.branch}`]).trim().split(/\s+/);
  if (remote[0] !== d.head || remote[1] !== `refs/heads/${d.branch}`) throw new Error('CODE branch head does not match origin');
  git(['fetch', '--no-tags', 'origin', `refs/heads/${d.branch}`]);
});

/** Push the member's committed slice when origin is not at its head. A receipt that does not hold is refused before anything leaves this
 *  host. `git` pushes through the capsule's push check, without force. */
export function pushCodeDeliverable(dir: string, base: string, git: CodeGit): void {
  const d = checkSlice(JSON.parse(readFileSync(join(dir, CODE_RECEIPT), 'utf8')), base, git);
  if (git(['ls-remote', '--heads', 'origin', `refs/heads/${d.branch}`]).trim().split(/\s+/)[0] !== d.head) git(['push', 'origin', `${d.head}:refs/heads/${d.branch}`]);
}

export function fileCodeDeliverable(dir: string, base: string, git: CodeGit): CodeDeliverable {
  const d = validateCodeDeliverable(JSON.parse(readFileSync(join(dir, CODE_RECEIPT), 'utf8')), base, git);
  writeFileSync(join(dir, 'code-deliverable.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1',
    id: 'code.deliverable', kind: 'doc', title: 'Validated CODE deliverable', path: CODE_RECEIPT,
    producedBy: { elan: 'child-harness', template: 'code', role: 'make' }, version: 1, facts: { branch: d.branch, head: d.head } }));
  return d;
}
