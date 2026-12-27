import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { screenWords } from '../../lib/screen-words';
import SetupLayout from './layout';

test('setup layout renders its shared heading in English and retains Korean translations', () => {
  const html = renderToStaticMarkup(<SetupLayout><p>Child</p></SetupLayout>);
  expect(html).toContain('Connect AI');
  expect(html).not.toMatch(/[가-힣]/u);
  expect(screenWords('Connect AI', true)).toBe('AI 연결');
});
