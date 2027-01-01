import { createRequire } from 'node:module';
import { parseDaemonPromptBody } from '../../../boot/daemon-prompt-request.js';
import { CHAT_SINGLE_MAP_GUIDE } from '../../../acp/chat-shows.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-AI-IS-TOLD', title: 'A played map answer reaches a chat card',
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, 'MAP-AI-IS-TOLD');
    const { ChatMessageView } = await import('../../../../apps/pwa/src/components/chat/ChatMessage');
    // The played brain checks the actual prompt delivered through the daemon entry.
    const play = (question: string, answerKind: 'map' | 'private' | 'fact') => {
      const parsed = parseDaemonPromptBody({ userText: question, chatWidgets: true } as never, undefined);
      const prompt = parsed.ok ? parsed.value.effectiveSystemPrompt ?? '' : '';
      if (!prompt.includes(CHAT_SINGLE_MAP_GUIDE)) return { prompt, text: '' };
      const text = answerKind === 'private' ? '개인의 사적인 주소는 제공할 수 없습니다.' : answerKind === 'fact' ? '인구는 출처와 기준 시점에 따라 다릅니다.' : '식당 두 곳입니다.\n\n```map\n' + JSON.stringify({ places: [
        { name: '식당 A', address: '서울 예시로 1', source: 'https://example.test/a' },
        { name: '식당 B', address: '서울 예시로 2', source: 'https://example.test/b' },
      ] }) + '\n```';
      return { prompt, text };
    };
    const render = (text: string): string => renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'm', role: 'assistant', text, timestamp: 0, blocks: [{ kind: 'text', text }] } }));
    const answer = play('회의 뒤에 갈 만한 식당', 'map');
    for (const term of ['```map', 'name', 'address', 'source', 'coordinates', 'travel times', 'distances', 'private address'])
      if (!answer.prompt.includes(term)) return fail(`Expected prompt to include ${term}; saw it missing`);
    const html = render(answer.text);
    if (!html.includes('data-elanous-chat-map="card"')) return fail('Expected a map card for the played answer; saw no map card');
    const privateAnswer = play('그 사람의 집 주소는 어디야?', 'private');
    if (!privateAnswer.text || render(privateAnswer.text).includes('data-elanous-chat-map="card"')) return fail('Expected a private-address answer without a map; saw no answer or a map card');
    const fact = play('서울 인구가 몇이야', 'fact');
    if (!fact.text || render(fact.text).includes('data-elanous-chat-map="card"')) return fail('Expected a population answer without a map; saw no answer or a map card');
    ctx.recorder.event('map-ai-is-told', { cards: 1, privateCards: 0 });
    return { ok: true };
  },
}];
