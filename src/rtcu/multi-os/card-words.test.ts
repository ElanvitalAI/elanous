import { expect, test } from 'bun:test';
import type { OutputCard } from '../output-card-types.js';
import { crossOsCardWords } from './card-words.js';

const card = (status: string, legs: unknown): OutputCard => ({ status, legs } as unknown as OutputCard);

test('failed computer and the next step are stated in both languages without its internal reason', () => {
  const value = card('failed', [
    { os: 'windows', app: 'Sheet', status: 'failed', reason: 'E-ARTIFACT-REF' },
    { os: 'macos', app: 'Slide', status: 'skipped' },
  ]);
  expect(crossOsCardWords(value, false)).toEqual({ result: 'The Windows work did not finish. Check Details.', places: ['Windows · Sheet — Failed', 'Mac · Slide — Not started'] });
  expect(crossOsCardWords(value, true)).toEqual({ result: 'Windows 작업을 마치지 못했습니다. 자세히를 확인해 주세요.', places: ['Windows · Sheet — 실패', 'Mac · Slide — 진행하지 않음'] });
});

test('a known recovery action is visible in both languages', () => {
  const value = { ...card('failed', [
    { os: 'windows', app: 'Sheet', status: 'done' },
    { os: 'macos', app: 'Slide', status: 'failed' },
  ]), blocked: { what: 'Mac failed', humanAction: 'Review the Mac failure in replay, then retry' } };
  expect(crossOsCardWords(value, false)?.result).toBe('The Mac work did not finish. Review what happened, then try again.');
  expect(crossOsCardWords(value, true)?.result).toBe('Mac 작업을 마치지 못했습니다. 과정을 확인한 뒤 다시 시도해 주세요.');
});

test('a missing record warns against running the applied action again', () => {
  const value = { ...card('failed', [
    { os: 'windows', app: 'Sheet', status: 'done' },
    { os: 'macos', app: 'Slide', status: 'failed' },
  ]), blocked: { what: 'Applied but not recorded', humanAction: 'Review the applied action and its missing record; do not repeat this run.' } };
  expect(crossOsCardWords(value, true)?.result).toBe('작업은 적용됐지만 기록이 없습니다. 다시 실행하지 말고 작업 내용을 확인해 주세요.');
  expect(crossOsCardWords(value, false)?.result).toBe('The work was applied but its record is missing. Check what happened; do not run it again.');
});

test('an unrecorded Windows action is never suggested for retry', () => {
  const value = { ...card('failed', [
    { os: 'windows', app: 'Sheet', status: 'failed', reason: 'Applied but not recorded' },
    { os: 'macos', app: 'Slide', status: 'skipped' },
  ]), blocked: { what: 'ledger-record — Applied but not recorded', humanAction: 'Review the blocked step in replay, check the VM, then retry' } };
  expect(crossOsCardWords(value, false)?.result).toBe('The work was applied but its record is missing. Check what happened; do not run it again.');
  expect(crossOsCardWords(value, true)?.result).toBe('작업은 적용됐지만 기록이 없습니다. 다시 실행하지 말고 작업 내용을 확인해 주세요.');
});

test('a card without two recognized computers keeps its existing presentation', () => {
  expect(crossOsCardWords(card('done', [{ os: 'macos', app: 'Slide', status: 'done' }]), true)).toBeNull();
  expect(crossOsCardWords(card('done', [{ os: 'windows', app: 'Sheet', status: 'unknown' }, { os: 'macos', app: 'Slide', status: 'done' }]), false)).toBeNull();
});
