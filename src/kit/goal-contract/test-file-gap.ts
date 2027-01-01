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
/** A scene is run by the gate itself (SCENE-PR-FINDS-ITS-PACK), so a change of scenes only brings its own test. */
const SCENE = /^src\/ux-sim\/sim-world\/.+\.ts$/u;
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

/** The product files of a goal that names no test, or none: no src/apps code, a test is named, or its code is scenes only (by the files, never by the words). */
function untested(goalText: string, files: readonly string[]): string[] {
  const paths = declaredGoalPaths(goalText, files);
  if (paths.some((p) => TEST.test(p))) return [];
  const code = paths.filter((p) => CODE.test(p) && !p.endsWith('.d.ts'));
  return code.every((p) => SCENE.test(p)) ? [] : [...code.filter((p) => !SCENE.test(p)), ...code.filter((p) => SCENE.test(p))];
}

/** null = fine · else the finding text (code files named). */
export function testFileGap(goalText: string, files: readonly string[] = []): string | null {
  const code = untested(goalText, files);
  if (code.length === 0) return null;
  return `${TEST_FILE_GAP} — the land train refuses it «no-focused-stage»; add the test file(s) to newFiles/files (code: ${code.slice(0, 4).join(' · ')}${code.length > 4 ? ` · +${code.length - 4}` : ''})`;
}
export const TEST_FILE_GAP = 'code goal declares no *.test.* file';

/** SPLIT-PIECE-NAMES-ITS-TEST (12-30): the test a goal of ours lacks, beside its first product file. The goal names it as it is written, so the body
 *  is asked for it: 27 of 99 pieces of split goals were stopped here for want of that line, and the pieces after them waited for ever. */
export function withTestFile(goalText: string, files: readonly string[] = []): { goal: string; file: string } | null {
  const first = untested(goalText, files)[0];
  if (!first) return null;
  const file = first.replace(/\.(\w+)$/u, '.test.$1');
  const said = `newFiles: ${file}\nWrite a real test in that file: it imports ${first}, calls what this goal changes and compares the result with a literal value.`;
  const at = goalText.search(/^## CONTRACT\s*$/mu);
  return { file, goal: at < 0 ? `${goalText.trimEnd()}\n\n${said}\n` : `${goalText.slice(0, at).trimEnd()}\n\n${said}\n\n${goalText.slice(at)}` };
}
