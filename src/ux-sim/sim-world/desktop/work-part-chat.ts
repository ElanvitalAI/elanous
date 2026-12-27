// WORK-PART-CHAT — «예약도 받게 해 줘» in a chat that has a page: the real tool door, the real folder and rules, in the scene's own universe.
import { dispatchPagePart, pageOfChat, withWorkShown } from '../../../works/chat-part.js';
import { asksToTake } from '../../../works/asks.js';
import { readPage, readWork } from '../../../works/works.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PAGE = '<!doctype html><html lang="ko"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-PART-CHAT',
  title: 'Bookings asked for in a chat go into the page of that chat, and the chat shows it even when the model writes nothing',
  async run(ctx) {
    const messages: { role: string; content: string }[] = [{ role: 'user', content: '우리 미용실 홈페이지 만들어 줘' }, { role: 'assistant', content: `\`\`\`html-page\n${PAGE}\n\`\`\`` }];
    const line = '예약도 받게 해 줘';
    if (!asksToTake(line) || asksToTake('호텔 예약해 줘')) return simWorldFailure('the line went to the wrong road', line);
    const turn = { sessionId: 's', isAborted: () => false, push: async () => {}, pushToolResult: async (_: { id: string; name: string; result: unknown }) => {} };
    const ask = (args: Record<string, unknown>) => withWorkShown<typeof turn>(async (t) => {
      await t.pushToolResult({ id: '1', name: 'PagePart', result: await dispatchPagePart(args, { root: ctx.universeRoot, page: () => pageOfChat(messages), zone: 'Asia/Seoul' }) });
    }, (_, text) => { messages.push({ role: 'assistant', content: text }); })(turn);
    await ask({ kind: 'booking', title: '예약', services: [{ name: '펌', minutes: 120 }] }); // 출처: #56621 · sample values
    const shown = pageOfChat(messages);
    if (!shown || !('work' in shown)) return simWorldFailure('the chat showed no page with a part', JSON.stringify(shown));
    await ask({ kind: 'request', title: '문의' });
    const work = readWork(ctx.universeRoot, shown.work)!;
    const page = readPage(ctx.universeRoot, shown.work);
    const placed = work.parts.filter((p) => page.includes(`data-part="${p.id}"`)).length;
    ctx.recorder.event('work.chat', { parts: work.parts.map((p) => p.kind), placed, sameWork: JSON.stringify(pageOfChat(messages)) === JSON.stringify(shown) });
    if (work.parts.map((p) => p.kind).join() !== 'booking,request' || placed !== 2) return simWorldFailure('a part is missing in the page', `${work.parts.length} parts · ${placed} placed`);
    if (JSON.stringify(pageOfChat(messages)) !== JSON.stringify(shown)) return simWorldFailure('the second ask made another page', JSON.stringify(pageOfChat(messages)));
    return { ok: true };
  },
}];
