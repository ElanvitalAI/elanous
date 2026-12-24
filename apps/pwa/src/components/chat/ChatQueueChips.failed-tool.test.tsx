import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatQueueChips } from './ChatQueueChips';

const html = (block: Record<string, unknown>) => renderToStaticMarkup(createElement(ChatQueueChips, {
  queue: [], onRemove() {}, onClear() {}, messages: [{ id: 'm', role: 'assistant', text: '', blocks: [{ kind: 'tool_use', id: 'a', name: 'sign-in', ...block }] }] as never,
}));

test('the work list says a failed tool failed, in words', () => {
  expect(html({ status: 'error', failure: 'denied' })).toContain('You said no');
  expect(html({ status: 'error' })).toContain('It did not work');
  expect(html({ status: 'done' })).toContain('Done');
});
