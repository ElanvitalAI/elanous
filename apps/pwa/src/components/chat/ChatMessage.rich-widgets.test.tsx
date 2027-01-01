// DESKTOP-CHAT-RICH-WIDGETS scene — a chat turn that browsed a page shows the capture inline (one picture · several = a
// grid); a turn that wrote quote.csv shows a sheet with the totals checked; a ```csv answer is a sheet, not code.
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMessageView } from './ChatMessage';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { ChatMessage } from '@/lib/chat-runtime';

const msg = (o: Partial<ChatMessage>): ChatMessage => ({ id: 'm-rich', role: 'assistant', text: '', timestamp: Date.parse('2026-12-04T08:00:00Z'), ...o });
const QUOTE = 'Item,Qty,Amount\nDesk,2,2400\nChair,4,600\nTotal,6,3000\n';

describe('rich widgets in the chat', () => {
  it('CHAT-DRAWS-TABLES-AND-PAGES: a whole page in the answer is drawn in the closed frame · a piece of HTML, a page still arriving and a page the person pasted stay code', () => {
    const page = '<!doctype html>\n<html><head><title>주간 매출: 12/21</title></head><body><h1>매출</h1></body></html>';
    const draw = (text: string, role: 'assistant' | 'user' = 'assistant', streaming = false, stopped = false) => renderToStaticMarkup(<ChatMessageView message={msg({ role, text, streaming, ...(stopped ? { incomplete: true, meta: { stopReason: 'aborted' } } : {}), blocks: [{ kind: 'text', text }] })} />);
    const shown = draw('보고서입니다.\n\n```html-page\n' + page + '\n```');
    expect(shown).toContain('data-elanous-chat-page="card"');
    expect(shown).toContain('주간 매출 12 21.html');
    expect(shown).toContain('data-elanous-chat-page-code');
    expect(shown).not.toContain('data-elanous-chat-page-themes');
    // PAGE-KIT: a page made with the kit offers six themes, its own first and pressed
    const kit = draw('```html-page\n' + page.replace('<html>', '<html lang="ko" data-kit="sage">') + '\n```');
    expect([...kit.matchAll(/data-elanous-chat-page-theme="(\w+)" aria-pressed="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(['sage:true', 'sand:false', 'rose:false', 'cobalt:false', 'ink:false', 'coral:false']);
    // code somebody asked for stays code, one press from being drawn
    const code = draw('```html\n' + page + '\n```');
    expect(code).toContain('data-elanous-chat-page-draw');
    expect(code).not.toContain('<iframe');
    // half a page is never drawn
    const half = draw('```html-page\n' + page.slice(0, 70));
    expect(half).toContain('data-elanous-chat-page-writing');
    expect(half).not.toContain('<iframe');
    // PAGE-DRAFTS-APPEAR-ONE-BY-ONE: a section that has closed is drawn while the next one is still being written
    const growing = '<!doctype html><html lang="ko" data-kit="sand"><head><title>골목</title></head><body><section class="hero"><h1>골목</h1></section><section class="sec say"><h2>한 줄</h2></section><section class="sec list"><h2>';
    const mid = draw('```html-page\n' + growing, 'assistant', true);
    expect(mid).toContain('data-elanous-chat-page="card"');
    expect(mid).toContain('data-elanous-chat-page-making');
    expect(mid).toContain('Writing the next part of the page.');
    expect(mid).toContain('골목');
    expect(mid).toContain('한 줄');
    expect(mid).not.toContain('<h2>');
    const stopped = draw('```html-page\n' + growing, 'assistant', false, true);
    expect(stopped).toContain('data-elanous-chat-page-stopped');
    expect(stopped).toContain('Stopped here. What was written stays.');
    expect(stopped).not.toContain('data-elanous-chat-page-making');
    for (const other of ['```html\n<div>one part</div>\n```', '```html\n' + page.slice(0, 70), '```js\n' + page + '\n```']) expect(draw(other)).not.toContain('data-elanous-chat-page');
    for (const fence of ['html', 'html-page']) expect(draw('```' + fence + '\n' + page + '\n```', 'user')).not.toContain('data-elanous-chat-page');
  });

  it('a browsed page: the screenshot shows in the answer, click opens the viewer', () => {
    const html = renderToStaticMarkup(<ChatMessageView message={msg({
      text: 'Here is the page.',
      blocks: [
        { kind: 'text', text: 'Here is the page.' },
        { kind: 'image', src: 'https://cdn.example.com/shot.png', mediaType: 'image/png', alt: 'example.com' },
      ],
    })} />);
    expect(html).toContain('data-elanous-image-gallery="" data-elanous-image-count="1"');
    expect(html).toContain('src="https://cdn.example.com/shot.png"');
    expect(html).toContain('data-elanous-block-kind="image"');
    expect(html).toContain('aria-label="Open example.com"');
  });

  it('DESKTOP-DIRECTOR-CHAT: a markdown picture / link at a file:// address comes from the daemon · root-relative web paths stay', () => {
    const text = '![kpi](file:///Users/me/seat/kpi.png)\n\n![shot](file:///data/project/shot.png)\n\n![logo](/assets/logo.png)\n\n![tmp](/tmp/logo.png)\n\n[mock](file:///Users/me/seat/mock.html) · [manual](/docs/manual.html)';
    const html = renderToStaticMarkup(<DaemonContext.Provider value={{ client: {}, sessionId: 'one' } as never}><ChatMessageView message={msg({ text, blocks: [{ kind: 'text', text }] })} /></DaemonContext.Provider>);
    expect(html).toContain('src="/v1/project-files/raw?path=%2FUsers%2Fme%2Fseat%2Fkpi.png"');
    expect(html).toContain('src="/v1/project-files/raw?path=%2Fdata%2Fproject%2Fshot.png"');
    expect(html).toContain('data-elanous-chat-file="logo.png"');
    expect(html).not.toContain('src="/tmp/logo.png"');
    expect(html).toContain('src="/assets/logo.png"');
    expect(html).toContain('href="/v1/project-files/raw?path=%2FUsers%2Fme%2Fseat%2Fmock.html"');
    expect(html).toContain('href="/docs/manual.html"');
  });

  it('three pictures next to each other are one grid', () => {
    const html = renderToStaticMarkup(<ChatMessageView message={msg({
      blocks: [1, 2, 3].map((n) => ({ kind: 'image' as const, src: `https://cdn.example.com/${n}.png`, mediaType: 'image/png' })),
    })} />);
    expect(html.match(/data-elanous-image-gallery=/g)?.length).toBe(1);
    expect(html).toContain('data-elanous-image-count="3"');
    expect(html.match(/data-elanous-block-kind="image"/g)?.length).toBe(3);
  });

  it('a tool that wrote quote.csv: a sheet with types, the totals row and «matches»', () => {
    const html = renderToStaticMarkup(<ChatMessageView message={msg({
      blocks: [{ kind: 'sheet', name: 'quote.csv', source: 'csv', text: QUOTE }],
    })} />);
    expect(html).toContain('data-elanous-sheet-name="quote.csv"');
    expect(html).toContain('2 rows · 3 columns');
    expect(html).toContain('data-elanous-sheet-type="number"');
    expect(html).toContain('data-elanous-sheet-totals=""');
    expect(html).toContain('The totals row matches the rows.');
    expect(html).toContain('download="quote.csv"');
    expect(html).toContain('>Copy<');
  });

  it('a ```csv block in the answer is a sheet; a totals row that does not add up says so', () => {
    const text = 'Your quote:\n\n```csv\nItem,Amount\nA,10\nB,20\nTotal,35\n```\n';
    const html = renderToStaticMarkup(<ChatMessageView message={msg({ text, blocks: [{ kind: 'text', text }] })} />);
    expect(html).toContain('data-elanous-sheet-name="table.csv"');
    expect(html).toContain('data-elanous-sheet-mismatch=""');
    expect(html).toContain('The totals row does not match the rows.');
    expect(html).not.toContain('language-csv');
  });

  it('other code stays code; a markdown picture uses the viewer', () => {
    const text = '```ts\nconst a = 1;\n```\n\n![chart](https://cdn.example.com/chart.png)';
    const html = renderToStaticMarkup(<ChatMessageView message={msg({ text, blocks: [{ kind: 'text', text }] })} />);
    expect(html).toContain('language-ts');
    expect(html).not.toContain('data-elanous-sheet');
    expect(html).toContain('data-elanous-image-gallery=""');
    expect(html).toContain('alt="chart"');
  });
});
