import { expect, test } from 'bun:test';
import { sample } from './TerminalLookCard';
import { isKorean } from '@/lib/screen-words';

test('terminal preview follows the screen language', () => {
  const english = sample(isKorean('en-US'));
  expect(english).toContain('const greet');
  expect(english).not.toMatch(/[가-힣]/u);
  expect(sample(isKorean('ko-KR'))).toContain('안녕');
});
