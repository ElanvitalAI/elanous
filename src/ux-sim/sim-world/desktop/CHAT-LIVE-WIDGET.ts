// CHAT-LIVE-WIDGET — a calculator inside an answer: the AI is told about the ```live block, the chat draws it with the first values, the
// sums follow the values, and a block that names something that is not arithmetic stays code.
import { createRequire } from 'node:module';
import { liveOf } from '../../../../apps/pwa/src/lib/live-block.js';
import { CHAT_SHOWS_PROMPT } from '../../../acp/chat-shows.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');
const componentPath = '../../../../apps/pwa/src/components/chat/ChatMessage';
const id = 'CHAT-LIVE-WIDGET';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A calculator in an answer works in the chat without asking the AI again',
  async run() {
    const { ChatMessageView } = await import(componentPath);
    const fail = (reason: string) => simWorldFailure(reason, id);
    const draw = (body: string): string => renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'm', role: 'assistant', text: body, timestamp: 0, streaming: false, blocks: [{ kind: 'text', text: body }] } }));
    const example = /JSON, a calculator that works in the chat: (\{.*?\]\})\. An input/.exec(CHAT_SHOWS_PROMPT)?.[1];
    if (!example) return fail('the AI is not told how to write a calculator');
    const live = liveOf(example);
    if (!live) return fail('the example told to the AI cannot be drawn');
    if (live.results[0]!.of({ price: 100 }).toFixed(2) !== '29.90' || live.results[0]!.of({ price: 70 }).toFixed(2) !== '20.93') return fail('the sum does not follow the value');
    const page = draw(`\`\`\`live\n${example}\n\`\`\``);
    if (!page.includes('data-elanous-live-input="price"') || !page.includes('29.90')) return fail('the chat does not draw the calculator with its first value');
    if (draw(`\`\`\`live\n${example.replace('price*2990/10000"', 'fetch(price)"')}\n\`\`\``).includes('data-elanous-live-input')) return fail('something that is not arithmetic was drawn as a calculator');
    return { ok: true };
  },
}];
