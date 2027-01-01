import { expect, test } from 'bun:test';
import { answerLanguage } from './answer-language.js';

const korean = 'Use plain, polite Korean for all discussion and answers, without translated English wording. Leave field names, quotes, code and names unchanged.';
const other = 'Use the language of the question for discussion and answers. Leave field names, quotes, code and names unchanged.';

test('language considers all question paragraphs without letting a long quoted passage dominate', () => {
  expect(answerLanguage('Background in English.\n\n이 내용을 설명해 주세요.\n\n' + 'English contract '.repeat(100))).toBe(korean);
  expect(answerLanguage('이 내용을 설명해 주세요. "' + 'English contract '.repeat(100) + '"')).toBe(korean);
  expect(answerLanguage('')).toBe(other);
  expect(answerLanguage('Explain this')).toBe(other);
  expect(answerLanguage('한abc')).toBe(other);
  expect(answerLanguage('한ab')).toBe(korean);
  expect(answerLanguage('Explain this.\n\n"한글 인용문"')).toBe(other);
});
