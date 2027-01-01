import { expect, test } from 'bun:test';
import { screenWords } from '../screen-words';
import { APP_QUESTION_CARD_KO } from './app-question-card';

test('question card words are registered in the Korean screen dictionary', () => {
  expect(APP_QUESTION_CARD_KO).toEqual({
    'Build with these choices': '이대로 만들기',
    'Decide for me': '알아서 해 줘',
    'These assumptions were made': '이렇게 가정했습니다',
    'Edit assumption': '고치기',
    'Making a draft with the recommendations': '추천대로 초안을 만들고 있습니다',
  });
  for (const [key, value] of Object.entries(APP_QUESTION_CARD_KO)) expect(screenWords(key, true)).toBe(value);
});
