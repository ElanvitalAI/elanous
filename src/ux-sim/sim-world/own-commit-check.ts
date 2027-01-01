// S: on 12-28 fourteen proof scenes of «land repair» were red on main. Each asked git for the head or the merge commit of its own pull
//    request, and a pull request lands as one new commit, so that head never reaches main.
// A: pure over the added lines · scripts/ratchets/scene-asks-no-own-commit.test.ts runs it over the scenes a pull request adds or changes.

export interface AddedLine { readonly file: string; readonly line: number; readonly text: string }

const GIT_READ = /['"`\s](?:merge-base|merge-tree|cat-file|rev-parse|rev-list|show|diff|log)['"`\s]/u;
const COMMIT = /['"`]([0-9a-f]{7,40})(?=['"`:])/gu;
const MAIN_IN_HEAD = /--is-ancestor['"`]?,?\s*['"`]?origin\/main\b/u;
const NEXT = 'Write instead: run the repaired behaviour through the product\'s own functions and compare the result.';

/** The added lines of a `git diff --unified=0`. */
export function addedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let file = '', line = 0;
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) { file = text.slice(4).replace(/^b\//u, ''); continue; }
    const hunk = /^@@ -\S+ \+(\d+)/u.exec(text);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (text.startsWith('+')) out.push({ file, line: line++, text: text.slice(1) });
  }
  return out;
}

/** One line per scene line that asks git for a commit main does not have. `offMain` = this name is a commit here, and main does not contain it.
 *  A commit that only stands in a comment or in made-up data is not asked for, so it is let through. */
export function scenesAskingOwnCommit(lines: readonly AddedLine[], offMain: (commit: string) => boolean): string[] {
  const code = lines.filter(row => !/^\s*(?:\/\/|\*|\/\*)/u.test(row.text));
  const asks = (file: string, name: string): boolean => code.some(row => row.file === file && GIT_READ.test(row.text) && new RegExp(`\\b${name}\\b`, 'u').test(row.text));
  return code.flatMap((row) => {
    const at = `${row.file}:${row.line}`;
    if (MAIN_IN_HEAD.test(row.text)) return [`${at} asks whether main was merged into this branch. Main moves on, so the answer changes without any fault. ${NEXT}`];
    const name = /(?:const|let)\s+(\w+)\b[^=]*?(?:=|\bof\b)/u.exec(row.text)?.[1];
    if (!GIT_READ.test(row.text) && !(name && asks(row.file, name))) return [];
    return [...new Set([...row.text.matchAll(COMMIT)].map(m => m[1]!))].filter(offMain)
      .map(commit => `${at} asks git for ${commit.slice(0, 12)}, a commit of a branch. A pull request lands as one new commit, so main never gets that one and the scene is red there. ${NEXT}`);
  });
}
