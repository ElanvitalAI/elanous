// REVIEW-GETS-NEW-TESTS (DIRECTOR 12-23 13:13 KST): on 12-23, 24 reviews wrote «the test or the scene is not in the part I was given». A review
// of a repair opened only the files its earlier findings cite, and a change read in several parts gave each part only its own files. So the
// tests the PR itself brings now go whole into every review of it, in every part, while the reviewer's input has room.
import { budgetContextWithDiffFiles, contextMatchesDiffPath, deltaContextMaxChars, diffPaths, promptLimit, reviewerContextDiffPath, splitDiffByFile, type ReviewerContextItem, type ReviewInput } from './pr-review-prompt.js';
import { isTestFilePath } from '../land-graph/review-hold.js';

const PROMPT_RESERVE_BYTES = 40_000; // not-policy: the instructions, scope lines and notes around the code

/** A test or a sim scene. */
export const isProofFile = (path: string): boolean => isTestFilePath(path) || /^src\/ux-sim\/sim-world\/.+\.ts$/.test(path);

/** The files a diff adds. */
export const newFilesOf = (diff: string): string[] => splitDiffByFile(diff).flatMap(chunk => /^new file mode /m.test(chunk.split('\n@@ ')[0]!) ? reviewerContextDiffPath(chunk, 'b') ?? [] : []);

/** The files no budget may cut in a review of `prDiff`: those of the diff, those asked for whole, and the PR's new tests while they fit,
 *  the smallest first. A new test that does not fit is one more file outside the diff, as before. */
export function wholePaths(input: Pick<ReviewInput, 'prDiff' | 'phaseIntent' | 'reviewerContext' | 'inputCapBytes' | 'wholeFiles' | 'newTests'>, prDiff = input.prDiff): Set<string> {
  const whole = new Set([...(input.wholeFiles ?? []), ...diffPaths(prDiff)]);
  const items = (input.reviewerContext ?? []).filter(item => !item.image);
  const bytes = (text: string): number => Buffer.byteLength(text);
  const own = items.filter(item => contextMatchesDiffPath(item.label, whole));
  let room = Math.min(promptLimit('new_tests_max_bytes'), (input.inputCapBytes ?? Infinity) - PROMPT_RESERVE_BYTES - bytes(prDiff) - bytes(input.phaseIntent)
    - own.reduce((sum, item) => sum + bytes(item.body), 0));
  const tests = new Set(input.newTests ?? []);
  for (const item of items.filter(item => tests.has(item.label) && !own.includes(item)).sort((a, b) => bytes(a.body) - bytes(b.body))) {
    if (bytes(item.body) > room) break;
    whole.add(item.label); room -= bytes(item.body);
  }
  return whole;
}

/** The context files a review of `input` shows uncut in one turn. */
export function shownWholeIn(input: ReviewInput): Set<string> {
  const items: readonly ReviewerContextItem[] = input.reviewerContext ?? [], whole = wholePaths(input);
  const { partsByItem } = budgetContextWithDiffFiles(items, whole, deltaContextMaxChars(items, whole, input.prDiff, input.inputCapBytes));
  return new Set(items.filter((item, i) => !item.image && partsByItem[i] === `### ${item.label}\n${item.body}`).map(item => item.label));
}
