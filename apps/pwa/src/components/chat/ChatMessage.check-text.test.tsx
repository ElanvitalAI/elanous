import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatMessageView } from './ChatMessage';
import { restorableChatMessages } from '../../lib/session-restore';

test('reopened checks stay separate and expandable in either chat mode', () => {
  const checks = `Check output\n${'long line\n'.repeat(500)}END-OF-CHECK`;
  const [message] = restorableChatMessages([{ role: 'assistant', content: 'Finished.', finalAnswerCheckText: checks }], 0);
  expect(message?.text).toBe('Finished.');
  expect(message?.finalAnswerCheckText).toBe(checks);
  for (const minimal of [true, false]) {
    const html = renderToStaticMarkup(<ChatMessageView message={message!} minimal={minimal} />);
    expect(html).toContain('<details');
    expect(html).toContain('data-final-answer-checks');
    expect(html).toContain('END-OF-CHECK');
    expect(html).not.toContain('<details open');
  }
  const [plain] = restorableChatMessages([{ role: 'assistant', content: 'Finished.' }], 0);
  expect(renderToStaticMarkup(<ChatMessageView message={plain!} minimal />)).not.toContain('data-final-answer-checks');
});
