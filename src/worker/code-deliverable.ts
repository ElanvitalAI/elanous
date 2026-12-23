import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CodeDeliverable {
  kind: 'CODE'; branch: string; base: string; head: string; files: string[];
  tests: { head: string; command: string; exitCode: number; receipt: string };
}
export type CodeGit = (args: readonly string[]) => string;
export const CODE_RECEIPT = 'code-deliverable.json';
export const CODE_INSTRUCTION = `Return CODE, not a member PR. Commit your work on the branch you are on (a new branch when HEAD is detached). Do not push it: the push check can take longer than one command may, so the fleet pushes your commit after you end your turn. Write ${CODE_RECEIPT} in ELANOUS_ELAN_ARTIFACTS as JSON: {kind:"CODE",branch,base,head,files,tests:{head,command,exitCode:0,receipt}}. base/head are full commit SHAs; files are the exact changed paths; tests record the command and output at head. Never rewrite a remote branch. When the base commit already does everything the goal asks: change and commit nothing, write no ${CODE_RECEIPT}, and give the line \`already-on-main: <path>:<line>\` for the code that does it.`;

/** What the body says is there already: `already-on-main: <path>:<line>`, each place read from the unchanged folder. null = it does not say so, or a
 *  place it names is not there. The claim closes no cell: HQ still looks for the green scene on main (harvest-outcomes.ts). */
export function alreadyThere(reply: string, read: (path: string) => string | null): string | null {
  const places = [...reply.matchAll(/^\W*already-on-main:(.+)$/gimu)].flatMap(m => [...m[1]!.matchAll(/([\w@./-]*\w):(\d+)/gu)].map(p => [p[1]!, Number(p[2])] as const));
  if (!places.length) return null;
  const there = places.every(([path, line]) => { const text = path.startsWith('/') || path.includes('..') ? null : read(path); return text !== null && line >= 1 && !!text.split('\n')[line - 1]?.trim(); });
  return there ? places.map(([path, line]) => `${path}:${line}`).join(', ') : null;
}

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

/** Where a push of this folder goes. A server fetches from a copy of the remote that is hours old, so a branch it has just pushed is read here. */
const pushedTo = (git: CodeGit): string => { try { return git(['remote', 'get-url', '--push', 'origin']).trim() || 'origin'; } catch { return 'origin'; } };

/** The same checks, and the branch on origin is at that head. */
export const validateCodeDeliverable = (raw: unknown, base: string, git: CodeGit): CodeDeliverable => checkSlice(raw, base, git, d => {
  const at = pushedTo(git), remote = git(['ls-remote', '--exit-code', '--heads', at, `refs/heads/${d.branch}`]).trim().split(/\s+/);
  if (remote[0] !== d.head || remote[1] !== `refs/heads/${d.branch}`) throw new Error('CODE branch head does not match origin');
  git(['fetch', '--no-tags', at, `refs/heads/${d.branch}`]);
});

/** On a server that hands its work to HQ, a slice ends as a commit on the member's own local branch: nothing leaves the server, and nothing is
 *  asked of the remote, also when the server could. HQ takes the branch from here (captain-code.ts). */
export function keepCodeDeliverable(raw: unknown, base: string, git: CodeGit): CodeDeliverable {
  const d = checkSlice(raw, base, git), ref = `refs/heads/${d.branch}`;
  if (git(['for-each-ref', '--format=%(objectname)', ref]).trim() !== d.head) git(['update-ref', ref, d.head]);
  return d;
}

/** Push the member's committed slice when origin is not at its head. A receipt that does not hold is refused before anything leaves this
 *  host. `git` pushes through the capsule's push check, without force. */
export function pushCodeDeliverable(dir: string, base: string, git: CodeGit): void {
  const d = checkSlice(JSON.parse(readFileSync(join(dir, CODE_RECEIPT), 'utf8')), base, git);
  if (git(['ls-remote', '--heads', pushedTo(git), `refs/heads/${d.branch}`]).trim().split(/\s+/)[0] !== d.head) git(['push', 'origin', `${d.head}:refs/heads/${d.branch}`]);
}

export function fileCodeDeliverable(dir: string, base: string, git: CodeGit, check = validateCodeDeliverable): CodeDeliverable {
  const d = check(JSON.parse(readFileSync(join(dir, CODE_RECEIPT), 'utf8')), base, git);
  writeFileSync(join(dir, 'code-deliverable.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1',
    id: 'code.deliverable', kind: 'doc', title: 'Validated CODE deliverable', path: CODE_RECEIPT,
    producedBy: { elan: 'child-harness', template: 'code', role: 'make' }, version: 1, facts: { branch: d.branch, head: d.head } }));
  return d;
}

/** A body that changed nothing hands over what it found: the next body may trust a file, never a sentence. */
export function fileNothingToChange(dir: string, base: string, there: string): void {
  writeFileSync(join(dir, 'already-on-main.json'), `${JSON.stringify({ base, places: there.split(', ') })}\n`);
  writeFileSync(join(dir, 'already-on-main.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1',
    id: 'code.already-on-main', kind: 'doc', title: 'The code that was there already', path: 'already-on-main.json',
    producedBy: { elan: 'child-harness', template: 'code', role: 'make' }, version: 1, facts: { base } }));
}
