import { expect, test } from 'bun:test';
import type { LLMMessage } from '../llm.js';
import { keepWithSums, noteTurnModel, sumsOnText, withAnswerSums, type AskAgain } from './answer-sums.js';

const TABLE = '```csv\n품목,금액\n사과,100\n배,200\n합계,900\n```\n끝.';
const OPEN = '```csv\n품목,금액\n사과,100\n배,미정\n귤,50\n합계,900\n```\n';

async function turn(answer: string, ask: AskAgain, opts: { widgets?: boolean; stop?: boolean } = {}) {
  const saved: LLMMessage[] = [], screens: string[] = [];
  let screen = '', asked = 0, sent = 0;
  const context = {
    sessionId: 's', promptMeta: { elanous: { chatWidgets: opts.widgets !== false } }, isAborted: () => opts.stop === true,
    push: async (chunk: string) => { sent += 1; screen += chunk; screens.push(screen); },
    pushWithMeta: async (chunk: string) => { screen = chunk; screens.push(screen); },
  };
  await withAnswerSums<typeof context>(async (one) => {
    for (const piece of answer.match(/[\s\S]{1,3}/gu) ?? []) void one.push(piece);
    if (!opts.stop) keepWithSums([{ role: 'assistant', content: answer }], (messages) => { saved.push(...messages); });
  }, async (question, signal) => { asked += 1; return ask(question, signal); })(context);
  return { screen, screens, saved, asked, sent };
}
const never: AskAgain = async () => { throw new Error('not asked'); };

test('a wrong total is never on the screen, and the saved answer is the shown one', async () => {
  const { screen, screens, saved, asked } = await turn(TABLE, never);
  expect(screen).toBe(TABLE.replace('900', '300'));
  expect(screens.some((one) => one.includes('합계,9'))).toBe(false);
  expect(saved).toEqual([{ role: 'assistant', content: screen }]);
  expect(asked).toBe(0);
});

test('an answer without a block goes through piece by piece, with no question', async () => {
  const { screen, sent, asked, saved } = await turn('여섯 글자씩 왔습니다', never);
  expect([screen, sent, asked, saved.length]).toEqual(['여섯 글자씩 왔습니다', 4, 0, 1]);
});

test('unclear parts: marked, asked once, repaired; a failed question leaves the line', async () => {
  const fixed = await turn(OPEN, async () => OPEN.replace('미정', '750'));
  expect(fixed.asked).toBe(1);
  expect(fixed.screens.some((one) => one.includes('확인하지 못했습니다'))).toBe(true);
  expect(fixed.screen).toBe(OPEN.replace('미정', '750'));
  expect(fixed.saved[0]!.content).toBe(fixed.screen);
  const failed = await turn(OPEN, never);
  expect(failed.screen).toContain('확인하지 못했습니다');
  expect(failed.saved[0]!.content).toBe(failed.screen);
});

test('a surface that draws nothing is left alone; a stopped answer shows what was written', async () => {
  expect((await turn(TABLE, never, { widgets: false })).screen).toBe(TABLE);
  expect((await turn('```csv\n품목,금액\n사과,100\n배,200\n합계,9', never, { stop: true })).screen).toBe('```csv\n품목,금액\n사과,100\n배,200\n합계,9');
});

test('three unclear blocks are asked once each, of the model that was chosen for the turn', async () => {
  const said = [1, 2, 3].map((n) => OPEN.replace('사과', `사과${n}`)).join('\n'), models: (string | undefined)[] = [], saved: LLMMessage[] = [];
  let screen = '';
  const context = { sessionId: 's', promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: async (chunk: string) => { screen += chunk; }, pushWithMeta: async (chunk: string) => { screen = chunk; } };
  await withAnswerSums<typeof context>(async (one) => {
    noteTurnModel('chosen');
    await one.push(said);
    keepWithSums([{ role: 'assistant', content: said }], (messages) => { saved.push(...messages); });
  }, async (question, _signal, model) => { models.push(model); return question.user.replace('미정', '750'); })(context);
  expect(models).toEqual(['chosen', 'chosen', 'chosen']);
  expect(screen).toBe(said.replaceAll('미정', '750'));
  expect(saved[0]!.content).toBe(screen);
});

test('prompt road: pieces add up to what is shown, a wrong total never is, plain words pass as they come', () => {
  const run = (answer: string, size: number) => {
    const seen: string[] = [];
    let added = '', full = '';
    const words = sumsOnText((delta, now) => { added = delta || !now ? added + delta : now; seen.push(now); });
    for (const piece of answer.match(new RegExp(`[\\s\\S]{1,${size}}`, 'gu')) ?? []) { full += piece; words.onText(piece, full); }
    words.end(answer);
    return { seen, added };
  };
  for (const answer of [TABLE, `표입니다.\n\n| 품목 | 금액 |\n|---|---|\n| 사과 | 100 |\n| 배 | 200 |\n| 합계 | 900 |\n`]) for (const size of [1, 3, 200]) {
    const { seen, added } = run(answer, size);
    expect(added).toBe(answer.replace('900', '300'));
    expect(seen.at(-1)).toBe(added);
    expect(seen.some((one) => one.includes('900'))).toBe(false);
  }
  expect(run('그냥 말입니다', 2).seen).toEqual(['그냥', '그냥 말', '그냥 말입니', '그냥 말입니다']);
});
