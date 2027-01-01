import { describe, expect, test } from 'bun:test';
import { screenWords } from '../screen-words';

describe('terminal screen words', () => {
  test('gently explains that no terminal is open in Korean', () => {
    expect(screenWords('No terminal is open yet', true)).toBe('아직 연 터미널이 없어요');
  });

  test('preserves English and the separate empty-chat message', () => {
    expect(screenWords('No terminal is open yet', false)).toBe('No terminal is open yet');
    expect(screenWords('No chats yet', true)).toBe('아직 대화가 없습니다');
    expect(screenWords('No chats yet', false)).toBe('No chats yet');
  });
});
