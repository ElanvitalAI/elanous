import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { LiveMoney } from './LiveMoney';
import { screenWords } from '../../lib/screen-words';

test('shows elapsed time, talk cost, daily cost and remaining allowance', () => {
  // source: #63107 synthetic amounts exercise elapsed, spent and remaining formatting, not a product limit.
  const html = renderToStaticMarkup(<LiveMoney money={{ seconds: 125, usd: 0.14, today: 0.24, limit: 0.50 }} />);
  expect(html).toContain('2:05');
  expect(html).toContain('$0.14');
  expect(html).toContain('Today $0.24 of $0.50');
  expect(html).toContain('Remaining today $0.26');
  expect(screenWords('Remaining today', true)).toBe('오늘 남은 금액');
});

test('shows zero remaining when the limit has been exceeded', () => {
  // source: #63107 synthetic overspend exercises zero remaining, not a product limit.
  const html = renderToStaticMarkup(<LiveMoney money={{ seconds: 0, usd: 0, today: 0.11, limit: 0.10 }} />);
  expect(html).toContain('Remaining today $0.00');
});
