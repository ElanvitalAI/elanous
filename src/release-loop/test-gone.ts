// A-TEST-THAT-IS-GONE-ENDS-ITS-CELL. S: a red test of main makes a cell, and the cell ends when that test passes on two servers. C (12-31): 336 of the 1,112
// open cells with an answer named a test that main no longer has; nothing can run it, so nothing ended them. Q: when is such a failure past, and when was it
// hidden? A: the commit that took the test away says it. No commit found, a commit made for this very failure, or a new name for the same test: the cell stays
// and says so. DIRECTOR 12-31. A test dropped without a word while the code it tested still stands is a different fault: it is counted (tests-lost.jsonl).
import { posix } from 'node:path';
import type { GitRun } from '../git-fs/smart-run.js';

export interface TestGone {
  readonly commit: string; readonly subject: string; readonly pr?: number;
  /** Set when the code this test looked at is still on main and the landing says nothing about taking a test away. */
  readonly lost?: string;
}
/** Main never had this test: a worker wrote it on a branch of its own and reported it as red on main. */
export interface TestNever { readonly never: string }
export interface GoneAsk {
  readonly cell: string; readonly file: string; readonly title: string;
  /** When the cell was made; the failure is a little older. */ readonly made?: string;
  /** Who saw it red, as its record says. */ readonly seenBy?: string;
  /** The pull requests the cell cites as its own repair. */ readonly own: readonly number[];
  /** Title and text of a pull request; null = could not be read. */ readonly prText: (pr: number) => string | null;
}

const MAIN = 'refs/remotes/origin/main';
const BEFORE_DAYS = 14; // not-policy: a failure is written down at most some days after the run that saw it
/** The landing speaks of taking something away or putting something in its place. */
const SAID = /\b(?:remov\w*|delet\w*|drop(?:s|ped|ping)?|obsolete|retir\w*|replac\w*|renam\w*|supersed\w*|consolidat\w*|merg(?:e|es|ed|ing) (?:the |two |three )?tests?|no longer|duplicate tests?)\b|삭제|제거|은퇴|대체|통합|이름/iu;

const words = (title: string): Set<string> => new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** Half of the words of the longer title are in both: the same test under another name. */
export function sameTest(a: string, b: string): boolean {
  const x = words(a), y = words(b), both = [...x].filter(w => y.has(w)).length;
  return both >= 2 && both * 2 >= Math.max(x.size, y.size);
}

const TITLE = /\b(?:test|it|describe)(?:\.\w+(?:\([^()\n]*\))?)*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gu;
const titlesOf = (content: string): string[] => [...content.matchAll(TITLE)].map(m => m[2]!);

/** The modules of our own that a test file imported and that are on main today. */
function codeStillThere(git: GitRun, before: string, file: string): string | undefined {
  const here = [...before.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].map(m => posix.normalize(posix.join(posix.dirname(file), m[1]!)).replace(/\.js$/u, ''));
  const own = file.replace(/(?:\.sim)?\.test\.[cm]?[jt]sx?$/u, '');
  return [own, ...here.filter(path => posix.basename(path) === posix.basename(own))].flatMap(path => [`${path}.ts`, `${path}.tsx`, `${path}/index.ts`])
    .find(path => git(['cat-file', '-e', `${MAIN}:${path}`]).status === 0);
}

/** The history of these files on main never held three words in a row of the title. A title that is built while the tests run has its fixed parts in the file;
 *  null = the history cannot be read, or the title is too short to say. */
function neverHeld(git: GitRun, files: readonly string[], leaf: string): boolean | null {
  const said = leaf.split(/\s+/u), parts = said.length < 4 ? [] : said.slice(2).map((_, i) => said.slice(i, i + 3).join(' '));
  const whole = git(['rev-parse', '--is-shallow-repository']);
  if (!parts.length || whole.status !== 0 || whole.stdout.trim() !== 'false') return null;
  for (const part of parts) {
    const seen = git(['log', '-1', '--format=%H', `-S${part}`, MAIN, '--', ...files]);
    if (seen.status !== 0) return null;
    if (seen.stdout.trim()) return false;
  }
  return true;
}

