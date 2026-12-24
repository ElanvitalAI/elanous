// REVIEW-DELTA-CITES-CURRENT-LINE (0.4.25 P0 · owner REVIEW-LOOP · DIRECTOR 12-22 19:45).
// S: a delta review answers each earlier finding FIXED or OPEN.
// C: 177 of the 392 OPEN answers of 12-22 07:30–12-23 07:30 said only that the code was not in view. The author had nothing to repair,
//    and the PR waited for a person to read the code.
// A: an answer quotes one line of the code as it is now, and the tool looks for that line at the reviewed head. An OPEN answer without
//    such a line, or a finding left out of the answer, is asked once more with the whole files it is about. A second answer closes the
//    finding only when its line is really there.
// 세 얼굴: 관측 = the review row's `deltaCites` receipt (asked · closed · open) / 판단 근거 = the quoted line at the head /
//          수복과 인계 = one more question; a finding still without a line stays OPEN for the author and OP.
import { promptLimit } from '../../agent-substrate/pr-review-prompt.js';
import { citedReviewPaths } from '../../agent-substrate/review-finding-key.js';
import { findingClaim } from './inter-round.js';

export const DELTA_CITE_RULE = 'Each finding: 인용 path:line "exact current line"; if unseen: OPEN | 안 보임 path (no guessing).';

/** The file at the reviewed head: its text · null = it is not there · undefined = it could not be read. */
export type ReadAtHead = (path: string) => string | null | undefined;

/** Shorter lines («}» · «return;») are in every file, so they prove nothing. */
const MIN_QUOTE_CHARS = promptLimit('delta_cite_min_quote_chars');
const flat = (line: string): string => line.replace(/\s+/g, ' ').trim();

/** The quote is one whole line of the file. A line that occurs once names its own place; a repeated one must stand at the number given. */
export function quotedLineAtHead(evidence: string, read: ReadAtHead): boolean {
  return [...evidence.matchAll(/인용\s+`?([^\s`"]+?):(\d+)(?:-\d+)?`?\s+["`“](.+?)["`”](?=\s|$|[,.;)›|—])/gu)].some(([, path, number, quote]) => {
    const want = flat(quote!);
    if (want.length < MIN_QUOTE_CHARS) return false;
    const at = (read(path!) ?? '').split('\n').flatMap((line, i) => flat(line) === want ? [i + 1] : []);
    return at.length === 1 || at.includes(Number(number));
  });
}

const ROW = /^DELTA-FINDING\s+(\d+):\s*(FIXED|OPEN)(?:\s*[|—]\s*(.*?))?\s*$/isu;
interface Row { readonly n: number; readonly open: boolean; readonly evidence: string }
const rowOf = (raw: string): Row | null => {
  const m = ROW.exec(raw.trim());
  return m ? { n: Number(m[1]), open: m[2]!.toUpperCase() === 'OPEN', evidence: (m[3] ?? '').trim() } : null;
};

export interface UncitedRow { readonly n: number; readonly finding: string; readonly evidence: string; readonly paths: readonly string[]; readonly hadFirst?: boolean }

/** The findings left out of the answer, or answered OPEN without a line that is really at the head, with the files to show for each. */
export function uncitedOpenRows(requirements: readonly string[] | undefined, findings: readonly string[], read: ReadAtHead): UncitedRow[] {
  const rows = (requirements ?? []).flatMap(raw => rowOf(raw) ?? []);
  return findings.flatMap((finding, i) => {
    const own = rows.filter(row => row.n === i + 1);
    const open = own.filter(row => row.open);
    if (own.length && !open.length || open.some(row => quotedLineAtHead(row.evidence, read))) return [];
    const evidence = open.map(row => row.evidence).join(' ');
    const seen = [...evidence.matchAll(/안 보임\s+`?([^\s`,]+)/gu)].map(([, path]) => path!.replace(/:\d.*$/u, ''));
    return [{ n: i + 1, finding, evidence, paths: [...new Set([...seen, ...citedReviewPaths(finding), ...citedReviewPaths(evidence)])], hadFirst: own.length > 0 }];
  });
}

/**
 * The whole files the second question shows. A bare file name is looked up among the files the whole PR changes. A finding whose files cannot be read
 * is shown the changed files that hold a name it puts in backticks, or all of them.
 */
export function filesToShow(rows: readonly UncitedRow[], prFiles: () => readonly string[], read: ReadAtHead): Array<{ path: string; body: string }> {
  const text = (path: string): string => read(path) ?? '';
  let list: readonly string[] | undefined;
  const changed = () => list ??= prFiles();
  const paths = rows.flatMap(row => {
    const named = row.paths.flatMap(path => text(path) ? [path] : changed().filter(file => file.endsWith(`/${path}`) && text(file)));
    if (named.length) return named;
    const names = [...`${row.finding} ${row.evidence}`.matchAll(/`([A-Za-z_$][\w$]{3,})(?:\(\))?`/gu)].map(([, name]) => name!);
    const holds = changed().filter(file => names.some(name => text(file).includes(name)));
    return holds.length ? holds : [...changed()];
  });
  return [...new Set(paths)].flatMap(path => text(path) ? [{ path, body: text(path) }] : []);
}

export function citeQuestion(rows: readonly UncitedRow[]): string {
  return [
    '# 다시 묻는 지적',
    `아래 ${rows.length}건은 앞 답에 지금 코드의 줄이 없었다. 관련 파일 전체를 붙였으니 이 번호들만 다시 답한다. 다른 번호와 새 지적은 적지 않는다.`,
    ...rows.map(row => `- ${row.n}: ${findingClaim(row.finding)}\n  앞 답: ${row.evidence || '(이 번호를 적지 않았다)'}`),
    DELTA_CITE_RULE,
  ].join('\n');
}

/**
 * Puts the second answers in place of the first ones, for the asked findings only. FIXED needs its line at the head; anything else keeps
 * the finding OPEN, with the newer reason when there is one.
 */
export function mergeCiteAnswers(first: readonly string[] | undefined, second: readonly string[] | undefined, asked: readonly UncitedRow[], read: ReadAtHead) {
  const again = (second ?? []).flatMap(raw => rowOf(raw) ?? []);
  const closed: number[] = [];
  const openRows: number[] = [];
  const rows = asked.flatMap(({ n, evidence, hadFirst }) => {
    const answers = again.filter(row => row.n === n);
    // An omitted finding that is still omitted on the second ask stays unjudged (so partial-assessment carryover is preserved).
    if (!hadFirst && !answers.length) return [];
    const open = answers.find(row => row.open);
    const fixed = open ? undefined : answers.find(row => quotedLineAtHead(row.evidence, read));
    if (fixed) { closed.push(n); return [`DELTA-FINDING ${n}: FIXED | ${fixed.evidence}`]; }
    openRows.push(n);
    return [`DELTA-FINDING ${n}: OPEN | ${open?.evidence || evidence || '두 번 물었으나 이 번호에 지금 코드의 줄로 답하지 않았다'}`];
  });
  const numbers = new Set(asked.map(row => row.n));
  const kept = (first ?? []).filter(raw => !numbers.has(rowOf(raw)?.n ?? 0));
  return { requirements: [...kept, ...rows], closed, open: openRows };
}
