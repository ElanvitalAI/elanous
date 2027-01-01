import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DesignCheckPage from './page';

test('/design-check opens by its address: no tabs, Korean by default, no App Studio line', () => {
  const html = renderToStaticMarkup(createElement(DesignCheckPage));
  expect(html).not.toContain('design.tabs');
  expect(html).toContain('디자인 점검');
  expect(html).not.toContain('href="/apps"');
  expect(html).not.toContain('앱 스튜디오');
});
