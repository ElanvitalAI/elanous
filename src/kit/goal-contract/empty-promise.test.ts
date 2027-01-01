import { expect, test } from 'bun:test';
import { emptyPromiseWhy, namesNothing } from './empty-promise.js';

test('a promise that is only about the work names nothing', () => {
  for (const claim of ['Investigate the reported failure, repair its cause and verify with a regression test.', 'Reproduce the finding on main and verify the fix in a test universe.',
    'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', 'Verify with a regression test', 'Repair the existing PR head and pass review and pregate.', '보고된 실패의 원인을 조사하고 회귀 시험으로 확인한다']) expect(namesNothing(claim)).toBe(true);
});
test('an order to keep what was there names nothing until it says what', () => {
  for (const claim of ['원래 셀의 계약을 찾아 기존에 전달된 동작이 유지됨을 증명해야 합니다.', 'Find the original cell contract and prove that the previously delivered behaviour is kept.', 'Verify that existing behavior remains unchanged']) expect(namesNothing(claim)).toBe(true);
  for (const claim of ['the piece of WEAVE-PLAY-AB-CORE already delivered stays as it is when C2 is added', 'Verify that the list of hosts keeps its order', '기존 창이 닫힌 뒤에도 대화가 유지됨을 증명한다', 'Prove that a held pull request keeps its hold']) expect(namesNothing(claim)).toBe(false);
});
test('an order to cover the remaining cases names nothing until it says which', () => {
  for (const claim of ['Establish coverage for remaining unaffected input cases beyond the examples exercised.', 'Cover the remaining cases']) expect(namesNothing(claim)).toBe(true);
  for (const claim of ['Cover the empty calendar and the calendar with one long title', 'Remaining cases keep their order', 'Establish coverage for a title longer than one line']) expect(namesNothing(claim)).toBe(false);
});
test('a name, a file, a number or a behaviour is something to look at', () => {
  for (const claim of ['This recorded failure does not come back: src/kit/x.ts', 'The window closes', 'The new scene is red on main', 'Repair #51234', 'RECOVERY takes the failed host back', 'cron-hq-survival-backup ends in time',
    'The test of the login page passes', '창이 닫힌다', 'A failed run is not repeated for 30 minutes']) expect(namesNothing(claim)).toBe(false);
});
test('the cell of a red test is judged by the run of the test its text names, and refused when it names none', () => {
  const proof = { kind: 'sim', ref: 'judge/X', status: 'exists' };
  const cell = (claim: string, body?: string) => ({ id: 'FU-MAIN-1', body, contract: { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
    core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [{ id: 'E1', case: 'the test is red again', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'main runs the test', proof }] } });
  const first = 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.';
  expect(emptyPromiseWhy(cell(first, 'src/kit/x.test.ts > a full disk is told\nSuspect: abc'))).toBeNull();
  for (const body of [undefined, 'POLICY-CONSTANTS-RATCHET > the repo adds no new constant', 'Verify: bun test src/kit/x.test.ts']) expect(emptyPromiseWhy(cell(first, body))).toContain('names no fault');
  expect(emptyPromiseWhy(cell('Investigate the reported failure, repair its cause and verify with a regression test.', 'src/kit/x.test.ts > a full disk is told'))).toContain('names no fault');
});
