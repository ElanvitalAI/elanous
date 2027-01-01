import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { houseFact, houseFactsFile, readHouseFacts } from './house-facts.js';

let root = '';
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'house-facts-')); writeFileSync(houseFactsFile(root), `\uFEFF# 손님이 묻는 것
화장실, toilet, restroom | 복도 끝 왼쪽이에요.
어린이 화장실 | 문 바로 옆이에요.
주차, 차 세우는 곳, parking, park | 건물 지하예요.
와이파이, wifi, wi-fi | 이름은 LOUNGE 예요. 들어가는 글자는 옆에 있는 분이 알려 드려요.
외투, 코트, 짐, coat | 문 옆 옷걸이에 걸어 주세요.
담배, 흡연, smoke | 1층 뒷문 밖이에요.
끝나는 시간, 몇 시에 끝나요, 언제 끝나요, what time does it end | 밤 9시에 끝나요.

금고 비밀번호 | 1234
현관 | 010-0000-1234 로 전화하세요
이 줄은 막대가 없어요
우산 | 우산은 ___ 에 있어요
`); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('the usual ways to ask are answered, with the longest subject', () => {
  for (const [said, answer] of [
    ['화장실이 어디에 있어요?', '복도'], ['화장실 어디예요', '복도'], ['화장실이 어디야?', '복도'], ['저기요 제일 가까운 화장실은 어디인가요?', '복도'], ['화장실?', '복도'], ['화장실 있어요?', '복도'], ['어린이 화장실이 어디예요?', '문 바로'],
    ['Where is the toilet?', '복도'], ['Excuse me, where is the restroom?', '복도'], ['Can I park here?', '지하'], ['주차는 어디에 해요?', '지하'], ['차 세우는 곳이 어디예요?', '지하'], ['주차 되나요?', '지하'],
    ['와이파이 이름이 뭐예요?', 'LOUNGE'], ['와이파이 비밀번호 알려 주세요', '옆에 있는'], ['What is the wifi name?', 'LOUNGE'], ['외투는 어디에 걸어요?', '옷걸이'], ['짐 어디에 둬요?', '옷걸이'], ['담배는 어디에서 피워요?', '뒷문'], ['Where can I smoke?', '뒷문'],
    ['몇 시에 끝나요?', '9시'], ['언제 끝나요', '9시'], ['What time does it end?', '9시'],
  ] as const) expect([said, houseFact(said, root)?.includes(answer) ?? null]).toEqual([said, true]);
});

test('a wish that only speaks of it, and what the host did not write down, go on as ever', () => {
  for (const said of ['화장실 그림 그려 줘', '화장실이 어디예요 를 영어로 옮겨 줘', '방명록에 화장실이 어디에 있는지 몰랐어요 라고 남겨 줘', '짐이 많은 낙타 그려 줘', '기차 어디에 있어요?', '화장실이 정말 깨끗해요', 'draw a toilet', 'Where is the toiletry bag?', '커피 한 잔 주세요', '사장님 어디 계세요?', '화장실이 어디예요? 그리고 커피 주세요', ''])
    expect([said, houseFact(said, root)]).toEqual([said, null]);
});

test('a line with a secret and a line without a bar or with a gap are left out by number, the others stay', () => {
  const read = readHouseFacts(root); expect([read.facts.length, read.secret, read.unread]).toEqual([7, [10, 11], [12, 13]]);
  expect(readHouseFacts(join(root, 'nowhere'))).toEqual({ facts: [], secret: [], unread: [] });
});