/** How the test left main, or why that does not end its cell. */
export function testGoneFromMain(git: GitRun, ask: GoneAsk): TestGone | TestNever | { readonly no: string } {
  // `x.sim.test.ts` often only runs the module `x.ts` beside it, and the names of its cases stand there.
  const beside = ask.file.replace(/(?:\.sim)?\.test(?=\.[cm]?[jt]sx?$)/u, ''), where = [ask.file, beside];
  const leaf = ask.title.split(' > ').at(-1)!.trim(), onMain = git(['cat-file', '-e', `${MAIN}:${ask.file}`]).status === 0;
  const made = Date.parse(ask.made ?? ''), since = Number.isFinite(made) ? [`--since=${new Date(made - BEFORE_DAYS * 86_400_000).toISOString()}`] : [];
  const log = git(['log', '--first-parent', '-1', '--format=%H%x00%s%x00%B', ...since, ...(onMain ? [`-S${leaf}`] : ['--diff-filter=D', '--no-renames']), MAIN, '--', ...(onMain ? where : [ask.file])]);
  const [commit, subject = '', body = ''] = log.status === 0 ? log.stdout.split('\0') : [];
  if (!commit?.trim()) {
    // Only a worker's own word («seen by mission:…»): a check of main that saw it red ran it there.
    if (log.status === 0 && ask.seenBy?.startsWith('mission:') && neverHeld(git, where, leaf)) return { never: ask.seenBy };
    return { no: 'the test is not on main, and no commit was found that took it away' };
  }
  const short = commit.slice(0, 12);
  const text = (at: string): string => where.map(path => git(['show', `${at}:${path}`])).map(r => r.status === 0 ? r.stdout : '').join('\n');
  const was = text(`${commit}^1`), is = text(commit), now = titlesOf(is), then = titlesOf(was);
  // A title that is built while the tests run stands in no file: git cannot say when it went.
  if (!was.includes(leaf) || is.includes(leaf)) return { no: `the test is not on main, and no commit was found that took it away: ${short} changed that name in another way` };
  const pr = Number(/\(#(\d+)\)\s*$/u.exec(subject)?.[1]) || undefined;
  const said = pr ? ask.prText(pr) : '';
  if (said === null) return { no: `the test is not on main; the text of #${pr}, which took it away, could not be read` };
  const all = `${subject}\n${body}\n${said}`, record = /[0-9A-F]{16,}/u.exec(ask.cell)?.[0] ?? ask.cell;
  if (pr && ask.own.includes(pr) || all.includes(record) || all.includes(leaf)) return { no: `the test was taken away by ${short}${pr ? ` (#${pr})` : ''}, which was made for this failure: two readers say whether the fault is gone or hidden` };
  let moved: string | undefined, successors = now.filter(t => !then.includes(t));
  if (!onMain) {
    const names = git(['show', '-M', '--format=', '--name-status', '--diff-filter=R', '-z', '--first-parent', commit]).stdout.split('\0');
    for (let i = 0; i + 2 < names.length; i += 3) if (names[i + 1] === ask.file) moved = names[i + 2];
    if (moved) successors = titlesOf(git(['show', `${commit}:${moved}`]).stdout).filter(t => !then.includes(t));
  }
  const next = successors.find(t => sameTest(t, leaf));
  if (next) return { no: `the test has another name since ${short}${pr ? ` (#${pr})` : ''}: ${moved ?? ask.file} > ${next}` };
  const code = SAID.test(all) ? undefined : codeStillThere(git, was, ask.file);
  return { commit, subject, ...(pr ? { pr } : {}), ...(code ? { lost: code } : {}) };
}
