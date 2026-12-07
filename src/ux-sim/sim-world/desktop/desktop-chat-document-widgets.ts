import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const card = { id: 'fictional-D1', title: 'Approve robotics recovery', background: ['Fictional task RB-B is delayed.'],
  options: [{ id: 'a', label: 'Approve' }, { id: 'b', label: 'Revise' }],
  recommendation: { option: 'a', why: 'Protects the milestone' }, deadline: new Date(Date.now() + 86_400_000).toISOString() };

async function fixture() {
  const chatModule = new URL('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', import.meta.url).href;
  const runtimeModule = new URL('../../../../apps/pwa/src/lib/chat-runtime.ts', import.meta.url).href;
  const { ChatMessageView } = await import(chatModule);
  const { pushToolCards } = await import(runtimeModule);
  const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: unknown) => unknown };
  const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (node: unknown) => string };
  const render = (blocks: unknown[]) => renderToStaticMarkup(createElement(ChatMessageView, { message: {
    id: 'synthetic-answer', role: 'assistant', text: '', timestamp: 1, blocks,
  } as never }));
  return { render, pushToolCards };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-CHAT-DECISION-WIDGET', title: 'The live chat renderer shows answer and tool decision cards, with malformed fallback and overdue state',
    async run(ctx) {
      const { render, pushToolCards } = await fixture();
      const answer = render([{ kind: 'text', text: `\`\`\`decision\n${JSON.stringify(card)}\n\`\`\`` }]);
      const blocks: never[] = [];
      pushToolCards(blocks, { content: [{ uri: '/fictional/review.decisions.json', text: JSON.stringify([card]) }] });
      const artifact = render(blocks);
      const bad = render([{ kind: 'text', text: '```decision\n{"title":"Bad"}\n```' }]);
      const overdue = render([{ kind: 'decision', card: { ...card, deadline: new Date(0).toISOString() } }]);
      const ok = answer.includes('data-elanous-inline-decision') && answer.includes('Recommended')
        && artifact.includes('data-elanous-inline-decision') && bad.includes('language-decision')
        && !bad.includes('data-elanous-inline-decision') && overdue.includes('Overdue');
      ctx.recorder.event('desktop.chat-decision.check', { ok, answer: answer.includes('Recommended'), artifact: artifact.includes('data-elanous-inline-decision'), fallback: bad.includes('language-decision'), overdue: overdue.includes('Overdue') });
      return ok ? { ok: true } : { ok: false, diff: 'decision answer, artifact, malformed fallback, or overdue state missing' };
    } },
  { id: 'DESKTOP-CHAT-PDF-CARD', title: 'The live chat renderer shows PDF links and tool artifacts as viewer cards',
    async run(ctx) {
      const { render, pushToolCards } = await fixture();
      const answer = render([{ kind: 'text', text: 'https://example.test/weekly.pdf' }]);
      const blocks: never[] = [];
      pushToolCards(blocks, { content: [{ uri: 'https://example.test/weekly.pdf', pageCount: 1 }] });
      const artifact = render(blocks);
      const ok = answer.includes('data-elanous-pdf-card') && answer.includes('iframe') && answer.includes('Download')
        && artifact.includes('1 page') && artifact.includes('Open');
      ctx.recorder.event('desktop.chat-pdf.check', { ok, answer: answer.includes('data-elanous-pdf-card'), artifact: artifact.includes('1 page') });
      return ok ? { ok: true } : { ok: false, diff: 'PDF answer or artifact card missing' };
    } },
];
