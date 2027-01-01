// A-PROMISE-NAMES-ITS-FAULT. S: a cell is signed when a scene measures its promise. C (12-31): 14 of the 22 cells signed in one hour promised «Investigate the
// reported failure, repair its cause and verify with a regression test» or that a full server is never full again; any scene at all measures the first one. Q: is
// there something here to judge? A: a promise made only of words about the work (investigate, repair, verify, test, main) names no fault, no file and no behaviour.
import { parseGoalContract } from './index.js';

const WORK = new Set((
  'a an the this that these those it its is are be been was were has have had no not never does do did and or but with without on in at of for to from by as into through again back once twice then than after before '
  + 'when if otherwise already first last every each any all new old same properly correctly fully '
  + 'investigate investigated find found reported report reports recorded failure failures fails failed fail fault faults cause causes problem problems issue issues bug bugs error errors defect defects finding findings '
  + 'repair repaired repairs fix fixed fixes solve solved resolve resolved address addressed handle handled gone reproduce reproduced verify verified verifies verification check checked checks prove proves proven proof '
  + 'confirm confirmed ensure test tests tested regression scene scenes simulation universe main branch existing pr pull request head pass passes passed review reviewed pregate green red justify deleting obsolete '
  + 'work works working done comes come named original close closed opening goal cell task change changes changed real run runs implement implemented make made add added write written acceptance condition conditions criterion criteria '
  + 'complete completed evidence '
  // «Keep what was there» without saying what: the rest of a split asked for nothing else (12-31, signed 18:40).
  // «Establish coverage for remaining unaffected input cases beyond the examples exercised»: which cases stands nowhere (12-31, POST-LAND-CORE-64156-REST-OPEN).
  + 'establish cover covers coverage input inputs case cases example examples exercised remaining unaffected beyond '
  + 'contract contracts behaviour behaviours behavior behaviors keep keeps kept remain remains maintained preserve preserved unchanged stays stay previously earlier prior delivered piece pieces must should need needs '
  + '원래 원래의 셀 셀의 칸 칸의 계약 계약을 찾아 찾고 기존 기존의 기존에 전달된 전달한 동작 동작이 동작을 유지 유지됨을 유지되는지 유지한다 유지됨 증명 증명해야 증명한다 증명하고 합니다 한다는 것을 것임을 '
  + '보고된 보고한 실패 실패를 실패의 원인 원인을 문제 문제를 결함 결함을 오류 오류를 조사 조사하고 조사한다 고친다 고치고 수리 수리하고 수리한다 재현 재현하고 확인 확인한다 검증 검증한다 회귀 시험 시험으로 시험을 테스트 테스트로 장면 장면으로 하고 한다'
).split(' '));

/** An order to somebody who works, not a sentence that is true or false. */
const ORDER = /^(?:first\s+)?(?:investigate|find|reproduce|repair|fix|solve|resolve|address|handle|verify|confirm|ensure|prove|check|test|run|implement|complete|close|review|establish|cover)\b|[가-힣]/iu;

/** It gives an order, and every word is about the work. A name, a file, a number or any other word says something that can be looked at. */
export const namesNothing = (claim: string): boolean => ORDER.test(claim.trim()) && (claim.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).every(word => WORK.has(word));

/** «Reproduce first …» is an order too, but the cell of a red test names that test in the first line of its text, and the judge reads the run of exactly that test
 *  on main (requirement-judge/main-run-record.ts). Only a cell of this kind that names no test has nothing to look at. */
const namesItsTest = (claim: string, body: string | undefined): boolean => /^Reproduce first\b/u.test(claim.trim()) && /^\S+\.(?:test|spec)\.[cm]?[jt]sx?(?:\s|$)/u.test((body ?? '').trim());

/** Why nobody can judge this cell, asked before any run and any reader · null = at least one line of the promise names something. */
export function emptyPromiseWhy(cell: { readonly id?: string; readonly body?: string; readonly contract?: unknown } | null | undefined): string | null {
  const contract = cell?.contract ? parseGoalContract(cell.contract) : null;
  if (!contract || 'error' in contract || !contract.value.core.length || !contract.value.core.every(row => namesNothing(cell?.id ? row.claim.replaceAll(cell.id, '').replace(/^\s*:/u, '') : row.claim))) return null;
  if (contract.value.core.every(row => namesItsTest(row.claim, cell?.body))) return null;
  return `Its promise names no fault, no file and no behaviour, so no scene can show it: «${contract.value.core[0]!.claim.slice(0, 160)}» · say in the promise what was seen and what is true when it is good again`; // not-policy: length of a sentence
}
