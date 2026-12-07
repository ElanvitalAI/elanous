// JEV-SITE-CEO-INTENT — synthetic owner Telegram messages through the real seat dispatcher.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleTelegramSeatWork } from '../../../intake-plane/telegram-seat-work.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

const owner = { chatId: 111, userId: 111, messageId: 456 };
const config = { raw: { decisions: { telegramOwnerId: 111 } }, telegram: { allowedUsers: [111] } } as unknown as UserConfig;
const rows = [
  { text: '착지 상황', p: null, expected: 'answer' },
  { text: '이거 왜 멈췄지', p: 0.92, expected: 'answer' },
  { text: '지금 착지 몇 건', p: 0.9, expected: 'answer' },
  { text: 'status of the train', p: 0.88, expected: 'answer' },
  { text: '정리해 주고 언제 끝나?', p: null, expected: 'answer' },
  { text: '👀', p: 0.1, expected: 'task' },
  { text: 'PR 검토 부탁해', p: 0.2, expected: 'task' },
  { text: '이거 왜 멈췄지 다시 봐 줘', p: 0.4, expected: 'task' },
  { text: '', p: null, expected: 'empty' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JEV-SITE-CEO-INTENT',
  title: 'CEO seat questions outside ending rules',
  async run(ctx) {
    const eventsFile = join(ctx.universeRoot, 'telegram-owner-events.json');
    writeFileSync(eventsFile, JSON.stringify(rows.map((row, index) => ({ text: `@OP ${row.text}`, messageId: owner.messageId + index }))));
    const events = JSON.parse(readFileSync(eventsFile, 'utf8')) as Array<{ text: string; messageId: number }>;
    const observed: Array<{ text: string; route: string; jevCalls: number }> = [];
    for (const [index, row] of rows.entries()) {
      let route = 'none';
      let calls = 0;
      const result = await handleTelegramSeatWork(events[index]!.text, { ...owner, messageId: events[index]!.messageId }, {
        config,
        ceoIntentJev: { transport: async (request) => {
          calls++;
          if ((request.state as { text: string }).text !== row.text) throw Error('wrong Jev state');
          return { model: 'fake', answers: { wantsAnswer: { type: 'noul', noul: row.p ?? 0 } } };
        } },
        answer: async () => { route = 'answer'; return { title: 'COO', text: 'sim answer' }; },
        dispatch: async () => { route = 'task'; return { reply: 'sim task', channel: 'posted' as const }; },
        submit: async () => { throw Error('unexpected intake'); },
      });
      if (row.expected === 'empty' && result === '어떤 일을 맡길까요? 좌석 주소 뒤에 요청 내용을 적어 다시 보내 주세요.') route = 'empty';
      observed.push({ text: row.text, route, jevCalls: calls });
      ctx.recorder.event('ceo-intent.telegram', { text: row.text, route, jevCalls: calls });
      const expectedCalls = row.p === null ? 0 : 1;
      if (route !== row.expected || calls !== expectedCalls) {
        return { ok: false, diff: `row ${index}: expected ${row.expected}/${expectedCalls}, got ${route}/${calls}` };
      }
    }
    ctx.recorder.event('simkit.metric', { tasks: rows.length, completed: observed.length, calls: observed.reduce((n, row) => n + row.jevCalls, 0) });
    return { ok: true };
  },
}];
