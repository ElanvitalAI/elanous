import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('glasses show only the pause line and voice requests do not start work', async () => {
  let news: (m: any) => void = () => { throw new Error('line not opened'); };
  let tool: any, sent = 0;
  const node = () => ({ textContent: '', className: '', hidden: false, value: '', append(..._children: any[]) {}, addEventListener() {}, blur() {}, focus() {} });
  const main = { ...node(), children: [] as any[], append(...children: any[]) { this.children = children; } }, form = node(), field = node(), body = node();
  const document = { body, querySelector: (q: string) => q === 'main' ? main : q === 'form' ? form : field, createElement: node, addEventListener() {}, modelContext: { registerTool: (t: unknown) => { tool = t; } } };
  runInNewContext(readFileSync('apps/stage-devices/glasses/mine/mine.js', 'utf8'), {
    document, location: { hash: '', pathname: '/' }, history: {}, URLSearchParams,
    localStorage: { getItem: () => JSON.stringify({ computer: 'a'.repeat(64) }), setItem() {}, removeItem() {} },
    ELANOUS_LINE: { deviceLine: (o: { news: typeof news }) => { news = o.news; return { say: () => { sent++; return '1'; }, stop() {} }; } },
    ROAD: 'wss://example.invalid', setTimeout, clearTimeout,
  });
  news({ k: 'welcome', may: ['say'] });
  news({ k: 'pause', text: 'Please wait.' });
  expect(main.children.map((child: any) => child.textContent)).toEqual(['Please wait.']);
  const answer = await tool.execute({ request: 'start work' });
  expect(answer.content[0].text).toBe('Please wait.');
  expect(sent).toBe(0);
  expect(form.hidden).toBe(true);
});
