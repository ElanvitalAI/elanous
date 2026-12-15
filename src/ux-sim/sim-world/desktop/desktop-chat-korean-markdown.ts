import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 — a Korean answer as the model writes it: bold that closes on a bracket and runs straight into a
// particle (`**4개(RB-A·RB-D)**입니다`) and a GFM table of task dates. Rehearsal 1 (minih 12:10) showed both broken on
// screen: literal asterisks, and table cells glued together («2026-12-152027-01-12»).
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

async function render(text: string): Promise<string> {
  const { ChatMessageView } = await import(new URL('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', import.meta.url).href);
  const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: unknown) => unknown };
  const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (node: unknown) => string };
  return renderToStaticMarkup(createElement(ChatMessageView, { message: {
    id: 'synthetic-korean-answer', role: 'assistant', text: '', timestamp: 1, blocks: [{ kind: 'text', text }],
  } as never }));
}

const ANSWER = [
  '로봇사업부 과제는 **4개(RB-A·RB-B·RB-C·RB-D)**입니다. 지연은 **RB-B**뿐이고 `**코드**`는 그대로 둡니다.',
  '',
  '| 과제 | 계획 종료 | 예상 종료 |',
  '|---|---|---|',
  '| RB-B | 2026-12-15 | 2027-01-12 |',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-CHAT-KOREAN-MARKDOWN', title: 'A Korean answer shows bold that ends on a bracket before a particle, and a table with separated cells',
    async run(ctx) {
      const html = await render(ANSWER);
      const bold = html.includes('<strong>4개(RB-A·RB-B·RB-C·RB-D)</strong>입니다') && html.includes('<strong>RB-B</strong>뿐');
      const noStars = !html.replace(/<code>[^<]*<\/code>/g, '').includes('**');
      const codeKept = html.includes('<code>**코드**</code>');
      const table = html.includes('data-elanous-table') && /<td[^>]*>2026-12-15<\/td><td[^>]*>2027-01-12<\/td>/.test(html);
      const ok = bold && noStars && codeKept && table;
      ctx.recorder.event('desktop.chat-korean-markdown.check', { ok, bold, noStars, codeKept, table });
      return ok ? { ok: true } : { ok: false, diff: `bold=${bold} noStars=${noStars} codeKept=${codeKept} table=${table}` };
    } },
];
