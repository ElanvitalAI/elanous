import { expect, test } from 'bun:test';
import { sensitiveWords } from './sensitive-words.js';

test('erasing and members are sensitive in both languages; an eraser of the drawing board and the name 지우 are not', () => {
  for (const said of ['After erasing, the row is gone', 'It wipes the disk of the server', 'The host erased the evening', '회원 장치 표', '옛 판 지우기의 시한', '기록이 지워진다', '원격을 지운 서버', '파일을 지우지 않는다'])
    expect([said, sensitiveWords(said)]).toEqual([said, true]);
  for (const said of ['The swipe turns the page', '지우개로 선을 고친다', '«지우로 삼행시 지어 줘» works', 'The list is shown in order'])
    expect([said, sensitiveWords(said)]).toEqual([said, false]);
});
