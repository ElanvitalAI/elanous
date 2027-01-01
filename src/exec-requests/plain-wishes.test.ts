import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTheWall } from './on-the-wall.js';
import { HOUSE_ANSWER, QUESTION } from './house-answer.js';
import { plainWish, takesOwnWords, type AnswerWish, type GraphWish } from './plain-wishes.js';
import { ExecRequestRunner } from './runner.js';
import { ExecRequestStore } from './store.js';

const facts: AnswerWish = { rank: 5, title: '집 안내', seat: 'COO', answer: (text) => /화장실/u.test(text) ? '복도 끝 왼쪽입니다.' : null }, lamp: GraphWish = { rank: 50, title: '불', seat: 'COO', graphId: 'lamp', wish: (text) => /불/u.test(text), inputs: (_, at) => ({ from: at.from, ask: 'never' }) };

test('the four plain wishes are asked as before, in their order, and only when their graph is here', () => {
  const of = (text: string, has = true) => { const p = plainWish(text, {}, () => has); return p && 'inputs' in p ? [p.wish.graphId, p.inputs.ask] : p; };
  for (const [text, graph] of [['방명록에 축하합니다 라고 남겨 줘', 'guest-book'], ['건배사 하나 해 주세요', 'guest-toast'], ['만나서 반가워요 를 영어로 옮겨 줘', 'guest-translation'], ['우주를 나는 고래 그려 줘', 'guest-drawing']] as const) { expect(of(text)).toEqual([graph, text]); expect(of(text, false)).toBeNull(); expect(takesOwnWords(graph)).toBe(true); }
  expect(of('내일 회의 자료 정리해 줘')).toBeNull(); expect(takesOwnWords('short-text')).toBe(false);
});
test('rank decides, the sentence itself stays `ask`, and a wish that breaks costs only itself', () => {
  const broken: GraphWish = { ...lamp, rank: 1, wish: () => { throw new Error('x'); } };
  expect(plainWish('화장실 불 켜 줘', { from: 'device' }, () => true, { lamp, facts, broken })).toMatchObject({ said: '복도 끝 왼쪽입니다.' });
  expect(plainWish('불 켜 줘', { from: 'device' }, () => true, { lamp, facts, broken })).toMatchObject({ inputs: { from: 'device', ask: '불 켜 줘' } });
});
test('an answer of the house is done at once without a graph or a model, and a wall says the answer, never the question', async () => {
  const root = mkdtempSync(join(tmpdir(), 'house-answer-')); try {
    const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => { throw new Error('no model'); }, plan: async () => [{ seat: 'COO', title: '집 안내', graphId: HOUSE_ANSWER, inputs: {}, output: 'answer', said: '복도 끝 왼쪽입니다.' }] });
    const id = runner.submit('화장실이 어디예요', undefined, 'device').id; for (let n = 0; n < 200 && store.get(id)?.status !== 'done'; n++) await Bun.sleep(10);
    const done = runner.get(id)!; expect(done).toMatchObject({ status: 'done', summary: '복도 끝 왼쪽입니다.' }); expect(done.results).toHaveLength(1);
    expect(onTheWall(done, { root })).toMatchObject({ text: QUESTION, said: QUESTION });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
