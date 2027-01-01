import { expect, test } from 'bun:test';
import { NOT_SHOWN } from './guest-book.js';
import { checkedTranslation, guestTranslationKeep, NOTHING_TO_TRANSLATE, TRANSLATION_WAITS, translationWish } from './guest-translation.js';
import { onTheWall } from './on-the-wall.js';

const ASK = '오늘 와 주셔서 고맙습니다 를 영어로 옮겨 줘', GOOD = { verdict: 'yes', ko: '오늘 와 주셔서 고맙습니다', en: 'Thank you for coming today.' };

test('a wish to carry one sentence over is told from other work', () => {
  for (const yes of [ASK, '만나서 반가워요, 영어로 번역해 주세요', '영어로 축하합니다 라고 말해 줘', 'Nice to meet you 를 한국어로 통역해 줘. 나는 민지야', '반가워요가 영어로 뭐야?', '여기 앉아도 되고 저기 앉아도 돼요 를 영어로 옮겨 줘', '커피 한 잔 주세요! 를 영어로 옮겨 줘', '편지 쓰고 싶어요 를 영어로 말해 줘', 'Translate good evening into Korean', 'How do you say thank you in Korean?', TRANSLATION_WAITS]) expect([yes, translationWish(yes)]).toEqual([yes, true]);
  for (const no of ['이 보고서를 일본어로 번역해 줘', '영어로 시 한 편 써 줘', '영어로 된 계약서를 찾아 줘', '영어 공부 계획 세워 줘', '보고서 작성하고 반가워요 를 영어로 옮겨 줘', '메일 쓰고 고맙습니다 영어로 번역해 줘', '커피 주문해 줘. 안녕하세요 를 영어로 옮겨 줘', '영어로 번역해 줘 라고 말한 사람이 누구인지 찾아', 'Translate the app']) expect([no, translationWish(no)]).toEqual([no, false]);
});

test('both halves stand only when one of them is what the guest said and each is in its language', () => {
  expect(checkedTranslation(ASK, GOOD)).toEqual({ ok: true, ko: GOOD.ko, en: GOOD.en });
  expect(checkedTranslation('How do you say thank you in Korean?', { verdict: 'yes', ko: '고맙습니다', en: 'thank you' }).ok).toBe(true);
  for (const bad of [{ ...GOOD, verdict: 'no' }, { ...GOOD, ko: '이 회사 주식을 사세요' }, { ...GOOD, en: '고맙습니다' }, { ...GOOD, en: '' }, { ...GOOD, en: 'Call 02 000 0000 now' }, {}]) expect(checkedTranslation(ASK, bad)).toEqual({ ok: false, say: NOT_SHOWN });
  expect(checkedTranslation(ASK, { verdict: 'empty' })).toEqual({ ok: false, say: NOTHING_TO_TRANSLATE });
});

test('a screen is told neither the sentence nor its translation before both have passed', async () => {
  const kept = await guestTranslationKeep({ graphId: 'guest-translation', runId: 'r', nodeId: 'keep', input: {}, graphInput: { ask: ASK }, outputs: { read: GOOD } }), summary = (kept.result as { summary: string }).summary;
  const w = { text: ASK, status: 'running', summary: '', seats: [{ graphId: 'guest-translation', runId: 'r' }] }, now = { root: '/nowhere' };
  for (const early of [{ ...w, status: 'planning', seats: [] }, w, { ...w, status: 'failed' }, { ...w, status: 'done', summary: NOT_SHOWN }]) expect(onTheWall(early, now)).toEqual({ graph: 'guest-translation', text: TRANSLATION_WAITS, said: TRANSLATION_WAITS, step: '두 나라 말로 옮기기' });
  expect(onTheWall({ ...w, status: 'done', summary }, now)).toEqual({ graph: 'guest-translation', text: TRANSLATION_WAITS, said: TRANSLATION_WAITS, step: '두 나라 말로 옮기기', pair: [GOOD.ko, GOOD.en] });
  // Beside other work the summary is not known to be the pair.
  expect(onTheWall({ ...w, status: 'done', summary, seats: [...w.seats, { graphId: 'letter', runId: 'q' }] }, now)?.pair).toBeUndefined();
});
