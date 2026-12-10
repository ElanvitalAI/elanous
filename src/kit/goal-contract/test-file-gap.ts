// GOAL-LINT-TEST-FILE (12-10) — a code goal that declares no *.test.* file is refused before launch.
//
// S: the train's focused stage runs the PR's own test files; a PR that changes src/ or apps/ code with no test file is refused
//    «no-focused-stage» at the very end (#44995 and three more on 12-10).
// C: the fleet goal generators are many (goals-1210/xs5 gen_scale.py lists *.test.ts in newFiles · goals-1210/free-signup gen.py
//    does not) — fixing each generator leaves the next one free to repeat it.
// Q: where can every goal, whoever wrote it, be stopped before a capsule spends a run on it?
// A: one pure check on the goal's declared files (the `files` list ⊕ the `newFiles` lines ⊕ the files sections),
//    run by the `eln fleet batch` launch door (refused envelope). `eln goal lint` (lintGoalFile) wiring waits on
//    GATE-CHANGED-TSC-NEIGHBOR-FALSE-RED: touching goal-author.ts trips changed-tsc on untouched neighbor test files.

const CODE = /^(?:src|apps)\/.+\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;
const TEST = /\.test\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;
const PATH = /(?:^|[\s`'"(,·:[])((?:src|apps|scripts|test|graphs|docs)\/[\w./@+-]+\.[A-Za-z]{1,5})(?=$|[\s`'"),·:;\]])/gu;
const FILE_SECTION = /^#{1,4}\s*(?:바꿀\s*파일|files?|new\s*files?|newFiles)(?![A-Za-z]).*$/iu;

function pathsIn(text: string): string[] {
  return [...text.matchAll(PATH)].map((m) => m[1]!.replace(/[.,]+$/u, ''));
}

/** The repository paths a goal declares it changes: `files` ⊕ every `newFiles` line ⊕ the «바꿀 파일» / files sections. */
export function declaredGoalPaths(goalText: string, files: readonly string[] = []): string[] {
  const out = new Set<string>(files.map((f) => f.trim()).filter(Boolean));
  let inSection = false;
  for (const line of goalText.split(/\r?\n/u)) {
    if (/^#{1,4}\s/u.test(line)) { inSection = FILE_SECTION.test(line); continue; }
    if (inSection || /\bnewFiles\b/u.test(line)) for (const p of pathsIn(line)) out.add(p);
  }
  return [...out];
}

/** null = fine (no src/apps code declared, or a test file is declared) · else the finding text (code files named). */
export function testFileGap(goalText: string, files: readonly string[] = []): string | null {
  const paths = declaredGoalPaths(goalText, files);
  const code = paths.filter((p) => CODE.test(p) && !TEST.test(p) && !p.endsWith('.d.ts'));
  if (code.length === 0 || paths.some((p) => TEST.test(p))) return null;
  return `code goal declares no *.test.* file — the land train refuses it «no-focused-stage»; add the test file(s) to newFiles/files (code: ${code.slice(0, 4).join(' · ')}${code.length > 4 ? ` · +${code.length - 4}` : ''})`;
}
