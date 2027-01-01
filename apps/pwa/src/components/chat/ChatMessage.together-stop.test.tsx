import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMessageView } from './ChatMessage';

test('minimal chat keeps stopped member words and summary action visible', () => {
  const html = renderToStaticMarkup(<ChatMessageView minimal onStopSummary={() => {}} message={{ id: 'm', role: 'assistant', text: '', timestamp: 1, incomplete: true, meta: { stopReason: 'aborted' }, blocks: [{ kind: 'together', card: { answer: '멈춤 · 여기까지', open: '끝까지 살펴보지 않았습니다.', stopped: true, running: false, members: [{ name: 'Alice', role: '구성원', words: 'Finished words', status: 'done' }] } }] }} />);
  expect(html).toContain('멈춤 · 여기까지');
  expect(html).toContain('Finished words');
  expect(html).toContain('여기까지로 정리해 줘');
});
