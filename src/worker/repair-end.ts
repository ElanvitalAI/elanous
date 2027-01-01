// REPAIR-NAMES-THE-FILE — how a repair ends that may not mend what is broken.
//
// S: a repair changes only the files of its pull request. C: it finds the cause in another file. Its order asks for the line `cause elsewhere: …`
//    (CAUSE-ELSEWHERE), but a body that ended with no change was only told «there is no commit», four times, and its last answer then said «outside
//    the permitted files» with no file in it (12-30, 17:30 to 20:00: eight repairs, not one line). Nobody could be sent to mend anything.
// Q: when is it asked? A: at the moment it ends with no change. Once it has named the file it is finished: asking for a commit again is wrong.

const LINE = /(?:^|[\s·;—-])cause elsewhere: `?([\w@.-]+(?:\/[\w@.()[\]-]+)+)`?, +(.+?)(?=\s+(?:REST: |MAIN_FAIL: |CHILD_RESULT |CAPSULE_SHIP )|\n|$)/giu;
export interface CauseElsewhere { readonly file: string; readonly why: string }

/** The last such line of an answer. A path that leaves the repository is no file of it. */
export function causeElsewhere(answer: string): CauseElsewhere | null {
  const found = [...answer.replaceAll('\\n', '\n').matchAll(LINE)].at(-1), file = found?.[1], why = found?.[2]?.trim();
  return file && why && !file.split('/').some(part => part === '..' || part === '.') ? { file, why: why.slice(0, 300) } : null;
}

export const NO_CHANGE = 'there is no commit and no changed file to ship';
/** ENDING-SAYS-WHY (12-31: three of 95 repairs without a change ended with nothing but our own closing lines). */
export const NO_REASON = `${NO_CHANGE}, and the answer does not say why`;
export const NO_CHANGE_DIAGNOSIS = 'Say why nothing changed: either it is already true on main (name the green scene or file), or it is not possible (name the blocker and the test or scene that shows why).';

/** The lines our runtime writes below the answer of a body (buildFinalVerificationSummary in llm.ts, buildDepthGateLine in work-depth.ts). They are not its words. */
const RUNTIME = /^(?:- )?(?:변경 파일|(?:최근 )?검증 (?:명령|결과)|최근 검증 흐름|검증 기준 파일\/테스트|검증 스택\/신호|검증 최신성 상태|해결 기준 파일\/테스트|해결 근거 연결|반복 실패 대상|난이도 관문|루프 마감 상태): /u;
export const runtimeLine = (line: string): boolean => RUNTIME.test(line.trim());

/** What a body says after the fixed part of its end lines. */
const FIXED = /^(?:CHILD_HARNESS_END\s+\w+|CHILD_RESULT\s+\S+(?:\s+\w+=\S+)*|CAPSULE_\w+\b.*|started-from=\S+|handoff \/.*|graph \S+(?: · engine\b.*)?|<?one-line reason>?)\s*/u;
/** Does the answer say anything of its own about why nothing was changed? */
export const saysWhy = (answer: string): boolean =>
  answer.split('\n').some(l => !runtimeLine(l) && (l.trim().replace(FIXED, '').match(/\p{L}{2,}/gu)?.length ?? 0) > 1);

/** What a repair that changed nothing is asked in its own session. null = it has named the file, and there is nothing more to ask. */
export function repairAsk(answer: string): string | null {
  return causeElsewhere(answer) ? null : `${saysWhy(answer) ? NO_CHANGE : NO_REASON}. ${NO_CHANGE_DIAGNOSIS} If you can mend it inside this pull request, do that and commit. If the cause is in a file you may not change, `
    + 'do not try again: name that file. Keep your CHILD_RESULT line and write `cause elsewhere: <path of the file>, <what is wrong in it, and the path of the test or scene that shows it>` in place of its reason. '
    + 'That file is then mended by a goal of its own, and this repair goes on after it.';
}
