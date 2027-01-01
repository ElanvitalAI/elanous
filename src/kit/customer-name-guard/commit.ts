// CUSTOMER-NAMES-LOST: what is built from a commit and handed to customers is looked through before it leaves, once for the whole commit.
import type { GitRun } from '../../git-fs/smart-run.js';
import { nameList, scanForNames } from './index.js';

/** Why nothing built from this commit may leave the house · null = no listed name stands in its files, or this install has no list. */
export function commitMayNotLeave(git: GitRun, commit: string | undefined, listPath: string): string | null {
  const list = nameList(listPath, () => {});
  if (list.state !== 'read') return list.state === 'none' ? null : `the list of customer names was here and is gone, with its last good copy. Put it back at ${listPath}`;
  if (!list.names.length) return null;
  if (!commit || !/^[0-9a-f]{40}$/u.test(commit)) return 'it is not known which commit this was built from, so its files could not be looked through for customer names';
  const paths = git(['ls-tree', '-r', '--name-only', '-z', commit]);
  if (paths.status !== 0) return 'the files of the release could not be looked through for customer names';
  const files = new Map<string, Set<string>>();
  const look = (path: string, text: string) => {
    for (const { label } of scanForNames({ title: path, added: [`+ ${text}`] }, list.names)) files.set(label, (files.get(label) ?? new Set()).add(path));
  };
  for (const path of paths.stdout.split('\0').filter(Boolean)) look(path, '');
  // A piece of each name finds every file that can hold it. The pieces go in as input: a command line is seen by others.
  const words = list.names.flatMap(pieces);
  const found = git(['grep', '-l', '-z', '-i', '-I', '-F', '-f', '-', commit], { input: `${words.join('\n')}\n` });
  if (found.status !== 0 && found.status !== 1) return 'the files of the release could not be looked through for customer names';
  for (const at of found.stdout.split('\0').filter(Boolean)) {
    const file = git(['show', at]);
    if (file.status !== 0) return 'the files of the release could not be looked through for customer names';
    look(at.slice(commit.length + 1), file.stdout);
  }
  return files.size ? `customer names stand in the files of the release: ${[...files].map(([label, at]) => `${label} in ${at.size} files`).join(' · ')}` : null;
}

/** What git is asked for: git may not know that É and é are one letter, or that 가 can be written in parts. So the longest piece without such a
 *  letter is used, in both ways of writing. A piece finds too much, never too little: `scanForNames` decides. */
function pieces(name: string): string[] {
  return [...new Set(['NFC', 'NFD'].flatMap(form => {
    const all = name.normalize(form).split(/\s+/u);
    const plain = all.flatMap(word => word.split(/\p{M}|(?=[^\x00-\x7f])[\p{Lu}\p{Ll}\p{Lt}]/u)).filter(Boolean).sort((a, b) => b.length - a.length);
    return plain.length ? [plain[0]!] : [[...all[0]!][0]!.toLowerCase(), [...all[0]!][0]!.toUpperCase()];
  }))];
}
