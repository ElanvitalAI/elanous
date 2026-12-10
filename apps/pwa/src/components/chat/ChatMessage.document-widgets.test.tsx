import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMessageView } from './ChatMessage';
import { pushToolCards, type ChatBlock, type ChatMessage } from '@/lib/chat-runtime';

const card = { id: 'D-1', title: 'Approve the recovery plan', background: ['Task B is late.', 'The milestone moves.'],
  options: [{ id: 'a', label: 'Approve' }, { id: 'b', label: 'Revise', consequence: 'One more week' }],
  recommendation: { option: 'a', why: 'Keeps the milestone' }, deadline: '2026-12-09T09:00:00+09:00' };
const render = (blocks: ChatBlock[]) => renderToStaticMarkup(<ChatMessageView message={{ id: 'm', role: 'assistant', text: '', timestamp: 1, blocks } as ChatMessage} />);

test('synthetic answer: decision fence and a PDF line share the chat message renderer', () => {
  const html = render([{ kind: 'text', text: `Decision:\n\n\`\`\`decision\n${JSON.stringify(card)}\n\`\`\`\n\nhttps://example.test/report.pdf` }]);
  expect(html).toContain('data-elanous-inline-decision');
  expect(html).toContain('Task B is late.');
  expect(html).toContain('Recommended');
  expect(html).toContain('data-decision-deadline');
  expect(html).toContain('data-elanous-pdf-card');
  expect(html).toContain('report.pdf');
  expect(html).toContain('Download');
});

test('tool artifacts, malformed fence, and overdue edge', () => {
  const blocks: ChatBlock[] = [];
  pushToolCards(blocks, { content: [{ uri: '/tmp/review.decisions.json', text: JSON.stringify([card]) },
    { uri: 'https://example.test/report.pdf', pageCount: 1 }] });
  const html = render(blocks);
  expect(html).toContain('data-elanous-inline-decision');
  expect(html).toContain('1 page');
  const bad = render([{ kind: 'text', text: '```decision\n{"title":"No options"}\n```' }]);
  expect(bad).toContain('language-decision');
  expect(bad).not.toContain('data-elanous-inline-decision');
  expect(render([{ kind: 'decision', card: { ...card, deadline: '2020-01-01T00:00:00Z' } }])).toContain('Overdue');
});

test('a decision fence with a JSON array renders three decision cards', () => {
  const cards = [card, { ...card, id: 'D-2', title: 'Adjust the delivery date' },
    { ...card, id: 'D-3', title: 'Notify the project team' }];
  const html = render([{ kind: 'text', text: `\`\`\`decision\n${JSON.stringify(cards)}\n\`\`\`` }]);

  expect(html.match(/data-elanous-inline-decision=/g) ?? []).toHaveLength(3);
  for (const decision of cards) expect(html).toContain(decision.title);
  expect(html).not.toContain('language-decision');
});

test('a decision fence with two JSON lines renders two decision cards', () => {
  const second = { ...card, id: 'D-2', title: 'Adjust the delivery date' };
  const lines = [JSON.stringify(card), JSON.stringify(second)].join('\n');
  const html = render([{ kind: 'text', text: `\`\`\`decision\n${lines}\n\`\`\`` }]);

  expect(html.match(/data-elanous-inline-decision=/g) ?? []).toHaveLength(2);
  expect(html).toContain(card.title);
  expect(html).toContain(second.title);
  expect(html).not.toContain('language-decision');
});

test('a decision fence with an invalid entry preserves the entire code block', () => {
  const lines = [
    JSON.stringify(card),
    '{"title":"No options"}',
    JSON.stringify({ ...card, id: 'D-2', title: 'Adjust the delivery date' }),
  ].join('\n');
  const html = render([{ kind: 'text', text: `\`\`\`decision\n${lines}\n\`\`\`` }]);

  expect(html.match(/data-elanous-inline-decision=/g) ?? []).toHaveLength(0);
  expect(html).toContain(`<code class="language-decision">${lines.replaceAll('"', '&quot;')}\n</code>`);
});
